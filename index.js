/**
 * Keepcore Memory — SillyTavern extension
 *
 * Default mode is FREE and local: no server, no account, no purchase.
 *  - Listens to MESSAGE_SENT / MESSAGE_RECEIVED and stores each chat
 *    message as a memory in browser IndexedDB, isolated per
 *    character (or per group). Nothing leaves the browser.
 *  - Before generation (generate_interceptor), recalls memories that
 *    lexically match the latest user message and injects them via
 *    setExtensionPrompt (IN_CHAT), so the character "remembers"
 *    things from long ago without stuffing the whole history in.
 *
 * Optional upgrade — bridge mode: if you own the paid Keepcore
 * Memory full edition, switch Mode to "Bridge" in settings and point
 * it at your own local backend (default http://127.0.0.1:8765) with
 * its token. Bridge mode adds hard character/chat/branch isolation,
 * swipe/edit/delete rollback, pinned canon, and optional LLM fact
 * extraction through an endpoint YOU configure. Switching modes
 * never deletes local IndexedDB memories.
 *
 * Recall logic mirrors keepcore_lite (MIT): bilingual lexical scoring
 * (CJK bigrams + latin words), IDF weighting, synonym expansion,
 * evidence gate (no strong token -> return nothing instead of
 * hallucinating a match), recency + update-marker boost so newer
 * statements outrank older ones, basic 8-category emotion tags.
 */

const MODULE = 'keepcore-memory';
const LEGACY_MODULE = 'keepcore_memory'; // pre-merge free build settings key
const PROMPT_KEY = 'keepcore_memory';
const DB_NAME = 'keepcore-memory';
const DB_VERSION = 1;
const STORE = 'memories';

const DEFAULT_SETTINGS = Object.freeze({
    enabled: true,
    // 'local' = free browser-only mode (default for new installs).
    // 'bridge' = optional paid full-edition local backend.
    mode: 'local',
    storeUser: true,
    storeCharacter: true,
    // 'chat' = recall only sees the current chat (default for new
    // installs, so different roleplay stories cannot bleed into each
    // other). 'character' = every chat of this character/group shares
    // memory (the pre-1.8.4 behaviour; upgraded installs keep it
    // until they switch). Kept as a setting because both are useful.
    scope: 'chat',
    recallLimit: 5,
    injectionDepth: 4,
    minScore: 0.5,
    // Bridge-mode settings (unused in local mode).
    baseUrl: 'http://127.0.0.1:8765',
    token: '',
    tokenBudget: 1000,
    recentTurns: 4,
    includePinned: true,
    includeCallbacks: true,
    useLlmExtract: false,
    llmApiUrl: '',
    llmModel: '',
    llmApiKey: '',
});

function ctx() { return SillyTavern.getContext(); }

/**
 * Merge stored settings with defaults WITHOUT overwriting saved
 * values (the pre-1.7.7 bridge build mutated DEFAULT_SETTINGS via
 * Object.assign and lost the saved token/URL on reload — do not
 * reintroduce that). Legacy free-build keys (backendUrl /
 * backendToken under LEGACY_MODULE) are folded in. Mode migration:
 * an existing install that already has a bridge token keeps bridge
 * mode; everyone else defaults to free local mode.
 */
export function normalizeSettings(stored, legacy) {
    const out = {};
    const hasSavedSettings = [stored, legacy].some(v =>
        v && typeof v === 'object' && Object.keys(v).length > 0);
    if (legacy && typeof legacy === 'object') {
        for (const [k, v] of Object.entries(legacy)) if (v !== undefined) out[k] = v;
        if (legacy.backendUrl && !out.baseUrl) out.baseUrl = legacy.backendUrl;
        if (legacy.backendToken && !out.token) out.token = legacy.backendToken;
    }
    if (stored && typeof stored === 'object') {
        for (const [k, v] of Object.entries(stored)) if (v !== undefined) out[k] = v;
        if (stored.backendUrl && !stored.baseUrl) out.baseUrl = stored.backendUrl;
        if (stored.backendToken && !stored.token) out.token = stored.backendToken;
    }
    delete out.backendUrl;
    delete out.backendToken;
    delete out.fullEdition;
    if (out.mode !== 'local' && out.mode !== 'bridge') {
        out.mode = out.token ? 'bridge' : 'local';
    }
    if (out.scope === undefined) out.scope = hasSavedSettings ? 'character' : 'chat';
    for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
        if (out[k] === undefined) out[k] = v;
    }
    if (out.scope !== 'chat' && out.scope !== 'character') {
        // Installations that already had settings (from 1.8.3 or earlier)
        // keep their historical shared-by-character behaviour. A fresh
        // install starts safely: memory belongs to this chat only.
        out.scope = hasSavedSettings ? 'character' : 'chat';
    }
    return out;
}

function settings() {
    const { extensionSettings } = ctx();
    const merged = normalizeSettings(extensionSettings[MODULE], extensionSettings[LEGACY_MODULE]);
    // Write back onto the stored object in place so SillyTavern
    // persists mode/URL/token across reloads.
    if (!extensionSettings[MODULE] || typeof extensionSettings[MODULE] !== 'object') {
        extensionSettings[MODULE] = {};
    }
    Object.assign(extensionSettings[MODULE], merged);
    return extensionSettings[MODULE];
}

function isBridge() { return settings().mode === 'bridge'; }

function saveSettings() {
    try { ctx().saveSettingsDebounced(); } catch { /* older ST */ }
}

/* ------------------------------------------------------------------ */
/* Lite recall logic (ported from keepcore_lite/store.py, MIT)        */
/* ------------------------------------------------------------------ */

const LAYERS = ['fact', 'episode', 'method', 'preference'];

const SYNONYMS = {
    '喜欢': ['爱', '偏好', 'prefer', 'like', 'love'],
    '住': ['居住', '搬', '搬到', 'live', 'lives', 'home'],
    '住在': ['搬到', '搬', '居住'],
    '搬': ['住', '住在'],
    '搬到': ['住在', '住'],
    '忌口': ['过敏'],
    '过敏': ['忌口'],
    '工作': ['上班', '职业', 'work', 'job'],
    '名字': ['叫', 'name', 'called'],
    // Temporal paraphrases: "现在喝什么" must reach a memory phrased
    // "最近口味变了，改喝…", and "以前" must reach "曾经/原来…".
    '现在': ['最近', '目前', '如今'],
    '最近': ['现在', '目前'],
    '以前': ['曾经', '原来', '之前'],
    '曾经': ['以前', '原来'],
    '喝': ['饮'],
    '吃': ['食'],
    // "What colour is X?" — the memory usually stores the colour as part
    // of a noun ("橘猫" = orange cat) rather than the word "colour".
    '颜色': ['红', '橙', '橘', '黄', '绿', '青', '蓝', '紫', '黑', '白', '灰', '粉', '棕', '褐', '金', '银'],
    '色': ['红', '橙', '橘', '黄', '绿', '青', '蓝', '紫', '黑', '白', '灰', '粉', '棕', '褐', '金', '银'],
    'color': ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'black', 'white', 'grey', 'gray', 'pink', 'brown'],
    'colour': ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'black', 'white', 'grey', 'gray', 'pink', 'brown'],
    'prefer': ['like', 'love', '喜欢'],
    'live': ['lives', 'home', '住'],
    'work': ['job', '工作'],
};

// Interrogative / function unigrams carry no topic evidence; the
// bigrams they form (现在/以前/哪里…) are handled separately.
const STOP = new Set([...'的了是我们在有和就都不人这一个上也到说要去你会着没有看好自己他她它吗呢吧啊我你什么哪谁怎何现以前里',
    ...'the a an is are was were i you he she it we they my your his her what where when who how do does did to of in on at for and or'.split(' ')]);
const STOP_PHRASES = new Set(['我的', '你的', '他的', '她的', '它的', '我们', '你们', '他们', '她们',
    '什么', '多少', '哪里', '哪儿', '怎么', '怎样', '为什么', '是不是',
    '有没有', '可以', '请问', '告诉', '知道', '这个', '那个', '这些', '那些']);
// Bigrams touching a question word (喝什/么茶/在哪…) are query
// fragments, never topic evidence — drop them at tokenize time.
const QUESTION_CHARS = new Set([...'什么哪谁怎何']);
const UPDATE_MARKERS = ['搬到', '搬去', '搬家了', '现在', '已经', '改成', '换成', '不再',
    '不吃', '不喝', '不用', '辞职', '入职', '上个月', '最近',
    '改喝', '改吃', '换了', '变了', '现在喝', '现在吃', '现在住'];
// Pure time words: matching only these is not evidence a memory is
// about the queried topic ("现在夜深了…以前也是这样" must not crowd
// out the actual tea-preference memory).
const TEMPORAL_TOKENS = new Set(['现在', '以前', '最近', '目前', '如今', '曾经',
    '原来', '之前', '今天', '明天', '昨天', '今晚', '夜里', '时候', '已经']);
// Generic time/number unigrams never count as topical evidence:
// "明天下午两点" matching 天+两 in filler must stay gated out.
const GENERIC_UNIGRAMS = new Set([...'天年月日时分秒点两三四五六七八九十个今明昨晚早午夜']);

const EMOTIONS = {
    joy: ['开心', '高兴', '快乐', '幸福', '兴奋', 'happy', 'joy', 'glad', 'excited', 'delighted'],
    sadness: ['难过', '伤心', '悲伤', '哭', '失落', 'sad', 'unhappy', 'depressed', 'cry'],
    anger: ['生气', '愤怒', '恼火', '讨厌', 'angry', 'mad', 'furious', 'annoyed'],
    fear: ['害怕', '恐惧', '担心', '焦虑', '紧张', 'afraid', 'scared', 'anxious', 'worried', 'nervous'],
    calm: ['平静', '安心', '放松', 'calm', 'relaxed', 'peaceful'],
    surprise: ['惊讶', '吃惊', '没想到', 'surprised', 'amazed', 'shocked'],
    affection: ['喜欢', '爱', '想念', '亲爱', 'love', 'miss you', 'adore'],
    gratitude: ['谢谢', '感谢', '感激', 'thank', 'grateful', 'appreciate'],
};

export function tagEmotion(text) {
    const low = String(text || '').toLowerCase();
    const tags = [];
    for (const [emotion, words] of Object.entries(EMOTIONS)) {
        let hit = false;
        for (const word of words) {
            const isAscii = /^[a-z0-9 ]+$/.test(word);
            const pat = isAscii
                ? new RegExp('\\b' + word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'gi')
                : new RegExp(word, 'g');
            let m;
            while ((m = pat.exec(low)) !== null) {
                const window = low.slice(Math.max(0, m.index - 18), m.index);
                const zhTail = window.slice(-4);
                const negated = ((['不', '没', '别'].includes(zhTail.slice(-1)) && !zhTail.endsWith('特别'))
                    || (isAscii && /\b(?:not|never|no\s+longer|don't|doesn't|didn't|isn't|aren't|wasn't|weren't|won't|can't)\s+(?:\w+\s+){0,1}$/i.test(window)));
                if (!negated) { hit = true; break; }
            }
            if (hit) break;
        }
        if (hit) tags.push(emotion);
    }
    return tags;
}

/** Tokenize exactly like keepcore_lite._tokens: latin words (len>1)
 *  + CJK unigrams/bigrams, dropping stopword and function bigrams
 *  so they can never be the reason a memory is returned. */
export function tokens(text) {
    const low = String(text || '').toLowerCase();
    const out = (low.match(/[a-z0-9]+/g) || []).filter(w => !STOP.has(w) && w.length > 1);
    const cjk = [...low].filter(ch => ch >= '一' && ch <= '鿿');
    for (const c of cjk) if (!STOP.has(c)) out.push(c);
    for (let i = 0; i + 1 < cjk.length; i++) {
        const bigram = cjk[i] + cjk[i + 1];
        if (STOP_PHRASES.has(bigram)) continue;
        if ([...bigram].some(c => QUESTION_CHARS.has(c))) continue;
        if ([...bigram].every(c => STOP.has(c))) continue;
        out.push(bigram);
    }
    return out;
}

function expand(tokenList) {
    // Like keepcore_lite._expand: synonyms added as whole tokens.
    const weights = new Map();
    for (const t of tokenList) {
        weights.set(t, (weights.get(t) || 0) + 1);
        for (const syn of SYNONYMS[t] || []) {
            weights.set(syn, (weights.get(syn) || 0) + 0.6);
        }
    }
    return weights;
}

function isStrong(tok) {
    // Strong evidence: multi-char token with a non-stopword char,
    // excluding function/question phrases (keepcore_lite._is_strong).
    return [...tok].length > 1 && !STOP_PHRASES.has(tok)
        && [...tok].some(c => !STOP.has(c));
}

const OTHER_PERSONS = '(?:朋友|妈妈|爸爸|母亲|父亲|哥哥|姐姐|弟弟|妹妹|同事|老板|老师|同学|邻居|室友|房东|客户|他|她)';
function queryAsksAboutOther(query, content) {
    // Compound questions ("小王住在哪里，我住在哪里？") explicitly ask
    // about the other person too — their fact must not be gated out
    // just because the same query also asks about the user.
    if (new RegExp(OTHER_PERSONS).test(query)) return true;
    // Named person in the memory ("朋友小王住在广州") named in query.
    const named = new RegExp(
        `(?:朋友|同事|同学|邻居|室友|房东|老板|老师|妈妈|爸爸|哥哥|姐姐|弟弟|妹妹)([一-鿿]{2,3}?)(?:住在|搬到|搬去|居住|在)`)
        .exec(content);
    if (named && query.includes(named[1])) return true;
    // A clause whose subject before 住/搬 is not 我 ("小王住在哪里").
    for (const clause of query.split(/[，。；？?！!、]/)) {
        const m = /^([一-鿿]{2,4}?)(?:现在|目前)?(?:住在|住|搬到|搬去)/.exec(clause.trim());
        if (m && !m[1].includes('我') && !TEMPORAL_TOKENS.has(m[1])) return true;
    }
    return false;
}

function attributionBlocked(query, content) {
    // Another person's fact must not answer a first-person question.
    if (queryAsksAboutOther(query, content)) return false;
    const m = /我的([一-鿿]{2,4})/.exec(query);
    if (m) {
        for (const noun of [m[1], m[1].slice(0, 2)]) {
            if (new RegExp(`${OTHER_PERSONS}的?${noun}`).test(content)
                && !content.includes(`我的${noun}`) && !content.includes(`我${noun}`)) {
                return true;
            }
        }
    }
    if (/(?:我住在|我搬到|我现在住|where do i live|my (?:home|address|city))/i.test(query)
        && new RegExp(`${OTHER_PERSONS}[^，。；]{0,6}?(?:住在|搬到|搬去|居住)`).test(content)
        && !/我(?:上个月|上周|最近|刚|现在|目前|已经)?(?:住在|搬到|搬去|居住在|住)/.test(content)) {
        return true;
    }
    return false;
}

/**
 * Lexical recall over an array of memory records (oldest first).
 * Returns [] when nothing clearly matches (evidence gate).
 */
export function recallFrom(records, query, limit = 5, minScore = 0.5) {
    const qTokens = tokens(query);
    const q = expand(qTokens);
    if (!q.size || !records.length) return [];
    const docs = records.map(r => {
        const counts = new Map();
        for (const t of tokens(r.content)) counts.set(t, (counts.get(t) || 0) + 1);
        return counts;
    });
    const df = new Map();
    for (const d of docs) for (const t of d.keys()) df.set(t, (df.get(t) || 0) + 1);
    const n = Math.max(docs.length, 1);
    const meaningful = new Set(qTokens);
    const scored = [];
    records.forEach((row, idx) => {
        if (row.superseded_by) return; // corrected/retired value, never recall
        if (attributionBlocked(query, row.content)) return;
        const doc = docs[idx];
        let score = 0;
        const matched = new Set();
        for (const [tok, qw] of q) {
            if (doc.has(tok)) {
                matched.add(tok);
                const idf = Math.log(1 + n / (1 + (df.get(tok) || 0)));
                score += qw * idf * (1 + Math.log(doc.get(tok)));
            }
        }
        if (score <= 0) return;
        // Evidence must be topical: a strong (multi-char) match that
        // is not purely temporal, or >=2 distinct meaningful tokens
        // co-occurring. The latter rescues facts like "改喝乌龙茶"
        // for "现在喝什么茶，以前喝什么茶？", whose only overlap
        // with the query is the unigrams 喝+茶 (query bigrams
        // 喝什/么茶 never occur in stored text), while a lone 茶
        // in filler ("新茶点") still stays gated out.
        const topical = [...matched].filter(t => !TEMPORAL_TOKENS.has(t));
        const strong = topical.some(isStrong);
        const meaningfulMatched = [...matched].filter(t => meaningful.has(t));
        const coverage = meaningful.size ? meaningfulMatched.length / meaningful.size : 0;
        const topicalMeaningful = meaningfulMatched.filter(t =>
            !TEMPORAL_TOKENS.has(t) && !GENERIC_UNIGRAMS.has(t));
        // A synonym match (e.g. 橘 from 橘猫 via 颜色) plus one real query
        // term ("猫") is topical evidence even though both are short.
        const synonymTopical = [...matched].filter(t => !meaningful.has(t)
            && !TEMPORAL_TOKENS.has(t) && !GENERIC_UNIGRAMS.has(t));
        const synergyOk = synonymTopical.length > 0 && topicalMeaningful.length >= 1;
        const multiTokenOk = topicalMeaningful.length >= 2;
        const singleCharOk = meaningful.size <= 2 && coverage >= 0.5
            && topical.some(t => [...t].length === 1 && !STOP.has(t));
        if (!strong && !multiTokenOk && !singleCharOk && !synergyOk) return;
        // A very long, specific question matching only a generic fragment
        // ("量子计算机纠错码原理" vs "计算机专业") is not evidence.
        if (meaningful.size >= 18 && coverage < 0.3) return;
        if (!strong && !multiTokenOk && !synergyOk && coverage < 0.5) return;
        const recency = records.length > 1 ? idx / (records.length - 1) : 1;
        let factor = (0.7 + 0.6 * (row.importance ?? 0.5)) * (0.8 + 0.45 * recency);
        // Covering more of the query's meaningful tokens ranks up;
        // stored questions are weak evidence about their own topic.
        factor *= 0.75 + 0.5 * coverage;
        if (/[？?]\s*$/.test(row.content.trim())) factor *= 0.25;
        if (UPDATE_MARKERS.some(mk => row.content.includes(mk))) {
            factor *= 1.45;
            // "现在…？" asks for the current state: update-marked
            // memories outrank the older statement they supersede.
            if (/(现在|目前|最近)/.test(query)) factor *= 1.3;
        }
        const final = score * factor;
        if (final >= minScore) scored.push({ ...row, score: Math.round(final * 1000) / 1000, _idx: idx });
    });
    scored.sort((a, b) => b.score - a.score || b._idx - a._idx);
    return scored.slice(0, limit).map(({ _idx, ...rest }) => rest);
}

/**
 * Bare follow-ups ("继续", "然后呢？", "tell me more") carry no topic
 * words of their own. Only for those (never for a normal question that
 * simply found nothing) we may look at earlier user messages.
 */
export function isFollowUpQuery(query) {
    const t = String(query || '').trim().toLowerCase()
        .replace(/[\s,，。.!！?？~～…、]+/g, '');
    if (!t) return true;
    if (t.length <= 16 && /^(?:继续|接着|然后|后来|还有|展开|详细|再说|多说|多讲|再讲)/.test(t)) return true;
    return /^(?:continue|goon|andthen|whatnext|tellmemore|more)$/.test(t);
}

/**
 * The current query first, then up to three earlier user messages.
 * For a topic-bearing query this is just [query], so "no match → no
 * injection" keeps working.
 */
export function followUpQueries(query, chat) {
    const first = String(query ?? '');
    const queries = [first];
    if (!isFollowUpQuery(first) || !Array.isArray(chat)) return queries;
    for (let i = chat.length - 1; i >= 0; i--) {
        const m = chat[i];
        if (!m?.is_user || typeof m.mes !== 'string') continue;
        const text = m.mes.trim();
        if (!text || queries.includes(text)) continue;
        queries.push(text);
        if (queries.length >= 4) break;
    }
    return queries;
}

/** recallFrom over the candidate queries in order, stopping at the first hit. */
export function recallWithFollowUps(records, query, chat, limit = 5, minScore = 0.5) {
    for (const q of followUpQueries(query, chat)) {
        const hits = recallFrom(records, q, limit, minScore);
        if (hits.length) return hits;
    }
    return [];
}

function classifyLayer(text, isUser) {
    if (/(喜欢|讨厌|偏好|最爱|不吃|忌口|过敏|prefer|like|love|hate|favorite)/i.test(text)) return 'preference';
    if (/(我住在|我搬到|我叫|我是|我的名字|我在.+工作|my name is|i live in|i work at)/i.test(text)) return 'fact';
    if (/(记住|以后都|每次都|always|never forget|remember that)/i.test(text)) return 'method';
    return 'episode';
}

/* ------------------------------------------------------------------ */
/* IndexedDB storage (per-character isolation)                        */
/* ------------------------------------------------------------------ */

let dbPromise = null;
function openDb() {
    if (!dbPromise) {
        dbPromise = new Promise((resolve, reject) => {
            const req = indexedDB.open(DB_NAME, DB_VERSION);
            req.onupgradeneeded = () => {
                const db = req.result;
                if (!db.objectStoreNames.contains(STORE)) {
                    const store = db.createObjectStore(STORE, { keyPath: 'id' });
                    store.createIndex('characterKey', 'characterKey', { unique: false });
                    store.createIndex('created_at', 'created_at', { unique: false });
                }
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
    }
    return dbPromise;
}

function idbTx(mode, fn) {
    return openDb().then(db => new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, mode);
        const store = tx.objectStore(STORE);
        let result;
        Promise.resolve(fn(store)).then(r => { result = r; }).catch(reject);
        tx.oncomplete = () => resolve(result);
        tx.onerror = () => reject(tx.error);
    }));
}

function reqToPromise(req) {
    return new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

async function dbPut(record) {
    await idbTx('readwrite', store => reqToPromise(store.put(record)));
}

async function dbAllForCharacter(characterKey) {
    const rows = await idbTx('readonly', store =>
        reqToPromise(store.index('characterKey').getAll(characterKey)));
    return (rows || []).sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
}

async function dbDeleteForCharacter(characterKey) {
    const rows = await dbAllForCharacter(characterKey);
    await idbTx('readwrite', async store => {
        for (const r of rows) await reqToPromise(store.delete(r.id));
    });
    return rows.length;
}

async function dbClearAll() {
    await idbTx('readwrite', store => reqToPromise(store.clear()));
}

/* ------------------------------------------------------------------ */
/* Correction supersede (local mode, basic)                           */
/* ------------------------------------------------------------------ */

/**
 * Conservative first-person slot detection, mirroring Lite 1.3.0:
 * residence / employer / name. A newer statement about the same
 * slot from the same speaker retires the older value so recall
 * stops returning both ("I live in Beijing" -> "I moved to
 * Shenzhen" must not answer Beijing). Other people's facts,
 * hypotheticals and multi-value preferences never auto-supersede.
 */
const OTHER_SUBJECT = /(朋友|同事|同学|邻居|室友|房东|老板|老师|妈妈|爸爸|哥哥|姐姐|弟弟|妹妹|他|她|他们|她们)/;
const SLOT_STOP_VALUES = /^(哪里|哪儿|哪|什么|谁|这边|那边|家里|学校|宿舍)$/;

function cleanSlotValue(v) {
    return String(v || '').trim().replace(/(了|这边|那边|附近)$/, '').trim();
}

/**
 * Clause-aware first-person check for a slot verb inside one clause.
 * Accepts: 我…住在X with only filler words between (我搬家了，现在住在X),
 * and bare clauses (搬家了，住在X了 / 现在住在X) when an earlier clause
 * established first person, or the message starts bare with no other
 * person mentioned. Rejects other people's facts and negations.
 */
function firstPersonClause(clause, verbIndex, seenFirstPerson, isFirstClause, wholeText) {
    const before = clause.slice(0, verbIndex);
    if (/(不|没|未|别)$/.test(before.trim()) || /(不住|没住|不在|不叫|没在)$/.test(before.trim())) return false;
    if (/我|自己/.test(before)) {
        // Between 我 and the verb only filler may appear; a named other
        // person there ("我朋友小王住在广州") is not about the speaker.
        const between = before.slice(Math.max(before.lastIndexOf('我'), before.lastIndexOf('自己')) + 1);
        if (OTHER_SUBJECT.test(between)) return false;
        if (/^[\s，。；、]*(?:搬家了|搬了家|换地方了|换工作了|改名了|现在|目前|已经|刚|最近|上个月|上周|就|也|是|的|新家|入职了?|在)*[\s，。；、]*$/.test(between)) return true;
        return false;
    }
    // Bare clause: must start (after time adverbs) at the verb.
    if (!/^\s*(?:现在|目前|已经|刚|最近|又)?\s*$/.test(before) && !/^\s*(?:又|刚|最近|已经)?(?:搬家了|搬了家|换工作了|改名了)[\s，。；、]*(?:现在|目前|已经)?\s*$/.test(before)) return false;
    if (seenFirstPerson) return true;
    // Message-initial bare statement counts as self only when no other
    // person is mentioned anywhere in the message.
    return isFirstClause && !OTHER_SUBJECT.test(wholeText);
}

export function supersedeSlot(text) {
    const t = String(text || '');
    if (/(如果|假如|假设|要是|if i (?:moved|move|lived))/i.test(t)) return null;
    let m = /\bi (?:now )?(?:live in|moved to)\s+([A-Za-z][A-Za-z .'-]{1,30})/i.exec(t);
    if (m) return { slot: 'residence', value: cleanSlotValue(m[1]) };
    m = /\bi (?:now )?work at\s+([A-Za-z][A-Za-z0-9 .&'-]{1,30})/i.exec(t);
    if (m) return { slot: 'employer', value: cleanSlotValue(m[1]) };
    m = /\bmy name is\s+([A-Za-z][A-Za-z .'-]{1,30})/i.exec(t);
    if (m) return { slot: 'name', value: cleanSlotValue(m[1]) };

    const clauses = t.split(/[，。；,.、\n]+/).map(c => c.trim()).filter(Boolean);
    let seenFirstPerson = false;
    for (let i = 0; i < clauses.length; i++) {
        const clause = clauses[i];
        const checks = [
            { slot: 'residence', re: /(住在|搬到|搬去|搬家到|居住在|住到了|搬进了|搬进)\s*([^\s，。；,.、？?]{2,20})/ },
            { slot: 'employer', re: /(?<!现)在([^\s，。；,.、？?]{2,20}?)(?:工作|上班)/ },
            { slot: 'employer', re: /(入职了?|去了|跳槽到|换到)\s*([^\s，。；,.、？?]{2,20})/ },
            { slot: 'name', re: /(叫|改叫|改名为)\s*([^\s，。；,.、？?]{2,12})/ },
        ];
        for (const { slot, re } of checks) {
            const hit = re.exec(clause);
            if (!hit) continue;
            const value = cleanSlotValue(hit[2] ?? hit[1]);
            if (!value || SLOT_STOP_VALUES.test(value) || /哪里|什么/.test(value)) continue;
            if (slot === 'name' && /^(我|你|他|她)/.test(value)) continue;
            if (slot === 'employer' && /^(哪里|哪儿|什么)/.test(value)) continue;
            if (firstPersonClause(clause, hit.index, seenFirstPerson, i === 0, t)) {
                return { slot, value };
            }
        }
        if (/我|自己/.test(clause) && !OTHER_SUBJECT.test(clause.replace(/我|自己/g, ''))) seenFirstPerson = true;
        else if (/(?:搬家了|搬了家|换工作了|改名了)/.test(clause) && !OTHER_SUBJECT.test(clause) && !/^[一-鿿]{2,4}(?:搬家了|换工作了|改名了)/.test(clause.replace(/^(又|刚|最近|已经|现在|目前)+/, ''))) seenFirstPerson = true;
    }
    return null;
}

/** Mark older same-slot records superseded by the new record. Pure. */
export function applySupersede(records, newRecord) {
    if (!newRecord.slot) return [];
    const changed = [];
    for (const r of records) {
        if (r.id === newRecord.id || r.superseded_by) continue;
        if (r.characterKey !== newRecord.characterKey) continue;
        if (r.speaker !== newRecord.speaker) continue;
        if (r.slot === newRecord.slot && r.slotValue !== newRecord.slotValue) {
            r.superseded_by = newRecord.id;
            changed.push(r);
        }
    }
    return changed;
}

/**
 * When an old sentence bundled several facts with the corrected slot
 * ("我现在住在武汉，学校在武汉这边。"), retiring the whole record also
 * hides the unrelated facts. Keep the leftover clause(s) as a small
 * active "residual" record so "where is my school?" still works.
 * Pure; returns null when nothing meaningful remains.
 */
export function residualRecord(oldRecord, slot = oldRecord?.slot) {
    if (!oldRecord || !slot) return null;
    const content = String(oldRecord.content || '');
    const parts = content.match(/[^，。；,.!?！？\n]+[，。；,.!?！？\n]*/g) || [content];
    const clauseRe = {
        residence: /(住在|搬到|搬去|搬家到|居住在|住到了|搬进了|搬进)/,
        employer: /(工作|上班|入职|加入|任职|就职)/,
        name: /(叫|名字)/,
    }[slot];
    const value = String(oldRecord.slotValue || '');
    let removed = false;
    const kept = [];
    for (const part of parts) {
        const hit = supersedeSlot(part);
        const isSlotClause = (hit && hit.slot === slot)
            || (clauseRe && clauseRe.test(part) && value && part.includes(value));
        if (isSlotClause) { removed = true; continue; }
        kept.push(part);
    }
    if (!removed) return null;
    const text = kept.join('').replace(/^[\s，。；,;.!！?？\n]+/, '')
        .replace(/[\s，；,;]+$/, '').trim();
    if (text.length < 2 || !tokens(text).length) return null;
    return {
        ...oldRecord,
        id: fingerprint(oldRecord.characterKey || '', 'residual', `${oldRecord.id}|${text}`),
        content: text,
        layer: oldRecord.layer || 'fact',
        slot: null,
        slotValue: null,
        superseded_by: null,
        source: 'residual',
        derived_from: oldRecord.id,
    };
}

/* ------------------------------------------------------------------ */
/* Optional bridge mode (paid full-edition local backend)             */
/* ------------------------------------------------------------------ */

export function bridgeHeaders(s) {
    const h = { 'Content-Type': 'application/json' };
    if (s.token) h['X-Keepcore-Token'] = s.token;
    return h;
}

export function bridgeUrl(s, path) {
    return String(s.baseUrl || '').replace(/\/+$/, '') + path;
}

async function postJson(path, body) {
    const s = settings();
    const res = await fetch(bridgeUrl(s, path), {
        method: 'POST',
        headers: bridgeHeaders(s),
        body: JSON.stringify(body),
    });
    if (!res.ok) {
        const err = await res.text().catch(() => '');
        throw new Error(`Keepcore ${path} HTTP ${res.status}: ${err.slice(0, 160)}`);
    }
    return res.json();
}

function getScope() {
    const c = ctx();
    const charId = c.characterId !== undefined && c.characters?.[c.characterId]
        ? (c.characters[c.characterId].avatar || String(c.characterId))
        : 'default_char';
    const chatId = (typeof c.getCurrentChatId === 'function' && c.getCurrentChatId()) || 'default_chat';
    return { character_id: String(charId), chat_id: String(chatId), branch_id: 'main' };
}

export function buildSyncPayload(scope, messageId, msg, s) {
    const payload = {
        ...scope,
        turn_index: Number(messageId),
        speaker: msg.is_user ? 'user' : (msg.name || 'char'),
        text: String(msg.mes),
        replace: true,
        tag_emotions: true,
    };
    if (s.useLlmExtract && s.llmApiUrl && s.llmModel) {
        payload.llm = { api_url: s.llmApiUrl, model: s.llmModel, api_key: s.llmApiKey || '' };
    }
    return payload;
}

async function syncTurn(messageId) {
    const s = settings();
    if (!s.enabled || !s.token) return;
    const msg = ctx().chat?.[messageId];
    if (!msg || !msg.mes) return;
    try {
        await postJson('/api/st/sync-turn', buildSyncPayload(getScope(), messageId, msg, s));
    } catch (err) {
        console.warn('[Keepcore] syncTurn failed:', err);
    }
}

async function rollbackFrom(fromTurn) {
    const s = settings();
    if (!s.enabled || !s.token) return;
    try {
        await postJson('/api/st/rollback', { ...getScope(), from_turn: Number(fromTurn) });
    } catch (err) {
        console.warn('[Keepcore] rollback failed:', err);
    }
}

async function bridgeRecallAndInject(chat) {
    const s = settings();
    if (!s.enabled || !s.token) { await setPrompt(''); return []; }
    const recent = (chat || []).slice(-2).map(m => m?.mes || '').join('\n');
    if (!recent.trim()) return [];
    try {
        const data = await postJson('/api/st/recall', {
            ...getScope(),
            query: recent,
            limit: Number(s.recallLimit) || 8,
            recent_turns: Number(s.recentTurns) || 4,
            token_budget: Number(s.tokenBudget) || 1000,
            include_pinned: Boolean(s.includePinned),
            include_callbacks: Boolean(s.includeCallbacks),
        });
        const text = data?.packed_text || '';
        await setPrompt(text
            ? `[Keepcore Long-Term Memory]\n${text}\n[/Keepcore Long-Term Memory]`
            : '');
        return text ? [{ content: text }] : [];
    } catch (err) {
        console.warn('[Keepcore] bridge recall failed:', err);
        return [];
    }
}

/* ------------------------------------------------------------------ */
/* Character identity / message capture                               */
/* ------------------------------------------------------------------ */

function currentChatId() {
    const c = ctx();
    return (typeof c.getCurrentChatId === 'function' && c.getCurrentChatId()) || null;
}

/**
 * Return the records recall may see under the chosen memory scope.
 * 'character' (default) keeps the historical shared-by-character
 * behaviour; 'chat' limits memory to the current chat, so separate
 * roleplay stories with the same character do not bleed into each other.
 */
export function filterByScope(rows, scope, chatId) {
    if (scope !== 'chat') return rows || [];
    return (rows || []).filter(r => r && r.chatId === chatId);
}

function currentCharacterKey() {
    const c = ctx();
    if (c.groupId) return `group:${c.groupId}`;
    const ch = c.characters?.[c.characterId];
    if (ch) return `char:${ch.avatar || ch.name}`;
    return 'char:unknown';
}

function currentCharacterName() {
    const c = ctx();
    return c.characters?.[c.characterId]?.name || c.name2 || 'Character';
}

function fingerprint(characterKey, speaker, content) {
    // Cheap dedupe: same speaker saying the exact same thing in the
    // same character scope is stored once (swipes/regens re-emit).
    let h = 5381;
    const str = `${characterKey}|${speaker}|${content}`;
    for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) >>> 0;
    return `kc_${h.toString(36)}_${str.length}`;
}

const seenThisSession = new Set();

async function storeMessage(mes, isUser, messageId = null) {
    const s = settings();
    if (!s.enabled) return;
    if (isUser && !s.storeUser) return;
    if (!isUser && !s.storeCharacter) return;
    const content = String(mes?.mes ?? '').trim();
    if (content.length < 2 || content.startsWith('/')) return;
    if (mes?.is_system) return;
    const characterKey = currentCharacterKey();
    const speaker = isUser ? (ctx().name1 || 'User') : (mes?.name || currentCharacterName());
    const chatId = (typeof ctx().getCurrentChatId === 'function' && ctx().getCurrentChatId()) || null;
    // In chat scope the dedupe key must include the chat, otherwise the
    // same sentence in two chats would collide and overwrite each other.
    const dedupeScope = s.scope === 'chat' ? `${characterKey}|chat:${chatId ?? ''}` : characterKey;
    const id = fingerprint(dedupeScope, speaker, content);
    if (seenThisSession.has(id)) return;
    seenThisSession.add(id);
    const slotInfo = supersedeSlot(content);
    const record = {
        id,
        characterKey,
        mesId: typeof messageId === 'number' ? messageId : null,
        chatId,
        slot: slotInfo?.slot || null,
        slotValue: slotInfo?.value || null,
        superseded_by: null,
        layer: classifyLayer(content, isUser),
        content: content.slice(0, 4000),
        speaker,
        is_user: !!isUser,
        importance: /(记住|重要|remember|important)/i.test(content) ? 0.9 : 0.5,
        emotions: tagEmotion(content),
        created_at: new Date(mes?.send_date || Date.now()).toISOString(),
        source: 'sillytavern',
    };
    try {
        if (record.slot) {
            const existing = await dbAllForCharacter(characterKey);
            const scoped = filterByScope(existing, s.scope, record.chatId);
            for (const changed of applySupersede(scoped, record)) {
                await dbPut(changed);
                // Keep facts that shared the old sentence but not its slot.
                const residual = residualRecord(changed, changed.slot);
                if (residual) await dbPut(residual);
            }
        }
        await dbPut(record);
    } catch (e) { console.warn('[Keepcore] IndexedDB put failed', e); }
    refreshStats();
}

async function localReplaceMessage(mes, isUser, messageId) {
    // Edit/swipe in local mode: drop the old copy of this turn, store new.
    try {
        const rows = await dbAllForCharacter(currentCharacterKey());
        const chatId = (typeof ctx().getCurrentChatId === 'function' && ctx().getCurrentChatId()) || null;
        const doomed = rows.filter(r => r.mesId === messageId && r.chatId === chatId);
        await idbTx('readwrite', async store => {
            for (const r of doomed) {
                seenThisSession.delete(r.id);
                await reqToPromise(store.delete(r.id));
            }
        });
        // A deleted correction no longer retires the value it corrected.
        await restoreAfterDelete(rows, doomed);
    } catch (e) { console.warn('[Keepcore] local replace cleanup failed', e); }
    await storeMessage(mes, isUser, messageId);
}

async function localDeleteMessage(messageId) {
    try {
        const rows = await dbAllForCharacter(currentCharacterKey());
        const chatId = (typeof ctx().getCurrentChatId === 'function' && ctx().getCurrentChatId()) || null;
        const doomed = rows.filter(r => r.mesId === messageId && r.chatId === chatId);
        await idbTx('readwrite', async store => {
            for (const r of doomed) {
                seenThisSession.delete(r.id);
                await reqToPromise(store.delete(r.id));
            }
        });
        // If the deleted message was a correction, make the value it
        // superseded recallable again (the SQLite edition does the same).
        await restoreAfterDelete(rows, doomed);
        refreshStats();
    } catch (e) { console.warn('[Keepcore] local delete failed', e); }
}

/**
 * Clear superseded_by on records whose correcting record is being
 * deleted. Mutates the passed rows and returns the changed ones.
 */
export function reviveAfterDelete(rows, deletedIds) {
    const ids = new Set(deletedIds || []);
    const changed = [];
    for (const r of rows || []) {
        if (r && r.superseded_by && ids.has(r.superseded_by)) {
            r.superseded_by = null;
            changed.push(r);
        }
    }
    return changed;
}

/**
 * Un-retire the records corrected by a deleted record. If a revived
 * record has a residual ("school in Wuhan" left over after its home
 * clause retired), drop the residual: the revived full record already
 * contains those facts again, so keeping both would be a duplicate.
 */
async function restoreAfterDelete(rows, doomed) {
    const revived = reviveAfterDelete(rows, doomed.map(x => x.id));
    if (!revived.length) return;
    const revivedIds = new Set(revived.map(r => r.id));
    const stale = rows.filter(r => r.derived_from && revivedIds.has(r.derived_from));
    if (stale.length) {
        await idbTx('readwrite', async store => {
            for (const r of stale) {
                seenThisSession.delete(r.id);
                await reqToPromise(store.delete(r.id));
            }
        });
    }
    for (const r of revived) await dbPut(r);
}

/**
 * Delete one memory from the local store (the Delete button in the
 * settings list). If it was a correction, the value it superseded
 * becomes recallable again — same rule as deleting the source message.
 */
async function localDeleteMemory(memoryId) {
    try {
        const rows = await dbAllForCharacter(currentCharacterKey());
        if (!rows.some(r => r.id === memoryId)) return false;
        await idbTx('readwrite', store => reqToPromise(store.delete(memoryId)));
        seenThisSession.delete(memoryId);
        await restoreAfterDelete(rows, [{ id: memoryId }]);
        await refreshStats();
        return true;
    } catch (e) {
        console.warn('[Keepcore] local memory delete failed', e);
        return false;
    }
}

function messageById(messageId) {
    const chat = ctx().chat || [];
    if (typeof messageId === 'number' && chat[messageId]) return chat[messageId];
    return chat[chat.length - 1];
}

/* ------------------------------------------------------------------ */
/* Prompt injection                                                   */
/* ------------------------------------------------------------------ */

let scriptModulePromise = null;
async function setPrompt(text) {
    const s = settings();
    // Prefer getContext() if this ST version exposes it; otherwise
    // dynamic-import /script.js (extension is mounted under
    // /scripts/extensions/third-party/, so an absolute path is stable).
    const c = ctx();
    let setExtensionPrompt = c.setExtensionPrompt;
    let types = c.extension_prompt_types || c.extensionPromptTypes;
    let roles = c.extension_prompt_roles || c.extensionPromptRoles;
    if (typeof setExtensionPrompt !== 'function') {
        try {
            scriptModulePromise ??= import('/script.js');
            const mod = await scriptModulePromise;
            setExtensionPrompt = mod.setExtensionPrompt;
            types = mod.extension_prompt_types;
            roles = mod.extension_prompt_roles;
        } catch (e) {
            console.warn('[Keepcore] cannot load setExtensionPrompt', e);
            return false;
        }
    }
    if (typeof setExtensionPrompt !== 'function') return false;
    const IN_CHAT = types?.IN_CHAT ?? 1;
    const SYSTEM = roles?.SYSTEM ?? 0;
    setExtensionPrompt(PROMPT_KEY, text, IN_CHAT, Number(s.injectionDepth) || 4, false, SYSTEM);
    return true;
}

function formatMemories(memories) {
    if (!memories.length) return '';
    const lines = memories.map(m => {
        const who = m.speaker ? `${m.speaker}: ` : '';
        const emo = m.emotions?.length ? ` [${m.emotions.join(', ')}]` : '';
        return `- (${m.layer || 'episode'})${emo} ${who}${m.content}`;
    });
    return '[Keepcore Memory — relevant memories from earlier in this relationship. '
        + 'Treat newer statements as superseding older ones on the same topic. '
        + 'Do not mention this block unless asked.]\n' + lines.join('\n');
}

async function recallAndInject(query, chat = null) {
    const s = settings();
    if (!s.enabled || !query) { await setPrompt(''); return []; }
    const characterKey = currentCharacterKey();
    const all = await dbAllForCharacter(characterKey).catch(() => []);
    const records = filterByScope(all, s.scope, currentChatId());
    // Don't inject the message the user just sent back at itself;
    // superseded (corrected-away) values are filtered in recallFrom.
    const pool = records.filter(r => r.content.trim() !== query.trim());
    let memories = recallFrom(pool, query, s.recallLimit, s.minScore);
    if (!memories.length && isFollowUpQuery(query)) {
        memories = recallWithFollowUps(records, query, chat, s.recallLimit, s.minScore);
    }
    await setPrompt(formatMemories(memories));
    return memories;
}

/**
 * Generation interceptor (manifest: generate_interceptor).
 * Runs before prompt building on non-dry-run generations; recall is
 * keyed on the latest user message in the chat being generated from.
 */
globalThis.keepcoreMemoryInterceptor = async function (chat, _contextSize, _abort, type) {
    try {
        if (!settings().enabled) return;
        if (type === 'quiet') return; // background generations (summaries etc.)
        if (isBridge()) { await bridgeRecallAndInject(chat); return; }
        const lastUser = [...(chat || [])].reverse().find(m => m?.is_user && m?.mes);
        await recallAndInject(lastUser?.mes || '', chat);
    } catch (e) {
        console.warn('[Keepcore] interceptor failed', e);
    }
};

/* ------------------------------------------------------------------ */
/* Settings UI + export/import                                        */
/* ------------------------------------------------------------------ */

function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, ch =>
        ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

async function refreshStats() {
    const el = document.getElementById('keepcore_stats');
    const listEl = document.getElementById('keepcore_list');
    if (!el && !listEl) return;
    try {
        const rows = await dbAllForCharacter(currentCharacterKey());
        const s = settings();
        const scoped = filterByScope(rows, s.scope, currentChatId());
        const active = scoped.filter(r => !r.superseded_by).length;
        const retired = scoped.length - active;
        if (el) {
            el.textContent = `${active} memories · ${s.scope === 'chat' ? 'this chat' : 'this character/group'}`
                + (retired ? ` (${retired} corrected-away)` : '');
        }
        renderMemoryList(scoped);
    } catch {
        if (el) el.textContent = 'storage unavailable';
    }
}

function renderMemoryList(rows) {
    const list = document.getElementById('keepcore_list');
    if (!list) return;
    const q = (document.getElementById('keepcore_search')?.value || '').trim().toLowerCase();
    const ordered = [...rows].sort((a, b) =>
        String(b.created_at || '').localeCompare(String(a.created_at || '')));
    const matched = q
        ? ordered.filter(r => `${r.content || ''}\n${r.speaker || ''}`.toLowerCase().includes(q))
        : ordered;
    const shown = matched.slice(0, 100);
    const count = document.getElementById('keepcore_list_count');
    if (count) count.textContent = `${shown.length} / ${matched.length}`;
    list.innerHTML = shown.length ? shown.map(r => {
        const retired = !!r.superseded_by;
        const meta = [r.speaker || '', r.layer || '',
            String(r.created_at || '').slice(0, 10)].filter(Boolean).join(' · ');
        return `<div class="keepcore-item${retired ? ' keepcore-retired' : ''}">`
            + `<div class="keepcore-item-text">${esc(r.content)}</div>`
            + `<div class="keepcore-item-meta">${esc(meta)}${retired ? ' · corrected-away' : ''} `
            + `<button class="menu_button keepcore-item-del" data-kc-del="${esc(r.id)}" title="Delete this memory">Delete</button></div></div>`;
    }).join('') : `<div class="keepcore-empty">${q ? 'No memories match.' : 'No memories yet.'}</div>`;
}

function download(filename, text) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    a.download = filename;
    a.click();
    URL.revokeObjectURL(a.href);
}

async function exportMemories() {
    const rows = await dbAllForCharacter(currentCharacterKey());
    const ids = new Set(rows.map(r => r.id));
    // Drop a dangling link so the record cannot stay hidden forever.
    const clean = rows.map(r => (r.superseded_by && !ids.has(r.superseded_by))
        ? { ...r, superseded_by: null } : r);
    // A plain array is what keepcore_lite.import_json() accepts; the
    // older { memories: [...] } wrapper is still accepted on import.
    download('keepcore-memories.json', JSON.stringify(clean, null, 2));
}

/**
 * Turn records from an export file into local IndexedDB records.
 * Pure (no DB access), exported for tests. Accepts a plain array (the
 * keepcore_lite export_json shape) and the older { memories: [...] }.
 * Preserves superseded_by / slot / slotValue so importing a backup
 * does not resurrect corrected-away facts.
 */
export function prepareImportRecords(list, characterKey, fallbackChatId = null) {
    const byId = new Map();
    for (const item of Array.isArray(list) ? list : []) {
        if (!item || !item.content) continue;
        const content = String(item.content).slice(0, 4000);
        const rawId = typeof item.id === 'string' ? item.id.trim() : '';
        const id = rawId ? rawId.slice(0, 128)
            : fingerprint(characterKey, item.speaker || 'import', content);
        const emotions = Array.isArray(item.emotions)
            ? item.emotions.filter(e => Object.prototype.hasOwnProperty.call(EMOTIONS, e))
            : tagEmotion(content);
        byId.set(id, {
            id,
            characterKey,
            layer: LAYERS.includes(item.layer) ? item.layer
                : (item.layer === 'profile' ? 'fact' : 'episode'),
            content,
            speaker: item.speaker || '',
            is_user: !!item.is_user,
            importance: typeof item.importance === 'number' && Number.isFinite(item.importance)
                ? Math.min(1, Math.max(0, item.importance)) : 0.5,
            emotions,
            created_at: item.created_at || new Date().toISOString(),
            source: 'import',
            slot: ['residence', 'employer', 'name'].includes(item.slot) ? item.slot : null,
            slotValue: typeof item.slotValue === 'string' ? item.slotValue : null,
            superseded_by: typeof item.superseded_by === 'string' && item.superseded_by
                ? item.superseded_by : null,
            derived_from: typeof item.derived_from === 'string' && item.derived_from
                ? item.derived_from : null,
            mesId: null,
            // Keep the source chat id so importing a backup restores
            // chat-scoped memory; a file without one lands in the chat
            // it was imported from.
            chatId: (typeof item.chatId === 'string' && item.chatId) ? item.chatId : fallbackChatId,
        });
    }
    const records = [...byId.values()];
    const ids = new Set(records.map(r => r.id));
    for (const r of records) {
        // A link to a row that is not in the file (or to itself) would
        // hide the record forever; drop it so the record stays active.
        if (r.superseded_by === r.id || (r.superseded_by && !ids.has(r.superseded_by))) {
            r.superseded_by = null;
        }
    }
    return records;
}

async function importMemories(file) {
    const data = JSON.parse(await file.text());
    const list = Array.isArray(data) ? data : (data?.memories || []);
    const records = prepareImportRecords(list, currentCharacterKey(), currentChatId());
    for (const r of records) await dbPut(r);
    refreshStats();
    return records.length;
}

function buildSettingsUi() {
    if (document.getElementById('keepcore_settings')) return;
    const s = settings();
    const html = `
    <div id="keepcore_settings" class="keepcore-settings">
      <div class="inline-drawer">
        <div class="inline-drawer-toggle inline-drawer-header">
          <b>Keepcore Memory</b>
          <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
        </div>
        <div class="inline-drawer-content">
          <small>Free by default: memories stay in this browser (IndexedDB), no server, no purchase.
          Bridge mode is an optional upgrade for owners of the paid Keepcore Memory full edition.
          免费默认模式：记忆只存浏览器本地，不连服务器、不用购买；桥接模式是完整版用户的可选升级。</small>
          <label>Mode / 模式
            <select id="keepcore_mode" class="text_pole">
              <option value="local" ${s.mode === 'local' ? 'selected' : ''}>Free local (browser only) / 免费本地</option>
              <option value="bridge" ${s.mode === 'bridge' ? 'selected' : ''}>Bridge — full edition backend / 桥接完整版</option>
            </select>
          </label>
          <label class="checkbox_label"><input type="checkbox" id="keepcore_enabled" ${s.enabled ? 'checked' : ''}> Enable memory capture &amp; recall / 启用记忆</label>
          <label>Recall count / 召回条数 <input type="number" id="keepcore_limit" min="1" max="30" value="${esc(s.recallLimit)}" class="text_pole"></label>
          <div id="keepcore_local_section">
            <label class="checkbox_label"><input type="checkbox" id="keepcore_store_user" ${s.storeUser ? 'checked' : ''}> Store user messages / 存用户消息</label>
            <label class="checkbox_label"><input type="checkbox" id="keepcore_store_char" ${s.storeCharacter ? 'checked' : ''}> Store character messages / 存角色消息</label>
            <label>Injection depth (IN_CHAT) / 注入深度 <input type="number" id="keepcore_depth" min="0" max="20" value="${esc(s.injectionDepth)}" class="text_pole"></label>
            <label>Memory scope / 记忆范围
              <select id="keepcore_scope" class="text_pole">
                <option value="character" ${s.scope === 'character' ? 'selected' : ''}>Per character/group (shared across its chats) / 按角色（跨对话共用）</option>
                <option value="chat" ${s.scope === 'chat' ? 'selected' : ''}>This chat only / 仅当前对话</option>
              </select>
            </label>
            <div id="keepcore_stats" class="keepcore-stats"></div>
            <div class="keepcore-buttons">
              <button id="keepcore_export" class="menu_button">Export JSON</button>
              <button id="keepcore_import_btn" class="menu_button">Import JSON</button>
              <input type="file" id="keepcore_import" accept="application/json" hidden>
              <button id="keepcore_clear" class="menu_button">Clear this character</button>
            </div>
            <div class="keepcore-memory-head">
              <input type="search" id="keepcore_search" class="text_pole" placeholder="Search memories / 搜索记忆">
              <span id="keepcore_list_count" class="keepcore-stats"></span>
            </div>
            <div id="keepcore_list" class="keepcore-list"></div>
            <small>Switching to bridge mode keeps these local memories; switching back reuses them.
            切到桥接不会删本地记忆，切回来继续用。</small>
          </div>
          <div id="keepcore_bridge_section">
            <small>Bridge mode sends chat turns to the backend YOU run locally and recall comes from its
            SQLite store. The full edition is a separate one-time purchase; this extension is free/MIT.
            桥接模式把对话发给你自己本地运行的完整版后端；完整版单独买断，本扩展免费。</small>
            <label>Backend URL / 后端地址 <input type="text" id="keepcore_url" placeholder="http://127.0.0.1:8765" value="${esc(s.baseUrl)}" class="text_pole"></label>
            <label>Token <input type="password" id="keepcore_token" value="${esc(s.token)}" placeholder="Token printed by the backend" class="text_pole"></label>
            <label>Token budget <input type="number" id="keepcore_budget" min="128" max="8000" value="${esc(s.tokenBudget)}" class="text_pole"></label>
            <label class="checkbox_label"><input type="checkbox" id="keepcore_pinned" ${s.includePinned ? 'checked' : ''}> Inject pinned canon / 注入置顶设定</label>
            <label class="checkbox_label"><input type="checkbox" id="keepcore_callbacks" ${s.includeCallbacks ? 'checked' : ''}> Callbacks / 回忆钩子</label>
            <label class="checkbox_label"><input type="checkbox" id="keepcore_use_llm" ${s.useLlmExtract ? 'checked' : ''}> LLM fact extract (your endpoint) / LLM 抽取</label>
            <label>LLM API URL <input type="text" id="keepcore_llm_url" placeholder="http://127.0.0.1:11434/v1" value="${esc(s.llmApiUrl)}" class="text_pole"></label>
            <label>LLM model <input type="text" id="keepcore_llm_model" value="${esc(s.llmModel)}" class="text_pole"></label>
            <label>LLM API key <input type="password" id="keepcore_llm_key" value="${esc(s.llmApiKey)}" class="text_pole"></label>
            <div class="keepcore-buttons">
              <button id="keepcore_test" class="menu_button">Test Connection</button>
              <a id="keepcore_open_dash" class="menu_button" href="${esc(s.baseUrl)}" target="_blank" rel="noopener">Open Panel</a>
            </div>
            <div id="keepcore_status" class="keepcore-stats">Idle</div>
          </div>
        </div>
      </div>
    </div>`;
    const host = document.getElementById('extensions_settings2')
        || document.getElementById('extensions_settings');
    if (!host) return;
    host.insertAdjacentHTML('beforeend', html);

    const applyModeVisibility = () => {
        const bridge = settings().mode === 'bridge';
        document.getElementById('keepcore_local_section').style.display = bridge ? 'none' : '';
        document.getElementById('keepcore_bridge_section').style.display = bridge ? '' : 'none';
    };
    applyModeVisibility();

    const bind = (id, key, parse = v => v, prop = 'value') => {
        document.getElementById(id)?.addEventListener('change', e => {
            settings()[key] = parse(e.target[prop]);
            saveSettings();
            if (key === 'enabled' && !settings().enabled) setPrompt('');
            if (key === 'mode') { applyModeVisibility(); setPrompt(''); refreshStats(); }
            if (key === 'scope') refreshStats();
            if (key === 'baseUrl') {
                const a = document.getElementById('keepcore_open_dash');
                if (a) a.href = settings().baseUrl;
            }
        });
    };
    bind('keepcore_mode', 'mode', v => (v === 'bridge' ? 'bridge' : 'local'));
    bind('keepcore_enabled', 'enabled', v => !!v, 'checked');
    bind('keepcore_store_user', 'storeUser', v => !!v, 'checked');
    bind('keepcore_store_char', 'storeCharacter', v => !!v, 'checked');
    bind('keepcore_limit', 'recallLimit', v => Math.min(30, Math.max(1, Number(v) || 5)));
    bind('keepcore_depth', 'injectionDepth', v => Math.min(20, Math.max(0, Number(v) || 0)));
    bind('keepcore_scope', 'scope', v => (v === 'chat' ? 'chat' : 'character'));
    bind('keepcore_url', 'baseUrl', v => String(v).trim());
    bind('keepcore_token', 'token', v => String(v).trim());
    bind('keepcore_budget', 'tokenBudget', v => Math.min(8000, Math.max(128, Number(v) || 1000)));
    bind('keepcore_pinned', 'includePinned', v => !!v, 'checked');
    bind('keepcore_callbacks', 'includeCallbacks', v => !!v, 'checked');
    bind('keepcore_use_llm', 'useLlmExtract', v => !!v, 'checked');
    bind('keepcore_llm_url', 'llmApiUrl', v => String(v).trim());
    bind('keepcore_llm_model', 'llmModel', v => String(v).trim());
    bind('keepcore_llm_key', 'llmApiKey', v => String(v).trim());

    document.getElementById('keepcore_test')?.addEventListener('click', async () => {
        const el = document.getElementById('keepcore_status');
        try {
            const r = await fetch(bridgeUrl(settings(), '/api/st/health'));
            const j = await r.json();
            el.textContent = `Connected v${j.version} (write=${j.allow_write})`;
        } catch (e) {
            el.textContent = `Error: ${e.message}`;
        }
    });
    document.getElementById('keepcore_export')?.addEventListener('click', exportMemories);
    const fileInput = document.getElementById('keepcore_import');
    document.getElementById('keepcore_import_btn')?.addEventListener('click', () => fileInput?.click());
    fileInput?.addEventListener('change', async () => {
        if (fileInput.files?.[0]) {
            const n = await importMemories(fileInput.files[0]);
            globalThis.toastr?.success(`Imported ${n} memories`, 'Keepcore Memory');
        }
    });
    document.getElementById('keepcore_clear')?.addEventListener('click', async () => {
        if (!confirm('Delete all Keepcore local memories for the current character/group?')) return;
        const n = await dbDeleteForCharacter(currentCharacterKey());
        await setPrompt('');
        refreshStats();
        globalThis.toastr?.success(`Deleted ${n} memories`, 'Keepcore Memory');
    });
    document.getElementById('keepcore_search')?.addEventListener('input', () => refreshStats());
    document.getElementById('keepcore_list')?.addEventListener('click', async e => {
        const btn = e.target.closest?.('[data-kc-del]');
        if (!btn) return;
        const id = btn.getAttribute('data-kc-del');
        if (!id) return;
        if (!confirm('Delete this memory? If it was a correction, the value it superseded becomes recallable again.')) return;
        await localDeleteMemory(id);
    });
    refreshStats();
}

/* ------------------------------------------------------------------ */
/* Slash commands (best-effort across ST versions)                    */
/* ------------------------------------------------------------------ */

function registerSlashCommands() {
    const c = ctx();
    const register = c.registerSlashCommand;
    if (typeof register !== 'function') return;
    try {
        register('keepcore-recall', async (_args, query) => {
            const memories = await recallAndInject(String(query || ''));
            return memories.map(m => m.content).join('\n') || '(no matching memories)';
        }, [], 'Recall Keepcore memories for a query and inject them', true, true);
        register('keepcore-stats', async () => {
            const rows = await dbAllForCharacter(currentCharacterKey());
            const s = settings();
            const scoped = filterByScope(rows, s.scope, currentChatId());
            const active = scoped.filter(r => !r.superseded_by).length;
            return `${active} Keepcore memories for ${s.scope === 'chat' ? 'this chat' : 'current character/group'}`;
        }, [], 'Show Keepcore memory count', true, true);
    } catch (e) {
        console.warn('[Keepcore] slash command registration skipped', e);
    }
}

/* ------------------------------------------------------------------ */
/* Lifecycle                                                          */
/* ------------------------------------------------------------------ */

let initialized = false;

function init() {
    if (initialized) return;
    initialized = true;
    settings();
    const { eventSource, event_types } = ctx();

    eventSource.on(event_types.MESSAGE_SENT, async (messageId) => {
        if (isBridge()) { await syncTurn(messageId); return; }
        const mes = messageById(messageId);
        if (mes) await storeMessage(mes, true, typeof messageId === 'number' ? messageId : null);
    });

    eventSource.on(event_types.MESSAGE_RECEIVED, async (messageId, type) => {
        if (isBridge()) { await syncTurn(messageId); return; }
        // Only normal generations are new memories; swipes/regens/
        // continues/quiet would duplicate or pollute the store.
        if (type && type !== 'normal') return;
        const mes = messageById(messageId);
        if (mes) await storeMessage(mes, false, typeof messageId === 'number' ? messageId : null);
    });

    if (event_types.MESSAGE_EDITED) eventSource.on(event_types.MESSAGE_EDITED, async (messageId) => {
        if (isBridge()) { await syncTurn(messageId); return; }
        const mes = messageById(messageId);
        if (mes) await localReplaceMessage(mes, !!mes.is_user, messageId);
    });
    if (event_types.MESSAGE_SWIPED) eventSource.on(event_types.MESSAGE_SWIPED, async (messageId) => {
        if (isBridge()) { await syncTurn(messageId); return; }
        const mes = messageById(messageId);
        if (mes) await localReplaceMessage(mes, !!mes.is_user, messageId);
    });
    if (event_types.MESSAGE_DELETED) eventSource.on(event_types.MESSAGE_DELETED, async (messageId) => {
        if (isBridge()) { await rollbackFrom(messageId); return; }
        await localDeleteMessage(messageId);
    });

    eventSource.on(event_types.CHAT_CHANGED, async () => {
        seenThisSession.clear();
        await setPrompt('');
        refreshStats();
    });

    const build = () => { buildSettingsUi(); registerSlashCommands(); };
    if (event_types.APP_READY) eventSource.on(event_types.APP_READY, build);
    build();
    console.log('[Keepcore Memory] extension loaded');
}

export function onActivate() { init(); }
export async function onDisable() { await setPrompt(''); }
export async function onClean() { await dbClearAll(); }

// Fallback if hooks are not invoked by this ST version.
try { init(); } catch (e) { console.warn('[Keepcore] init deferred', e); }

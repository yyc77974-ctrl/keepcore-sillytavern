/**
 * Keepcore Memory — SillyTavern extension (free / Lite logic)
 *
 * What it does
 *  - Listens to MESSAGE_SENT / MESSAGE_RECEIVED and stores each chat
 *    message as a memory, isolated per character (or per group).
 *  - Before generation (generate_interceptor), recalls memories that
 *    lexically match the latest user message and injects them via
 *    setExtensionPrompt (IN_CHAT), so the character "remembers"
 *    things from long ago without stuffing the whole history in.
 *  - Storage is browser IndexedDB by default (offline, no server).
 *    If a backend URL is configured in settings, memories are also
 *    POSTed there and recall is tried there first — that is the seam
 *    where the paid Keepcore full edition (trust grading, verbatim
 *    provenance, vector hybrid recall, state-slot tracking) plugs in.
 *
 * Recall logic mirrors keepcore_lite (MIT): bilingual lexical scoring
 * (CJK bigrams + latin words), IDF weighting, synonym expansion,
 * evidence gate (no strong token -> return nothing instead of
 * hallucinating a match), recency + update-marker boost so newer
 * statements outrank older ones, basic 8-category emotion tags.
 */

const MODULE = 'keepcore_memory';
const PROMPT_KEY = 'keepcore_memory';
const DB_NAME = 'keepcore-memory';
const DB_VERSION = 1;
const STORE = 'memories';

const DEFAULT_SETTINGS = Object.freeze({
    enabled: true,
    storeUser: true,
    storeCharacter: true,
    recallLimit: 5,
    injectionDepth: 4,
    minScore: 0.5,
    backendUrl: '',        // e.g. http://127.0.0.1:8765  (optional)
    backendToken: '',      // optional bearer token for the backend
    fullEdition: false,    // set true when backend runs full edition
});

function ctx() { return SillyTavern.getContext(); }

function settings() {
    const { extensionSettings } = ctx();
    if (!extensionSettings[MODULE]) extensionSettings[MODULE] = {};
    for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
        if (extensionSettings[MODULE][k] === undefined) extensionSettings[MODULE][k] = v;
    }
    return extensionSettings[MODULE];
}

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
        const multiTokenOk = topicalMeaningful.length >= 2;
        const singleCharOk = meaningful.size <= 2 && coverage >= 0.5
            && topical.some(t => [...t].length === 1 && !STOP.has(t));
        if (!strong && !multiTokenOk && !singleCharOk) return;
        if (!strong && !multiTokenOk && coverage < 0.5) return;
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
/* Optional backend (full-edition seam)                               */
/* ------------------------------------------------------------------ */

async function backendFetch(path, options = {}) {
    const s = settings();
    if (!s.backendUrl) return null;
    const url = s.backendUrl.replace(/\/+$/, '') + path;
    const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
    if (s.backendToken) headers.Authorization = `Bearer ${s.backendToken}`;
    const res = await fetch(url, { ...options, headers });
    if (!res.ok) throw new Error(`Keepcore backend ${res.status}`);
    return res.json();
}

/**
 * Full-edition recall interface. When a backend running the paid
 * Keepcore full edition is configured, recall goes through it and
 * gains trust grading (T0-T4), verbatim provenance, vector hybrid
 * recall and state-slot tracking. Without a backend this returns
 * null and the caller falls back to the local Lite logic above.
 * Expected backend API:
 *   POST /memories {characterKey, layer, content, speaker, importance}
 *   GET  /recall?characterKey=..&q=..&limit=..  -> {memories:[...]}
 */
async function recallViaBackend(characterKey, query, limit) {
    const s = settings();
    if (!s.backendUrl) return null;
    const qs = new URLSearchParams({ characterKey, q: query, limit: String(limit) });
    const data = await backendFetch(`/recall?${qs}`);
    return Array.isArray(data?.memories) ? data.memories : null;
}

async function storeViaBackend(record) {
    if (!settings().backendUrl) return;
    await backendFetch('/memories', { method: 'POST', body: JSON.stringify(record) });
}

/* ------------------------------------------------------------------ */
/* Character identity / message capture                               */
/* ------------------------------------------------------------------ */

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

async function storeMessage(mes, isUser) {
    const s = settings();
    if (!s.enabled) return;
    if (isUser && !s.storeUser) return;
    if (!isUser && !s.storeCharacter) return;
    const content = String(mes?.mes ?? '').trim();
    if (content.length < 2 || content.startsWith('/')) return;
    if (mes?.is_system) return;
    const characterKey = currentCharacterKey();
    const speaker = isUser ? (ctx().name1 || 'User') : (mes?.name || currentCharacterName());
    const id = fingerprint(characterKey, speaker, content);
    if (seenThisSession.has(id)) return;
    seenThisSession.add(id);
    const record = {
        id,
        characterKey,
        layer: classifyLayer(content, isUser),
        content: content.slice(0, 4000),
        speaker,
        is_user: !!isUser,
        importance: /(记住|重要|remember|important)/i.test(content) ? 0.9 : 0.5,
        emotions: tagEmotion(content),
        created_at: new Date(mes?.send_date || Date.now()).toISOString(),
        source: 'sillytavern',
    };
    try { await dbPut(record); } catch (e) { console.warn('[Keepcore] IndexedDB put failed', e); }
    try { await storeViaBackend(record); } catch (e) { console.warn('[Keepcore] backend store failed (kept local copy)', e); }
    refreshStats();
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

async function recallAndInject(query) {
    const s = settings();
    if (!s.enabled || !query) { await setPrompt(''); return []; }
    const characterKey = currentCharacterKey();
    let memories = null;
    try {
        memories = await recallViaBackend(characterKey, query, s.recallLimit);
    } catch (e) {
        console.warn('[Keepcore] backend recall failed, falling back to local', e);
    }
    if (!memories) {
        const records = await dbAllForCharacter(characterKey).catch(() => []);
        // Don't inject the message the user just sent back at itself.
        const pool = records.filter(r => r.content.trim() !== query.trim());
        memories = recallFrom(pool, query, s.recallLimit, s.minScore);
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
        const lastUser = [...(chat || [])].reverse().find(m => m?.is_user && m?.mes);
        await recallAndInject(lastUser?.mes || '');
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
    if (!el) return;
    try {
        const rows = await dbAllForCharacter(currentCharacterKey());
        el.textContent = `${rows.length} memories for current character/group`;
    } catch { el.textContent = 'storage unavailable'; }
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
    // Shape matches keepcore_lite import (layer/content/importance/
    // created_at/emotions); extra fields are ignored by Lite.
    download('keepcore-memories.json', JSON.stringify({ memories: rows }, null, 2));
}

async function importMemories(file) {
    const data = JSON.parse(await file.text());
    const list = Array.isArray(data) ? data : (data.memories || []);
    const characterKey = currentCharacterKey();
    let count = 0;
    for (const item of list) {
        if (!item?.content) continue;
        const layer = LAYERS.includes(item.layer) ? item.layer
            : (item.layer === 'profile' ? 'fact' : 'episode');
        await dbPut({
            id: item.id && String(item.id).startsWith('kc_') ? item.id
                : fingerprint(characterKey, item.speaker || 'import', item.content),
            characterKey,
            layer,
            content: String(item.content).slice(0, 4000),
            speaker: item.speaker || '',
            is_user: !!item.is_user,
            importance: typeof item.importance === 'number' ? item.importance : 0.5,
            emotions: Array.isArray(item.emotions) ? item.emotions : tagEmotion(item.content),
            created_at: item.created_at || new Date().toISOString(),
            source: 'import',
        });
        count++;
    }
    refreshStats();
    return count;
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
          <label class="checkbox_label"><input type="checkbox" id="keepcore_enabled" ${s.enabled ? 'checked' : ''}> Enable memory capture &amp; recall</label>
          <label class="checkbox_label"><input type="checkbox" id="keepcore_store_user" ${s.storeUser ? 'checked' : ''}> Store user messages</label>
          <label class="checkbox_label"><input type="checkbox" id="keepcore_store_char" ${s.storeCharacter ? 'checked' : ''}> Store character messages</label>
          <label>Recall count <input type="number" id="keepcore_limit" min="1" max="20" value="${esc(s.recallLimit)}" class="text_pole"></label>
          <label>Injection depth (IN_CHAT) <input type="number" id="keepcore_depth" min="0" max="20" value="${esc(s.injectionDepth)}" class="text_pole"></label>
          <label>Backend URL (optional, full edition) <input type="text" id="keepcore_backend" placeholder="http://127.0.0.1:8765" value="${esc(s.backendUrl)}" class="text_pole"></label>
          <label>Backend token (optional) <input type="password" id="keepcore_token" value="${esc(s.backendToken)}" class="text_pole"></label>
          <div id="keepcore_stats" class="keepcore-stats"></div>
          <div class="keepcore-buttons">
            <button id="keepcore_export" class="menu_button">Export JSON</button>
            <button id="keepcore_import_btn" class="menu_button">Import JSON</button>
            <input type="file" id="keepcore_import" accept="application/json" hidden>
            <button id="keepcore_clear" class="menu_button">Clear this character</button>
          </div>
          <small>Free edition: local IndexedDB + Lite lexical recall. Full edition backend adds trust grading, provenance and vector recall.</small>
        </div>
      </div>
    </div>`;
    const host = document.getElementById('extensions_settings2')
        || document.getElementById('extensions_settings');
    if (!host) return;
    host.insertAdjacentHTML('beforeend', html);

    const bind = (id, key, parse = v => v, prop = 'value') => {
        document.getElementById(id)?.addEventListener('change', e => {
            settings()[key] = parse(e.target[prop]);
            saveSettings();
            if (key === 'enabled' && !settings().enabled) setPrompt('');
        });
    };
    bind('keepcore_enabled', 'enabled', v => !!v, 'checked');
    bind('keepcore_store_user', 'storeUser', v => !!v, 'checked');
    bind('keepcore_store_char', 'storeCharacter', v => !!v, 'checked');
    bind('keepcore_limit', 'recallLimit', v => Math.min(20, Math.max(1, Number(v) || 5)));
    bind('keepcore_depth', 'injectionDepth', v => Math.min(20, Math.max(0, Number(v) || 0)));
    bind('keepcore_backend', 'backendUrl', v => String(v).trim());
    bind('keepcore_token', 'backendToken', v => String(v).trim());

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
        if (!confirm('Delete all Keepcore memories for the current character/group?')) return;
        const n = await dbDeleteForCharacter(currentCharacterKey());
        await setPrompt('');
        refreshStats();
        globalThis.toastr?.success(`Deleted ${n} memories`, 'Keepcore Memory');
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
            return `${rows.length} Keepcore memories for current character/group`;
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
        const mes = messageById(messageId);
        if (mes) await storeMessage(mes, true);
    });

    eventSource.on(event_types.MESSAGE_RECEIVED, async (messageId, type) => {
        // Only normal generations are new memories; swipes/regens/
        // continues/quiet would duplicate or pollute the store.
        if (type && type !== 'normal') return;
        const mes = messageById(messageId);
        if (mes) await storeMessage(mes, false);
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

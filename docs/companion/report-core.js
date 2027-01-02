/* Companion report core — no DOM, no network, no dependencies.
 * Exposed as window.CompanionReportCore in the browser and module.exports in Node.
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.CompanionReportCore = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    const KEEPCORE_URL = 'https://github.com/yyc77974-ctrl/keepcore-sillytavern';
    const DAY_MS = 86400000;

    const STOP_WORDS = new Set([
        'the', 'a', 'an', 'and', 'or', 'but', 'if', 'then', 'than', 'so', 'of', 'to', 'in', 'on', 'at', 'for',
        'with', 'from', 'as', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'am', 'do', 'does', 'did',
        'have', 'has', 'had', 'i', 'you', 'he', 'she', 'it', 'we', 'they', 'me', 'my', 'your', 'his', 'her',
        'its', 'our', 'their', 'this', 'that', 'these', 'those', 'just', 'very', 'really', 'maybe', 'about',
        'would', 'could', 'should', 'will', 'can', 'not', 'no', 'yes', 'ok', 'okay', 'well', 'now', 'here',
        'there', 'when', 'where', 'what', 'who', 'why', 'how', 'all', 'any', 'too', 'also', 'into', 'out',
        '的', '了', '是', '在', '我', '你', '他', '她', '它', '我们', '你们', '他们', '她们', '它们', '这',
        '那', '这个', '那个', '这些', '那些', '这样', '那样', '什么', '怎么', '怎样', '为什么', '哪里',
        '哪个', '谁', '吗', '呢', '吧', '啊', '呀', '哦', '嗯', '嘛', '啦', '哎', '唉', '嘿', '哟', '诶',
        '有', '没', '没有', '不', '也', '就', '都', '还', '又', '再', '很', '太', '真', '好', '要', '想',
        '会', '能', '可以', '说', '讲', '着', '过', '得', '地', '之', '与', '和', '及', '或', '或者', '而',
        '而且', '但', '但是', '可是', '所以', '因为', '如果', '虽然', '然后', '之后', '之前', '现在',
        '今天', '明天', '昨天', '刚才', '一下', '一些', '一点', '还是', '不过', '只是', '已经', '其实',
        '觉得', '知道', '时候', '一样', '自己', '这里', '那里', '怎么', '这么', '那么', '一个', '两个',
        '不是', '没有', '就是', '只是', '真的', '应该', '可能', '好像', '似乎', '一点', '有点', '为了',
        '那就', '还有',
    ]);

    const LAUGH_RE = /(?:哈{2,}|嘿{2,}|嘻{2,}|hhh+|lol\b|2333?|笑死)/i;
    const EMOJI_RE = /\p{Extended_Pictographic}/gu;

    const ENTITY_MAP = {
        amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…',
        mdash: '—', ndash: '–', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’',
    };

    function decodeEntities(s) {
        return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, code) => {
            if (code[0] === '#') {
                const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
                return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
            }
            const named = ENTITY_MAP[code.toLowerCase()];
            return named === undefined ? m : named;
        });
    }

    function cleanMessageText(value) {
        let s = typeof value === 'string' ? value : String(value == null ? '' : value);
        if (!s) return '';
        s = s.replace(/\r\n?/g, '\n');
        s = s.replace(/<\s*br\s*\/?\s*>/gi, '\n');
        s = s.replace(/<\/\s*(p|div|li)\s*>/gi, '\n');
        s = s.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ');
        s = s.replace(/<[^>]+>/g, ' ');
        s = decodeEntities(s);
        s = s.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
        s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1');
        s = s.replace(/https?:\/\/\S+/gi, ' ');
        s = s.replace(/```[\s\S]*?```/g, (m) => m.replace(/`{3}[a-z0-9_-]*\n?/gi, ' '));
        s = s.replace(/[`*_~]+/g, ' ');
        s = s.replace(/\u200b|\u200c|\u200d|\ufeff/g, '');
        s = s.replace(/[ \t\f\v]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n');
        return s.trim();
    }

    function parseDate(value) {
        if (value == null || value === '') return null;
        if (value instanceof Date) return isNaN(value.getTime()) ? null : new Date(value.getTime());
        if (typeof value === 'number') {
            if (!Number.isFinite(value) || value <= 0) return null;
            const ms = value < 1e12 ? value * 1000 : value;
            const d = new Date(ms);
            return isNaN(d.getTime()) ? null : d;
        }
        const s = String(value).trim();
        if (!s) return null;
        if (/^\d{10,13}$/.test(s)) return parseDate(Number(s));
        let t = Date.parse(s);
        if (isNaN(t)) {
            // SillyTavern's older humanized send_date, e.g. "April 26, 2024 6:06am"
            const months = {
                jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
                jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
            };
            let mt = s.match(/^([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{4})[,\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?$/i)
                || s.match(/^(\d{1,2})\s+([A-Za-z]{3,9})\s+(\d{4})[,\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?$/i);
            if (mt) {
                const dayFirst = /^\d/.test(s);
                const monKey = (dayFirst ? mt[2] : mt[1]).toLowerCase().slice(0, 3);
                const mon = months[monKey];
                if (mon !== undefined) {
                    const dNum = Number(dayFirst ? mt[1] : mt[2]);
                    const year = Number(mt[3]);
                    let hour = Number(mt[4]);
                    const minute = Number(mt[5]);
                    const second = Number(mt[6] || 0);
                    const ampm = (mt[7] || '').toLowerCase();
                    if (ampm === 'pm' && hour < 12) hour += 12;
                    if (ampm === 'am' && hour === 12) hour = 0;
                    t = new Date(year, mon, dNum, hour, minute, second).getTime();
                }
            }
        }
        if (isNaN(t)) {
            const m = s.match(/^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
            if (m) t = new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)).getTime();
        }
        if (isNaN(t)) return null;
        const d = new Date(t);
        return isNaN(d.getTime()) ? null : d;
    }

    function pickText(item) {
        if (typeof item.mes === 'string') return item.mes;
        if (typeof item.message === 'string') return item.message;
        if (typeof item.text === 'string') return item.text;
        if (typeof item.content === 'string') return item.content;
        if (Array.isArray(item.content)) {
            return item.content.map((p) => typeof p === 'string' ? p : (p && (p.text || p.content)) || '')
                .filter(Boolean).join(' ');
        }
        return '';
    }

    function messagesFromJson(data, meta) {
        if (Array.isArray(data)) return { items: data, meta };
        if (!data || typeof data !== 'object') return null;
        if (typeof data.character_name === 'string' && !meta.character_name) meta.character_name = data.character_name;
        if (typeof data.user_name === 'string' && !meta.user_name) meta.user_name = data.user_name;
        if (data.character && typeof data.character === 'object' && typeof data.character.name === 'string' && !meta.character_name) {
            meta.character_name = data.character.name;
        }
        if (data.user && typeof data.user === 'object' && typeof data.user.name === 'string' && !meta.user_name) {
            meta.user_name = data.user.name;
        }
        if (Array.isArray(data.chat)) return { items: data.chat, meta };
        if (Array.isArray(data.messages)) return { items: data.messages, meta };
        if (Array.isArray(data.history)) return { items: data.history, meta };
        if (data.chat && Array.isArray(data.chat.messages)) return { items: data.chat.messages, meta };
        if (data.data && Array.isArray(data.data.messages)) return { items: data.data.messages, meta };
        return null;
    }

    function usableHeaderName(name) {
        if (typeof name !== 'string') return '';
        const n = name.trim();
        if (!n) return '';
        if (/^(unused|未命名|unnamed)$/i.test(n)) return '';
        return n;
    }

    /**
     * Parse a SillyTavern JSONL export (header line + one JSON message per line).
     * Also tolerates a plain JSON array, {chat:[...]} or {messages:[...]}.
     * Throws a friendly Error when no messages can be read.
     */
    function parseChatFile(rawText) {
        let text = String(rawText == null ? '' : rawText).replace(/^\uFEFF/, '').trim();
        if (!text) throw new Error('这片聊天是空的。');
        const meta = { character_name: '', user_name: '' };
        let rawItems = [];
        let whole = null;
        if (text[0] === '{' || text[0] === '[') {
            try { whole = JSON.parse(text); } catch (_) { /* JSONL, not a single document */ }
        }
        if (whole !== null && whole !== undefined) {
            const found = messagesFromJson(whole, meta);
            if (found && found.items.length) rawItems = found.items;
        }
        if (!rawItems.length) {
            let bad = 0;
            for (const rawLine of text.split(/\r?\n/)) {
                const line = rawLine.trim();
                if (!line) continue;
                let obj;
                try { obj = JSON.parse(line); } catch (_) { bad++; continue; }
                if (!obj || typeof obj !== 'object' || Array.isArray(obj)) { bad++; continue; }
                const hasText = typeof pickText(obj) === 'string' && pickText(obj).length > 0;
                if (!hasText && (obj.character_name !== undefined || obj.user_name !== undefined || obj.chat_metadata !== undefined)) {
                    if (typeof obj.character_name === 'string' && !meta.character_name) meta.character_name = obj.character_name;
                    if (typeof obj.user_name === 'string' && !meta.user_name) meta.user_name = obj.user_name;
                    continue;
                }
                rawItems.push(obj);
            }
            if (!rawItems.length && bad) throw new Error('这个文件不像 SillyTavern 聊天记录。请上传 .jsonl 聊天导出文件。');
        }
        if (!rawItems.length) throw new Error('没有读到聊天消息。请上传 SillyTavern 的 JSONL 聊天导出文件。');

        const headerChar = usableHeaderName(meta.character_name);
        const headerUser = usableHeaderName(meta.user_name);
        const messages = [];
        let systemCount = 0;
        for (let i = 0; i < rawItems.length; i++) {
            const item = rawItems[i];
            if (!item || typeof item !== 'object') continue;
            const rawTextValue = pickText(item);
            const textValue = cleanMessageText(rawTextValue);
            if (!textValue) continue;
            const role = typeof item.role === 'string' ? item.role.toLowerCase() : '';
            const isSystem = item.is_system === true || item.is_system === 1 || role === 'system'
                || (typeof item.name === 'string' && item.name.trim().toLowerCase() === 'system');
            const isUser = typeof item.is_user === 'boolean' ? item.is_user
                : role === 'user' ? true : role === 'assistant' ? false
                    : !!(headerUser && item.name && String(item.name).trim() === headerUser);
            const name = typeof item.name === 'string' ? item.name.trim() : '';
            if (isSystem) systemCount++;
            messages.push({
                index: i,
                text: textValue,
                rawLength: String(rawTextValue || '').length,
                isUser,
                isSystem,
                name,
                date: parseDate(item.send_date ?? item.timestamp ?? item.created_at ?? item.create_date ?? item.date),
            });
        }
        if (!messages.length) throw new Error('这份聊天里没有可统计的消息。');

        const charNames = new Map();
        const userNames = new Map();
        for (const m of messages) {
            if (m.isSystem || !m.name) continue;
            const counter = m.isUser ? userNames : charNames;
            counter.set(m.name, (counter.get(m.name) || 0) + 1);
        }
        const topName = (map) => {
            let best = '';
            let bestCount = 0;
            for (const [name, count] of map) if (count > bestCount) { best = name; bestCount = count; }
            return best;
        };
        const derivedChar = headerChar || topName(charNames) || 'TA';
        const derivedUser = headerUser || topName(userNames) || '你';
        const otherNames = [...charNames.keys()].filter((n) => n !== derivedChar);
        return {
            meta: {
                characterName: derivedChar,
                userName: derivedUser,
                characterNames: [...charNames.keys()],
                hasExplicitCharacterName: !!headerChar,
                hasExplicitUserName: !!(headerUser && !/^(user|你)$/i.test(headerUser)),
            },
            messages,
            systemCount,
        };
    }

    function daySerial(d) {
        return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS);
    }
    function dateKey(d) {
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${d.getFullYear()}-${m}-${day}`;
    }
    function hourLabel(h) {
        return `${String(h).padStart(2, '0')}:00–${String((h + 1) % 24).padStart(2, '0')}:00`;
    }

    let segmenter = null;
    try {
        if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
            segmenter = new Intl.Segmenter('zh-Hans', { granularity: 'word' });
        }
    } catch (_) { /* fallback below */ }
    const segmentCache = new Map();

    function wordTokens(text) {
        const out = [];
        if (segmenter) {
            for (const piece of segmenter.segment(text)) {
                if (!piece.isWordLike) continue;
                out.push(piece.segment);
            }
            return out;
        }
        // Fallback: latin words + CJK bigrams.
        const latin = text.toLowerCase().match(/[a-z][a-z0-9'-]+/g) || [];
        out.push(...latin);
        const runs = text.match(/[\u3400-\u9fff]+/g) || [];
        for (const run of runs) {
            if (run.length === 1) continue;
            for (let i = 0; i < run.length - 1; i++) out.push(run.slice(i, i + 2));
        }
        return out;
    }

    function wordList(text) {
        if (segmentCache.has(text)) return segmentCache.get(text);
        const out = [];
        for (const token of wordTokens(text)) {
            let w = token.trim().toLowerCase().replace(/^['’"]+|['’"]+$/g, '');
            if (!w || w.length < 2) continue;
            if (STOP_WORDS.has(w)) continue;
            if (/^\d+$/.test(w)) continue;
            if (/^[\p{P}\p{S}\s]+$/u.test(w)) continue;
            if (w.includes('_')) continue;
            out.push(w);
        }
        if (segmentCache.size > 6000) segmentCache.clear();
        segmentCache.set(text, out);
        return out;
    }

    function topWords(messages, limit, namesToSkip) {
        const counts = new Map();
        const skip = new Set((namesToSkip || []).filter(Boolean).map((n) => String(n).toLowerCase()));
        for (const m of messages) {
            for (const w of wordList(m.text)) {
                if (skip.has(w)) continue;
                counts.set(w, (counts.get(w) || 0) + 1);
            }
        }
        return [...counts.entries()]
            .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh'))
            .slice(0, limit)
            .map(([word, count]) => ({ word, count }));
    }

    function topEmojis(messages, limit) {
        const counts = new Map();
        for (const m of messages) {
            for (const e of m.text.match(EMOJI_RE) || []) counts.set(e, (counts.get(e) || 0) + 1);
        }
        return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([emoji, count]) => ({ emoji, count }));
    }

    function shortText(text, max) {
        const t = String(text || '').replace(/\s+/g, ' ').trim();
        if (t.length <= max) return t;
        return t.slice(0, Math.max(1, max - 1)).replace(/\s+\S*$/, '') + '…';
    }

    function buildQuotePool(characterMessages) {
        const seen = new Set();
        const pool = [];
        for (const m of characterMessages) {
            const t = m.text.replace(/\s+/g, ' ').trim();
            if (t.length < 10 || t.length > 78) continue;
            if (/^[\[(（]/.test(t)) continue;
            if (/https?:\/\//.test(t)) continue;
            if (seen.has(t)) continue;
            seen.add(t);
            pool.push({ text: t, date: m.date });
        }
        return pool.slice(-16).reverse();
    }

    /**
     * Turn parsed messages into display-ready, deliberately small statistics.
     * Pure and deterministic (Intl.Segmenter is used for Chinese word frequency).
     */
    function buildReport(parsed) {
        const meta = (parsed && parsed.meta) || {};
        const all = (parsed && parsed.messages) || [];
        const allNonSystem = all.filter((m) => m && !m.isSystem && m.text);
        if (!allNonSystem.length) throw new Error('这份聊天里没有可统计的消息。');

        const characterName = meta.characterName || 'TA';
        const userName = meta.userName || '你';
        const userMessages = allNonSystem.filter((m) => m.isUser);
        const characterMessages = allNonSystem.filter((m) => !m.isUser);
        const chats = allNonSystem;
        const total = chats.length;

        const dateList = chats.map((m) => m.date).filter((d) => d instanceof Date && !isNaN(d.getTime()));
        const hasDates = dateList.length > 0;
        let dateStart = null;
        let dateEnd = null;
        let spanDays = null;
        let activeDays = null;
        let longestStreak = null;
        let peakDay = null;
        let peakHour = null;
        let nightShare = null;
        let weekday = null;
        let nightCount = 0;

        if (hasDates) {
            dateList.sort((a, b) => a.getTime() - b.getTime());
            dateStart = dateList[0];
            dateEnd = dateList[dateList.length - 1];
            const dayCounts = new Map();
            const hourCounts = new Array(24).fill(0);
            const weekdayCounts = new Array(7).fill(0);
            const serialSet = new Set();
            for (const d of dateList) {
                const serial = daySerial(d);
                serialSet.add(serial);
                dayCounts.set(serial, (dayCounts.get(serial) || 0) + 1);
                hourCounts[d.getHours()]++;
                weekdayCounts[d.getDay()]++;
            }
            activeDays = serialSet.size;
            spanDays = Math.max(...serialSet) - Math.min(...serialSet) + 1;
            const sortedSerials = [...serialSet].sort((a, b) => a - b);
            let run = 1;
            longestStreak = 1;
            for (let i = 1; i < sortedSerials.length; i++) {
                if (sortedSerials[i] === sortedSerials[i - 1] + 1) run++;
                else run = 1;
                if (run > longestStreak) longestStreak = run;
            }
            let bestDaySerial = null;
            let bestDayCount = -1;
            for (const [serial, count] of dayCounts) {
                if (count > bestDayCount || (count === bestDayCount && serial < bestDaySerial)) {
                    bestDayCount = count; bestDaySerial = serial;
                }
            }
            peakDay = { date: new Date(bestDaySerial * DAY_MS).toISOString().slice(0, 10), count: bestDayCount };
            let bestHour = 0;
            for (let h = 1; h < 24; h++) if (hourCounts[h] > hourCounts[bestHour]) bestHour = h;
            peakHour = { hour: bestHour, count: hourCounts[bestHour], label: hourLabel(bestHour) };
            nightCount = hourCounts[0] + hourCounts[1] + hourCounts[2] + hourCounts[3] + hourCounts[4];
            nightShare = dateList.length ? nightCount / dateList.length : 0;
            let bestWeekday = 0;
            for (let i = 1; i < 7; i++) if (weekdayCounts[i] > weekdayCounts[bestWeekday]) bestWeekday = i;
            const weekdayNames = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
            weekday = { index: bestWeekday, label: weekdayNames[bestWeekday], count: weekdayCounts[bestWeekday] };
        }

        const words = topWords(chats, 8, [characterName, userName]);
        const charWords = topWords(characterMessages, 3, [characterName, userName]);
        const emojis = topEmojis(chats, 3);
        const laughCount = chats.filter((m) => LAUGH_RE.test(m.text)).length;
        const longest = chats.reduce((best, m) => {
            if (!best || m.text.length > best.length) return { length: m.text.length, isUser: m.isUser, name: m.isUser ? userName : characterName, excerpt: shortText(m.text, 70) };
            return best;
        }, null);
        const charNameExplicit = characterName && !/^(TA|unused)$/i.test(characterName);
        const userNameExplicit = userName && !/^(你|user|unused)$/i.test(userName);
        const countMentions = (messages, name, explicit) => {
            if (!explicit) return null;
            const needle = name.toLowerCase();
            let n = 0;
            for (const m of messages) if (m.text.toLowerCase().includes(needle)) n++;
            return n;
        };
        const userMentionsChar = countMentions(userMessages, characterName, charNameExplicit);
        const charMentionsUser = countMentions(characterMessages, userName, userNameExplicit);

        const quotes = buildQuotePool(characterMessages);
        const userShare = total ? userMessages.length / total : 0;
        const charShare = total ? characterMessages.length / total : 0;
        let vibe;
        if (hasDates && nightShare >= 0.3) vibe = '深夜酒馆常客';
        else if (hasDates && longestStreak >= 7 && activeDays / spanDays >= 0.8) vibe = '全勤陪伴';
        else if (hasDates && longestStreak >= 7) vibe = '长情陪伴';
        else if (laughCount >= 10) vibe = '哈哈哈搭子';
        else if (userShare >= 0.62) vibe = '话痨旅人';
        else if (charShare >= 0.62) vibe = '被话围着的人';
        else vibe = '慢慢聊的人';

        return {
            characterName,
            userName,
            generatedAt: new Date().toISOString(),
            totals: {
                messages: total,
                user: userMessages.length,
                character: characterMessages.length,
                system: (parsed && parsed.systemCount) || all.filter((m) => m.isSystem).length,
                charsUser: userMessages.reduce((n, m) => n + m.text.length, 0),
                charsCharacter: characterMessages.reduce((n, m) => n + m.text.length, 0),
                avgLength: Math.round(chats.reduce((n, m) => n + m.text.length, 0) / total),
                avgPerActiveDay: activeDays ? total / activeDays : null,
                activeDays,
                spanDays,
                longestStreak,
                userShare,
                charShare,
            },
            dates: hasDates ? { start: dateKey(dateStart), end: dateKey(dateEnd) } : null,
            peakDay,
            peakHour,
            nightShare,
            weekday,
            words,
            charCatchphrase: charWords[0] || null,
            emojis,
            laughCount,
            longest,
            mentions: { userMentionsCharacter: userMentionsChar, characterMentionsUser: charMentionsUser },
            quotes,
            vibe,
            hasDates,
        };
    }

    function buildShareText(report, includeLink) {
        const t = report.totals;
        const lines = [`我和 ${report.characterName} 的 SillyTavern 陪伴报告`];
        const metrics = report.dates
            ? [`相伴 ${t.spanDays} 天`, `聊了 ${t.messages} 条消息`]
            : [`聊了 ${t.messages} 条消息`];
        if (report.dates && t.longestStreak) metrics.push(`最长连续 ${t.longestStreak} 天`);
        lines.push(metrics.join(' · '));
        if (report.words && report.words.length) lines.push(`高频词：${report.words.slice(0, 3).map((w) => w.word).join(' / ')}`);
        if (report.vibe) lines.push(`称号：${report.vibe}`);
        if (includeLink !== false) lines.push('', '#SillyTavern #KeepcoreMemory', KEEPCORE_URL);
        return lines.join('\n');
    }

    return {
        KEEPCORE_URL,
        cleanMessageText,
        parseDate,
        parseChatFile,
        buildReport,
        buildShareText,
        topWords,
        topEmojis,
        buildQuotePool,
        shortText,
        dateKey,
        hourLabel,
    };
});

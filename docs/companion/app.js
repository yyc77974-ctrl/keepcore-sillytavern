(function () {
    'use strict';

    const core = window.CompanionReportCore;
    const card = window.CompanionCard;
    if (!core || !card) return;

    const $ = (sel) => document.querySelector(sel);
    const els = {
        hero: $('#upload-section'),
        report: $('#report-section'),
        dropzone: $('#dropzone'),
        fileInput: $('#file-input'),
        demoBtn: $('#demo-btn'),
        error: $('#error'),
        canvas: $('#share-canvas'),
        names: $('#report-names'),
        vibe: $('#report-vibe'),
        meta: $('#report-meta'),
        source: $('#report-source'),
        resetBtn: $('#reset-btn'),
        downloadBtn: $('#download-btn'),
        copyBtn: $('#copy-btn'),
        quotePanel: $('#quote-panel'),
        quoteText: $('#quote-text'),
        quoteToggle: $('#quote-toggle'),
        nextQuote: $('#next-quote'),
        factList: $('#fact-list'),
        factCount: $('#fact-count'),
        themeButtons: Array.from(document.querySelectorAll('.theme-btn')),
        toast: $('#toast'),
    };

    const state = {
        report: null,
        theme: 'paper',
        includeQuote: true,
        quoteIndex: 0,
        source: '',
    };
    let toastTimer = 0;
    let dragDepth = 0;

    function clearError() {
        els.error.hidden = true;
        els.error.textContent = '';
        els.dropzone.classList.remove('has-error');
    }

    function showError(message) {
        els.error.textContent = message || '读取失败，请换一份 SillyTavern 的 .jsonl 聊天导出。';
        els.error.hidden = false;
        els.dropzone.classList.add('has-error');
        // On the report screen the uploader is hidden; surface the error in view.
        if (els.hero.hidden) toast(message || '读取失败，请换一份 SillyTavern 的 .jsonl 聊天导出。');
    }

    function toast(message) {
        window.clearTimeout(toastTimer);
        els.toast.textContent = message;
        els.toast.classList.add('is-visible');
        toastTimer = window.setTimeout(() => els.toast.classList.remove('is-visible'), 2600);
    }

    function prettyDate(iso) {
        return String(iso || '').replaceAll('-', '.');
    }

    function formatCount(n) {
        return Number(n || 0).toLocaleString('zh-CN');
    }

    function buildFacts(r) {
        const t = r.totals;
        const facts = [];
        if (r.hasDates) {
            facts.push(`从 ${prettyDate(r.dates.start)} 到 ${prettyDate(r.dates.end)}，跨度 ${t.spanDays} 天，其中 ${t.activeDays} 天有聊天。`);
            if (r.peakDay) facts.push(`${prettyDate(r.peakDay.date)} 是最热闹的一天：${r.peakDay.count} 条消息。`);
            if (r.weekday) facts.push(`最常聊天的是${r.weekday.label}，一共 ${r.weekday.count} 条消息。`);
            if (r.peakHour) facts.push(`最常出没的时段是 ${r.peakHour.label}；凌晨 0–5 点的消息占 ${Math.round((r.nightShare || 0) * 100)}%。`);
        } else {
            facts.push('这份聊天没有带日期，所以日期类的小发现被跳过了。');
        }
        facts.push(`你说 ${t.user} 条，TA 说 ${t.character} 条，平均每条 ${t.avgLength} 个字。`);
        if (r.longest) facts.push(`最长的一条来自 ${r.longest.name}，一共 ${r.longest.length} 个字。`);
        if (r.laughCount) facts.push(`有 ${r.laughCount} 条消息里带着笑声。`);
        if (r.charCatchphrase) facts.push(`${r.characterName} 的口头禅是「${r.charCatchphrase.word}」。`);
        if (r.emojis && r.emojis.length) facts.push(`最常出现的表情是 ${r.emojis.map((e) => e.emoji).join(' ')}。`);
        if (r.mentions && r.mentions.userMentionsCharacter != null && r.mentions.characterMentionsUser != null
            && (r.mentions.userMentionsCharacter + r.mentions.characterMentionsUser) > 0) {
            facts.push(`你叫了 TA ${r.mentions.userMentionsCharacter} 次，TA 叫了你 ${r.mentions.characterMentionsUser} 次。`);
        }
        return facts;
    }

    function canvasDescription(r) {
        const t = r.totals;
        const bits = [`与 ${r.characterName} 的角色陪伴报告`];
        if (r.hasDates) bits.push(`相伴 ${t.spanDays} 天`);
        bits.push(`聊了 ${t.messages} 条消息`);
        return bits.join('，');
    }

    function updateQuoteUi() {
        const quotes = (state.report && state.report.quotes) || [];
        if (!quotes.length) {
            els.quotePanel.hidden = true;
            return;
        }
        els.quotePanel.hidden = false;
        const q = quotes[state.quoteIndex % quotes.length];
        els.quoteText.textContent = `“${q.text}”`;
        els.quoteToggle.checked = state.includeQuote;
        els.quotePanel.classList.toggle('is-muted', !state.includeQuote);
        els.nextQuote.hidden = quotes.length < 2;
        els.quoteToggle.disabled = false;
    }

    function renderCard() {
        if (!state.report) return;
        card.render(els.canvas, state.report, {
            theme: state.theme,
            includeQuote: state.includeQuote,
            quoteIndex: state.quoteIndex,
        });
        for (const btn of els.themeButtons) {
            btn.setAttribute('aria-pressed', String(btn.dataset.theme === state.theme));
        }
    }

    function showReport(report, options) {
        const opts = options || {};
        state.report = report;
        state.quoteIndex = 0;
        state.includeQuote = report.quotes && report.quotes.length > 0;
        state.source = opts.source || '';
        clearError();

        els.names.textContent = `${report.userName} × ${report.characterName}`;
        els.vibe.textContent = report.vibe || '一份回忆';
        if (report.hasDates) {
            els.meta.textContent = `相识于 ${prettyDate(report.dates.start)} · 最长连续 ${report.totals.longestStreak} 天`;
        } else {
            els.meta.textContent = `共 ${formatCount(report.totals.messages)} 条消息 · 聊天没有带日期`;
        }
        if (state.source) {
            els.source.hidden = false;
            els.source.textContent = state.source;
            els.source.title = state.source;
        } else {
            els.source.hidden = true;
        }

        const facts = buildFacts(report);
        els.factList.replaceChildren(...facts.map((text) => {
            const li = document.createElement('li');
            li.textContent = text;
            return li;
        }));
        els.factCount.textContent = `${facts.length} 条`;

        els.quoteToggle.checked = state.includeQuote;
        updateQuoteUi();
        els.canvas.setAttribute('aria-label', canvasDescription(report));

        renderCard();
        els.hero.hidden = true;
        els.report.hidden = false;
        document.body.classList.add('has-report');
        if (opts.scroll !== false) window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    function resetReport() {
        state.report = null;
        state.quoteIndex = 0;
        els.report.hidden = true;
        els.hero.hidden = false;
        document.body.classList.remove('has-report');
        els.fileInput.value = '';
        clearError();
        window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    async function handleFile(file) {
        if (!file) return;
        clearError();
        if (file.size === 0) {
            showError('这个文件是空的，换一份聊天记录试试。');
            return;
        }
        if (file.size > 80 * 1024 * 1024) {
            showError('这个文件有点大（超过 80MB）。建议在 SillyTavern 里先导出单个角色的聊天再试。');
            return;
        }
        try {
            const text = await file.text();
            const parsed = core.parseChatFile(text);
            const report = core.buildReport(parsed);
            showReport(report, { source: `文件 · ${file.name}` });
        } catch (err) {
            console.error(err);
            showError((err && err.message) || '读取失败，请换一份 SillyTavern 的 .jsonl 聊天导出。');
        } finally {
            // Allow selecting the same file again after fixing/resetting.
            els.fileInput.value = '';
        }
    }

    function loadDemo(options) {
        try {
            const text = window.DEMO_CHAT_JSONL;
            const parsed = core.parseChatFile(text);
            const report = core.buildReport(parsed);
            showReport(report, Object.assign({ source: '示例聊天 · 虚构' }, options || {}));
        } catch (err) {
            console.error(err);
            showError('示例数据加载失败，刷新页面再试试。');
        }
    }

    function safeFileName(name) {
        return String(name || 'TA')
            .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '')
            .replace(/\s+/g, '-')
            .slice(0, 36) || 'TA';
    }

    function downloadCard() {
        if (!state.report) return;
        const r = state.report;
        const stamp = (r.dates && r.dates.end) || new Date().toISOString().slice(0, 10);
        const filename = `陪伴报告-${safeFileName(r.characterName)}-${stamp}.png`;
        const trigger = (url, revoke) => {
            const a = document.createElement('a');
            a.href = url;
            a.download = filename;
            a.rel = 'noopener';
            document.body.appendChild(a);
            a.click();
            a.remove();
            if (revoke) window.setTimeout(() => URL.revokeObjectURL(url), 2000);
        };
        if (els.canvas.toBlob) {
            els.canvas.toBlob((blob) => {
                if (!blob) {
                    toast('浏览器没能生成 PNG，请换一个浏览器再试。');
                    return;
                }
                const url = URL.createObjectURL(blob);
                trigger(url, true);
                toast('分享卡已开始下载');
            }, 'image/png');
        } else {
            trigger(els.canvas.toDataURL('image/png'), false);
            toast('分享卡已开始下载');
        }
    }

    function copyWithTextarea(text) {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        document.body.appendChild(ta);
        ta.select();
        let ok = false;
        try { ok = document.execCommand('copy'); } catch (_) { ok = false; }
        ta.remove();
        if (!ok) throw new Error('copy failed');
    }

    async function copyShareText() {
        if (!state.report) return;
        const text = core.buildShareText(state.report);
        try {
            if (navigator.clipboard && window.isSecureContext) {
                await navigator.clipboard.writeText(text);
            } else {
                copyWithTextarea(text);
            }
            toast('分享文案已复制');
        } catch (_) {
            try {
                copyWithTextarea(text);
                toast('分享文案已复制');
            } catch (err) {
                toast('这个浏览器不允许自动复制，请手动复制分享文案。');
            }
        }
    }

    function bind() {
        els.fileInput.addEventListener('change', () => {
            const file = els.fileInput.files && els.fileInput.files[0];
            if (file) handleFile(file);
        });
        els.demoBtn.addEventListener('click', () => loadDemo());
        els.resetBtn.addEventListener('click', resetReport);
        els.downloadBtn.addEventListener('click', downloadCard);
        els.copyBtn.addEventListener('click', copyShareText);

        els.themeButtons.forEach((btn) => {
            btn.addEventListener('click', () => {
                if (!btn.dataset.theme || !card.THEMES[btn.dataset.theme]) return;
                state.theme = btn.dataset.theme;
                renderCard();
            });
        });

        els.quoteToggle.addEventListener('change', () => {
            state.includeQuote = els.quoteToggle.checked;
            updateQuoteUi();
            renderCard();
        });
        els.nextQuote.addEventListener('click', () => {
            const quotes = (state.report && state.report.quotes) || [];
            if (quotes.length < 2) return;
            state.quoteIndex = (state.quoteIndex + 1) % quotes.length;
            updateQuoteUi();
            renderCard();
        });

        document.addEventListener('dragover', (e) => {
            if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) e.preventDefault();
        });
        document.addEventListener('drop', (e) => {
            if (!e.dataTransfer || !e.dataTransfer.files || !e.dataTransfer.files.length) return;
            e.preventDefault();
            dragDepth = 0;
            els.dropzone.classList.remove('is-dragging');
            handleFile(e.dataTransfer.files[0]);
        });
        document.addEventListener('dragleave', (e) => {
            if (e.relatedTarget === null) {
                dragDepth = 0;
                els.dropzone.classList.remove('is-dragging');
            }
        });
        els.dropzone.addEventListener('dragenter', (e) => {
            e.preventDefault();
            dragDepth++;
            els.dropzone.classList.add('is-dragging');
        });
        els.dropzone.addEventListener('dragleave', () => {
            dragDepth = Math.max(0, dragDepth - 1);
            if (!dragDepth) els.dropzone.classList.remove('is-dragging');
        });
        els.dropzone.addEventListener('drop', () => {
            dragDepth = 0;
            els.dropzone.classList.remove('is-dragging');
        });
    }

    function boot() {
        bind();
        document.querySelectorAll('[data-keepcore]').forEach((link) => { link.href = core.KEEPCORE_URL; });
        const params = new URLSearchParams(window.location.search);
        if (params.get('card') === 'demo') {
            document.body.classList.add('card-export');
        }
        // Deliberately explicit so it is easy to link to a night-theme preview.
        if (params.get('theme') === 'night') state.theme = 'night';
        renderOrSyncTheme();
        if (params.get('card') === 'demo' || params.get('demo') === '1') {
            loadDemo({ scroll: false });
        }
        if (document.fonts && document.fonts.ready) {
            document.fonts.ready.then(() => { if (state.report) renderCard(); }).catch(() => {});
        }
    }

    function renderOrSyncTheme() {
        for (const btn of els.themeButtons) {
            btn.setAttribute('aria-pressed', String(btn.dataset.theme === state.theme));
        }
    }

    boot();
})();

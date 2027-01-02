/* Canvas share card — 1080 × 1440. No external fonts or images. */
(function (root) {
    'use strict';

    const W = 1080;
    const H = 1440;

    const FONTS = {
        sans: '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", "Hiragino Sans GB", sans-serif',
        serif: '"Songti SC", "STSong", "SimSun", "Noto Serif SC", Georgia, serif',
        num: 'Georgia, "Times New Roman", "Songti SC", serif',
        mono: 'Consolas, "Cascadia Mono", "Courier New", monospace',
    };

    const THEMES = {
        paper: {
            name: '奶油纸', night: false,
            bgTop: '#F6EEE0', bgBottom: '#EEDFC8',
            ink: '#20251F', muted: '#83755F', line: 'rgba(32,37,31,0.18)',
            accent: '#D4572F', accent2: '#3E5B49',
            panel: 'rgba(255,250,240,0.62)', panelLine: 'rgba(32,37,31,0.14)',
            pill: '#EADAC1', pillText: '#3D4338',
            footerBg: '#25352B', footerInk: '#FAF3E3', footerMuted: '#C9D2BF', footerAccent: '#F4B68A',
            glow: 'rgba(212,87,47,0.07)', dot: 'rgba(32,37,31,0.11)',
        },
        night: {
            name: '夜聊蓝', night: true,
            bgTop: '#101A20', bgBottom: '#1A2C2D',
            ink: '#F5EAD8', muted: '#9CABA3', line: 'rgba(245,234,216,0.19)',
            accent: '#E7A36B', accent2: '#89C3AC',
            panel: 'rgba(240,230,208,0.055)', panelLine: 'rgba(245,234,216,0.14)',
            pill: '#283A3A', pillText: '#ECE1CC',
            footerBg: '#E7A36B', footerInk: '#1C241D', footerMuted: '#3F4E41', footerAccent: '#1C241D',
            glow: 'rgba(231,163,107,0.09)', dot: 'rgba(245,234,216,0.13)',
        },
    };

    function font(size, weight, family) {
        return `${weight || 400} ${size}px ${family || FONTS.sans}`;
    }

    function roundRect(ctx, x, y, w, h, r) {
        const rr = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
        ctx.beginPath();
        ctx.moveTo(x + rr, y);
        ctx.lineTo(x + w - rr, y);
        ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
        ctx.lineTo(x + w, y + h - rr);
        ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
        ctx.lineTo(x + rr, y + h);
        ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
        ctx.lineTo(x, y + rr);
        ctx.quadraticCurveTo(x, y, x + rr, y);
        ctx.closePath();
    }

    function fitFont(ctx, text, maxWidth, startSize, minSize, weight, family) {
        let size = startSize;
        while (size > minSize) {
            ctx.font = font(size, weight, family);
            if (ctx.measureText(text).width <= maxWidth) return size;
            size -= 4;
        }
        return minSize;
    }

    function ellipsize(ctx, text, maxWidth) {
        if (ctx.measureText(text).width <= maxWidth) return text;
        let s = text;
        while (s.length && ctx.measureText(s + '…').width > maxWidth) s = s.slice(0, -1);
        return s.trimEnd() + '…';
    }

    function wrapLines(ctx, text, maxWidth, maxLines) {
        const chars = [...String(text || '').replace(/\s+/g, ' ').trim()];
        const lines = [];
        let line = '';
        let i = 0;
        for (; i < chars.length; i++) {
            const test = line + chars[i];
            if (ctx.measureText(test).width > maxWidth && line) {
                lines.push(line.trimEnd());
                line = chars[i].trimStart();
                if (lines.length === maxLines) break;
            } else {
                line = test;
            }
        }
        if (lines.length < maxLines) {
            if (line.trim()) lines.push(line.trimEnd());
        } else if (i < chars.length && lines.length) {
            lines[lines.length - 1] = ellipsize(ctx, lines[lines.length - 1] + '…', maxWidth);
        }
        return lines;
    }

    function spaced(ctx, px) {
        if ('letterSpacing' in ctx) ctx.letterSpacing = `${px}px`;
    }

    function sparkle(ctx, cx, cy, r, color) {
        ctx.save();
        ctx.translate(cx, cy);
        ctx.fillStyle = color;
        ctx.beginPath();
        for (let i = 0; i < 8; i++) {
            const angle = Math.PI / 4 * i - Math.PI / 2;
            const rad = i % 2 === 0 ? r : r * 0.28;
            const x = Math.cos(angle) * rad, y = Math.sin(angle) * rad;
            if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.fill();
        ctx.restore();
    }

    function dateDot(s) { return String(s || '').replaceAll('-', '.'); }

    function emptyLine(ctx, theme, x, y, text, size, color) {
        ctx.font = font(size, 400, FONTS.sans);
        ctx.fillStyle = color || theme.muted;
        ctx.fillText(text, x, y);
    }

    /**
     * Draw the card. `report` is the result of CompanionReportCore.buildReport().
     * options: { theme: 'paper'|'night', includeQuote: boolean, quoteIndex: number }
     */
    function draw(ctx, report, options) {
        const o = options || {};
        const theme = THEMES[o.theme] || THEMES.paper;
        const t = report.totals;
        const M = 72;
        const maxW = W - 2 * M;
        ctx.save();
        ctx.textBaseline = 'alphabetic';
        ctx.textAlign = 'left';

        // Background: soft two-stop wash + glow + sparse paper dots.
        const bg = ctx.createLinearGradient(0, 0, W * 0.85, H);
        bg.addColorStop(0, theme.bgTop);
        bg.addColorStop(1, theme.bgBottom);
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, W, H);
        const glow = ctx.createRadialGradient(W - 50, 110, 20, W - 50, 110, 520);
        glow.addColorStop(0, theme.glow);
        glow.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = glow;
        ctx.fillRect(0, 0, W, H);
        for (let i = 0; i < 160; i++) {
            const px = ((i * 197.33) % W + 13) % W;
            const py = ((i * 263.71) % H + 29) % H;
            ctx.beginPath();
            ctx.arc(px, py, 1.3 + (i % 3) * 0.4, 0, Math.PI * 2);
            ctx.fillStyle = theme.dot;
            ctx.fill();
        }

        // Border frame
        ctx.strokeStyle = theme.line;
        ctx.lineWidth = 2;
        roundRect(ctx, 34, 34, W - 68, H - 68, 34);
        ctx.stroke();
        // inner corner accents
        ctx.strokeStyle = theme.accent;
        ctx.lineWidth = 4;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(M, 94); ctx.lineTo(M + 46, 94);
        ctx.moveTo(M, 94); ctx.lineTo(M, 74);
        ctx.stroke();

        // Top kicker + date range
        ctx.fillStyle = theme.accent;
        ctx.font = font(21, 700, FONTS.sans);
        spaced(ctx, 3);
        const kickerX = M + 60;
        ctx.fillText('SILLYTAVERN', kickerX, 100);
        const kickerW = ctx.measureText('SILLYTAVERN').width;
        spaced(ctx, 0);
        ctx.fillStyle = theme.muted;
        ctx.font = font(21, 500, FONTS.sans);
        ctx.fillText('· 角色陪伴报告', kickerX + kickerW + 13, 100);
        if (report.dates) {
            ctx.textAlign = 'right';
            ctx.font = font(22, 500, FONTS.num);
            ctx.fillStyle = theme.muted;
            ctx.fillText(`${dateDot(report.dates.start)}  —  ${dateDot(report.dates.end)}`, W - M, 100);
            ctx.textAlign = 'left';
        }

        // Character name (auto-fit for long names)
        ctx.fillStyle = theme.ink;
        const name = String(report.characterName || 'TA');
        const nameSize = fitFont(ctx, name, maxW - 30, 108, 60, 700, FONTS.serif);
        ctx.font = font(nameSize, 700, FONTS.serif);
        ctx.fillText(name, M - 2, 252);
        // faint rule under the name
        ctx.strokeStyle = theme.line;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(M, 290); ctx.lineTo(W - M, 290);
        ctx.stroke();

        // Vibe badge on the right side of the hero
        if (report.vibe) {
            ctx.font = font(22, 600, FONTS.sans);
            const pillW = ctx.measureText(report.vibe).width + 44;
            const px = W - M - pillW;
            ctx.fillStyle = theme.pill;
            roundRect(ctx, px, 190, pillW, 46, 23);
            ctx.fill();
            ctx.fillStyle = theme.accent2;
            ctx.fillText(report.vibe, px + 22, 221);
        }

        // Huge "together for N days" number
        const hasDays = report.hasDates && t.spanDays != null;
        const heroNum = hasDays ? String(t.spanDays) : String(t.messages);
        const heroUnit = hasDays ? '天' : '条消息';
        ctx.fillStyle = theme.ink;
        ctx.font = font(244, 700, FONTS.num);
        ctx.fillText(heroNum, M - 8, 534);
        const numW = ctx.measureText(heroNum).width;
        ctx.font = font(50, 600, FONTS.serif);
        ctx.fillStyle = theme.accent;
        ctx.fillText(heroUnit, M + numW + 20, 528);
        // tiny label to the right of the number
        ctx.fillStyle = theme.muted;
        ctx.font = font(24, 500, FONTS.sans);
        const heroLabel = hasDays ? '一起走过的日子' : '你们聊过的消息';
        ctx.fillText(heroLabel, M + numW + 24, 434);

        if (report.hasDates) {
            ctx.fillStyle = theme.ink;
            ctx.font = font(27, 500, FONTS.sans);
            ctx.fillText(
                `${report.userName} × ${report.characterName} · 共 ${t.messages} 条消息`,
                M, 592
            );
        } else {
            ctx.fillStyle = theme.muted;
            ctx.font = font(25, 400, FONTS.sans);
            ctx.fillText('这份聊天没有带日期，先给你看消息数 ~', M, 592);
        }

        // Stats panel 2 × 2
        const panelY = 635;
        const panelH = 320;
        ctx.fillStyle = theme.panel;
        roundRect(ctx, M, panelY, maxW, panelH, 28);
        ctx.fill();
        ctx.strokeStyle = theme.panelLine;
        ctx.lineWidth = 2;
        roundRect(ctx, M, panelY, maxW, panelH, 28);
        ctx.stroke();
        // inner hairline dividers
        ctx.strokeStyle = theme.panelLine;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(W / 2, panelY + 30); ctx.lineTo(W / 2, panelY + panelH - 30);
        ctx.moveTo(M + 30, panelY + panelH / 2); ctx.lineTo(W - M - 30, panelY + panelH / 2);
        ctx.stroke();

        const cells = [
            {
                label: '聊了',
                value: `${t.messages} 条消息`,
                sub: `你 ${t.user} 条 · TA ${t.character} 条`,
            },
            {
                label: '最长连续',
                value: report.hasDates ? `${t.longestStreak} 天` : '—',
                sub: report.hasDates ? `有聊天的日子 ${t.activeDays} / ${t.spanDays} 天` : '聊天记录里没有日期',
            },
            {
                label: '最常出没',
                value: report.peakHour ? report.peakHour.label : '—',
                sub: report.hasDates ? `凌晨 0–5 点的消息 ${Math.round((report.nightShare || 0) * 100)}%` : '聊天记录里没有日期',
            },
            {
                label: '一起笑了',
                value: `${report.laughCount} 次`,
                sub: report.longest ? `最长的一条 ${report.longest.length} 字` : '',
            },
        ];
        const colX = [M + 34, W / 2 + 28];
        const rowY = [panelY + 22, panelY + panelH / 2 + 16];
        for (let i = 0; i < 4; i++) {
            const cx = colX[i % 2], cy = rowY[Math.floor(i / 2)];
            ctx.fillStyle = theme.muted;
            ctx.font = font(21, 600, FONTS.sans);
            ctx.fillText(cells[i].label, cx, cy + 22);
            ctx.fillStyle = theme.ink;
            const valueSize = fitFont(ctx, cells[i].value, maxW / 2 - 58, 46, 28, 700, FONTS.serif);
            ctx.font = font(valueSize, 700, FONTS.serif);
            ctx.fillText(cells[i].value, cx, cy + 78);
            ctx.fillStyle = theme.muted;
            ctx.font = font(20, 400, FONTS.sans);
            ctx.fillText(ellipsize(ctx, cells[i].sub, maxW / 2 - 58), cx, cy + 115);
        }

        // Word pills
        const words = (report.words || []).slice(0, 4);
        let y = 1000;
        ctx.fillStyle = theme.muted;
        ctx.font = font(21, 600, FONTS.sans);
        ctx.fillText('你们的高频词', M, y);
        if (words.length) {
            let px = M;
            for (const w of words) {
                const text = w.word;
                ctx.font = font(31, 600, FONTS.sans);
                const tw = ctx.measureText(text).width;
                ctx.font = font(16, 500, FONTS.num);
                const cw = ctx.measureText(String(w.count)).width;
                const pillW = 19 + tw + 8 + cw + 18;
                if (px + pillW > W - M) break;
                ctx.fillStyle = theme.pill;
                roundRect(ctx, px, y + 20, pillW, 56, 28);
                ctx.fill();
                ctx.fillStyle = theme.pillText;
                ctx.font = font(31, 600, FONTS.sans);
                ctx.fillText(text, px + 19, y + 58);
                // the count sits in the accent, tiny and after the word
                ctx.font = font(16, 500, FONTS.num);
                ctx.fillStyle = theme.muted;
                ctx.fillText(String(w.count), px + 19 + tw + 8, y + 59);
                px += pillW + 26;
            }
        } else {
            emptyLine(ctx, theme, M, y + 48, '聊天还太少，暂时没有口头禅。', 26);
        }

        // A single quote from the character (optional)
        const quotes = report.quotes || [];
        const qi = (((o.quoteIndex || 0) % Math.max(1, quotes.length)) + Math.max(1, quotes.length)) % Math.max(1, quotes.length);
        const quote = o.includeQuote !== false && quotes.length ? quotes[qi] : null;
        if (quote) {
            const qY = 1122;
            ctx.fillStyle = theme.accent;
            ctx.font = font(94, 700, FONTS.num);
            ctx.fillText('“', M - 10, qY + 42);
            const qX = M + 66;
            const qW = maxW - 70;
            ctx.fillStyle = theme.ink;
            ctx.font = font(34, 500, FONTS.serif);
            const lines = wrapLines(ctx, quote.text, qW, 2);
            let base = qY + 8;
            for (const line of lines) {
                ctx.fillText(line, qX, base);
                base += 48;
            }
            ctx.fillStyle = theme.muted;
            ctx.font = font(21, 500, FONTS.sans);
            ctx.textAlign = 'right';
            ctx.fillText(`— ${report.characterName}`, W - M, base + 2);
            ctx.textAlign = 'left';
        }

        // Keepcore call-to-action footer
        const fy = 1250;
        ctx.fillStyle = theme.footerBg;
        roundRect(ctx, M, fy, maxW, 104, 26);
        ctx.fill();
        ctx.fillStyle = theme.footerInk;
        ctx.font = font(29, 700, FONTS.sans);
        ctx.fillText('想让 TA 真的记得你？', M + 30, fy + 44);
        ctx.fillStyle = theme.footerAccent;
        ctx.font = font(27, 700, FONTS.serif);
        ctx.fillText('Keepcore Memory', M + 335, fy + 44);
        ctx.fillStyle = theme.footerMuted;
        ctx.font = font(19, 500, FONTS.sans);
        ctx.fillText(
            ellipsize(ctx, '会改口、记得住、不串人的酒馆记忆 · ' + String(window.CompanionReportCore ? window.CompanionReportCore.KEEPCORE_URL : '').replace(/^https?:\/\//, ''), maxW - 60),
            M + 30, fy + 80
        );

        ctx.textAlign = 'center';
        ctx.fillStyle = theme.muted;
        ctx.font = font(18, 400, FONTS.sans);
        ctx.fillText('本报告在浏览器本地生成 · 聊天记录没有离开你的电脑', W / 2, 1390);

        ctx.restore();
    }

    function render(canvas, report, options) {
        if (canvas.width !== W) canvas.width = W;
        if (canvas.height !== H) canvas.height = H;
        draw(canvas.getContext('2d'), report, options);
    }

    root.CompanionCard = { W, H, THEMES, draw, render };
})(typeof globalThis !== 'undefined' ? globalThis : this);

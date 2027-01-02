# Keepcore Memory for SillyTavern

[中文说明](README.zh-CN.md)

200 messages in, your character thinks your friend's address is yours.
You moved last week; it still asks about the old place.

**Corrections retire old facts. Every memory keeps its source. Nobody gets mixed up.**

- **Corrections supersede**: say "I moved, now I live in Beijing" and the old address retires instead of resurfacing.
- **Provenance**: every memory keeps the original wording — who said it, when.
- **No cross-person leaks**: your friend in Guangzhou never becomes *you* in Guangzhou.
- **No evidence, no injection**: nothing clearly matches, nothing is forced into the prompt.

Free by default: no server, no account, no API key. Data stays in your browser.
In Settings you can search, inspect and delete single memories, and choose the memory
scope. New installs default to **this chat only**; an updated install keeps the older
per-character/group sharing until you switch it in Settings. Bare follow-ups
("continue", "and then?") reuse earlier user messages for recall.

## Install (free, 1 minute)

1. In SillyTavern, open **Extensions → Install extension** and paste:
   `https://github.com/yyc77974-ctrl/keepcore-sillytavern`
2. Reload and check **Keepcore Memory** is enabled.
3. Just chat. Memories store and inject automatically.


## Free extra: companion report card

[**酒馆回忆 · SillyTavern companion report**](https://yyc77974-ctrl.github.io/keepcore-sillytavern/companion/) — drop in an exported
SillyTavern chat (`.jsonl`) and get a shareable 1080×1440 card: how long you
have talked, late-night share, catchphrases, laughter count. It runs entirely
in your browser; the chat file is never uploaded. No install needed, and a
built-in fictional demo works without any file.

## Tested

200-round-scale long chat, 20 memory questions (corrections / cross-person / unrelated). v1.8.1 scored **17/20** in a real SillyTavern; v1.8.5 re-ran the same card in a real SillyTavern 1.20.2 (injection-level grading, no LLM judge): **20/20**. The same card also scores 20/20 in an offline injection replay (`tests/pressure-card.test.mjs`).
Questions and judging are public in the [memory pressure test](docs/memory-pressure-test.md) — run the same card on any extension.

## Optional upgrade: bridge mode (paid full edition)

Owners of the Keepcore Memory full edition (one-time USD 4.99, current 1.7.7)
can switch Mode → Bridge to a local backend for SQLite hard isolation,
swipe/edit/delete rollback, pinned canon, and optional LLM extraction.
The free mode never requires it. Disclosure: extension is free MIT;
the full-edition backend is sold separately.

## Known limits

- Recall is lexical, not semantic; heavy paraphrases can miss.
- Empty-on-no-match is best-effort, not a guarantee; word collisions can mis-recall.
- The 20/20 is one fixed 20-question card (real SillyTavern, injection-level grading, no LLM judge); other phrasings or datasets can still miss.
- Storage lives in one browser profile; export JSON before switching machines.
- New installs default to per-chat memory. Upgraded installs keep per-character sharing until you switch **Memory scope → This chat only**.
- Score history: early 0.1.0 19/20; v1.8.1 real-ST 17/20; v1.8.5 real-ST 20/20 (same card).

## License

Extension code: MIT. Optional full-edition backend: separate commercial license.

1.8.5: recall fixes for the three missed pressure-card questions — colour words like 橘 in 橘猫 match a question about 颜色, very long questions that only share a generic fragment (量子计算机 vs 计算机专业) stay gated out, and correcting one clause of a multi-fact sentence keeps the other clause as an active residual (学校在武汉 survives the move to 北京). Real-ST re-run 20/20 (also offline replay 20/20). 1.8.4: new installs default to per-chat memory (upgraded installs keep per-character sharing), bare follow-ups reuse earlier user messages for recall. 1.8.3: settings-page memory list (search / single delete), Memory scope setting (per character/group or this chat only), import restores chatId. 1.8.2: lossless export/import (correction state and slots survive), deleting/editing the correcting message un-retires the old value again, export is a plain Lite-compatible JSON array, plus `node --test` regression tests in `tests/`. 1.8.1: correction-supersede recognises natural phrasings. 1.8.0: free local default, bridge optional.

## Tests

`node --test` (Node 20+, no dependencies) runs the pure-function regression tests in `tests/`.

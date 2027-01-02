# Keepcore Memory for SillyTavern

[中文说明](README.zh-CN.md)

200 messages in, your character thinks your friend's address is yours.
You moved last week; it still asks about the old place.

**Corrections retire old facts. Every memory keeps its source. Nobody gets mixed up.**

- **Corrections supersede**: say "I moved, now I live in Beijing" and the old address retires instead of resurfacing.
- **Provenance**: every memory keeps the original wording — who said it, when.
- **No cross-person leaks**: your friend in Guangzhou never becomes *you* in Guangzhou.
- **No evidence, no injection**: nothing clearly matches, nothing is forced into the prompt.

Free by default: no server, no account, no API key. Data stays in your browser, isolated per character.

## Install (free, 1 minute)

1. In SillyTavern, open **Extensions → Install extension** and paste:
   `https://github.com/yyc77974-ctrl/keepcore-sillytavern`
2. Reload and check **Keepcore Memory** is enabled.
3. Just chat. Memories store and inject automatically.

## Tested

200-round-scale long chat, 20 memory questions (corrections / cross-person / unrelated), v1.8.1 in a real SillyTavern: **17/20**.
Questions and judging are public in the [memory pressure test](docs/memory-pressure-test.md) — run the same card on any extension.

## Optional upgrade: bridge mode (paid full edition)

Owners of the Keepcore Memory full edition (one-time USD 4.99, current 1.7.7)
can switch Mode → Bridge to a local backend for SQLite hard isolation,
swipe/edit/delete rollback, pinned canon, and optional LLM extraction.
The free mode never requires it. Disclosure: extension is free MIT;
the full-edition backend is sold separately.

## Known limits

- Recall is lexical, not semantic; heavy paraphrases can miss (pressure-test Q13).
- Empty-on-no-match is best-effort, not a guarantee; word collisions can mis-recall (Q15).
- Storage lives in one browser profile; export JSON before switching machines.
- An early 0.1.0 build scored 19/20; current 1.8.1 score is the 17/20 above.

## License

Extension code: MIT. Optional full-edition backend: separate commercial license.

1.8.1: correction-supersede recognises natural phrasings. 1.8.0: free local default, bridge optional.

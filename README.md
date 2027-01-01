# Keepcore Memory for SillyTavern

[中文说明](README.zh-CN.md)

Long chats make characters forget, mix up personas, and attribute your
friend's address to you. This extension is built to fix exactly that.

It automatically stores your conversation as local memories, isolated per
character. Before each generation, it picks the past messages actually
relevant to your latest message and injects them into the context. If
nothing clearly matches, it injects nothing instead of making something up.
All data stays in your browser (IndexedDB). No server, no API key.

## Install

In SillyTavern, open the Extensions panel → Install extension from URL, and paste:

https://github.com/yyc77974-ctrl/keepcore-sillytavern

Refresh the page. If you see the **Keepcore Memory** drawer in extension
settings, it worked.

Manual install also works: download this repository and put the whole folder
into `data/<your-username>/extensions/`, then restart SillyTavern.

## What it does

- **Automatic capture**: messages from you and the character are stored
  automatically, isolated per character (or group chat). Switch character,
  switch memory — no cross-talk.
- **Recall before generation**: bilingual lexical matching against your
  latest message (Chinese unigrams + bigrams, English stemming, IDF
  weighting); the most relevant memories are injected into context.
- **Evidence gate**: no clear match, no injection. A single overlapping
  word is not enough, and "my friend lives in Guangzhou" will not be used
  to answer "where do I live".
- **Corrections outrank stale facts**: newer statements rank above older
  ones, and update markers ("moved to", "now", "no longer") get extra
  weight — "I moved to Shenzhen" beats "I live in Beijing".
- **Emotion tags + export**: each memory carries a basic emotion tag.
  Export/import as JSON (compatible with Keepcore Lite), clear per character.

## Tested (no hype)

Tested in a real SillyTavern instance with the bundled character Seraphina:
after 200 turns of fictional conversation, 19 of 20 memory questions were
answered correctly. The one half-miss: "afraid of thunder" came back as
"afraid of the dark". Corrections (moving house, changing tastes) and
friend-address attribution were specifically tested.

This is a single-character, fictional-scenario small sample, not a public
benchmark. That is the size of the claim.

A separate 3,000-turn simulated-host run stored ~5,962 memories with all
recall checkpoints passing; recall latency was ~333 ms at ~5,900 memories.
That run was simulated, not a real SillyTavern session, and is labeled as such.


![Recall test after 200 turns](docs/recall-test-200rounds.png)

## Honest limitations

- Recall is lexical, not semantic: rephrase with zero keyword overlap and
  it will not be found (there is a small synonym table; it does not save
  everything).
- Messages are stored verbatim (truncated at 4,000 characters). The free
  edition has no LLM summarization.
- Editing or deleting chat messages does not retroactively change stored
  memories. Use export → edit → import, or clear the character.
- Memories live in your browser. Clearing site data clears them too —
  export backups of anything important.

## When would you need the paid edition?

The free edition is enough for everyday chatting. Consider paying only if:

- your memories grow past ~10k entries and recall starts to feel slow,
  and you want indexed retrieval;
- you run multiple personas/characters and want trust grading and
  attribution filtering against cross-talk;
- you want vector semantic recall (find it even when rephrased);
- you want to plug memory into your own app via MCP / CLI / a visual
  dashboard, with verbatim provenance and correction history.

Disclosure: this extension is free and fully functional on its own. The
paid full edition of Keepcore Memory is a separate product by the same
author. It connects through the optional Backend URL setting (pointing at
a full-edition service running on your own machine; on failure the
extension falls back to the local free edition automatically). Purchase
link is in the Lite repository:
https://github.com/yyc77974-ctrl/keepcore-memory-lite

## Settings

Extensions panel → Keepcore Memory: master switch, store user/character
messages toggles, recall count (default 5), injection depth (default 4),
Backend URL/token (optional, empty by default).

Slash commands (depending on SillyTavern version support):
`/keepcore-recall <query>`, `/keepcore-stats`.

## Privacy

The free edition never sends data out of your browser. If you fill in a
Backend URL, messages are sent to that server — only fill in one you trust
(usually your own 127.0.0.1).

## License

MIT. The free-edition logic comes from Keepcore Memory Lite (also MIT).

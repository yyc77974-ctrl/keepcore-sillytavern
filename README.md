# Keepcore Memory for SillyTavern

[中文说明](README.zh-CN.md)

Long chats make characters forget, mix up personas, and attribute your
friend's address to you. This extension is built to fix exactly that —
and it is **free by default**: install it, chat, done. No server, no
account, no purchase, no API key.

## Install (free, 1 minute)

1. In SillyTavern, open **Extensions → Install extension** and paste:
   `https://github.com/yyc77974-ctrl/keepcore-sillytavern`
2. Reload SillyTavern and check the **Keepcore Memory** drawer is enabled.
3. Just chat. Memories are stored automatically and injected before
   generation when relevant.

## Free local mode (default)

- **Data stays in your browser** (IndexedDB), isolated per character
  or group. Nothing is sent anywhere.
- Bilingual lexical recall (Chinese + English): newer statements
  outrank older ones, and a clear correction ("I moved to Shenzhen")
  retires the old value ("I live in Beijing") instead of recalling both.
- Another person's facts don't leak into first-person answers — your
  friend living in Guangzhou won't become *you* living in Guangzhou.
- When nothing clearly matches, nothing is injected instead of
  forcing a wrong memory into the prompt.
- Basic emotion tags, export/import JSON, clear-per-character.

Honest limits of the free mode: recall is lexical, not semantic —
heavy paraphrases can miss; storage lives in one browser profile, so
export JSON if you switch machines; very large stores add a small
per-generation delay.

## Optional upgrade: bridge mode (paid full edition)

If you own the **Keepcore Memory full edition** (separate one-time
purchase, USD 4.99; current version 1.7.7, 1280 tests), switch
**Mode → Bridge** in the extension drawer, start the backend you run
locally (default `http://127.0.0.1:8765`, one-click
`start_keepcore_st.bat` in the full-edition package), paste its token,
and click **Test Connection**.

Bridge mode adds hard character/chat/branch isolation in a local
SQLite store, swipe/edit/delete rollback, pinned canon that never
decays, and optional LLM fact extraction through an endpoint **you**
configure (off by default; when enabled, turn text is sent to that
endpoint). Switching modes never deletes your free local memories —
switch back and they are still there. Existing bridge users keep
their saved URL/token and stay in bridge mode after updating.

Disclosure: this extension is free and MIT-licensed. The full-edition
backend it can optionally connect to is sold separately under a
commercial license. You never need it to use the free mode.

## Testing notes

The free local logic was tested earlier in a real SillyTavern 1.20.2
install with the built-in Seraphina character over 200 rounds: 19 of
20 memory questions answered correctly (95%). One honest miss: a
fear-of-thunder fact came back as fear of the dark. That test was the
earlier standalone free build (0.1.0); the merged 1.8.x build keeps
that logic and adds mode switching, verified by automated tests —
it has not yet been re-run through a full 200-round live session.

## License

Extension code: MIT. The optional Keepcore Memory full-edition
backend is sold under a separate commercial license.

Version 1.8.1: correction-supersede now recognises natural phrasings ("I moved, now I live in X") so stale residence/employer/name values retire correctly. 1.8.0 merged build — free local mode is the default,
full-edition bridge is an optional upgrade in settings.

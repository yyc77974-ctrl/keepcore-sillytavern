# Keepcore Memory for SillyTavern

[中文说明](README.zh-CN.md)

Long chats make characters forget, mix up personas, and attribute your
friend's address to you. This extension is built to fix exactly that.

## Version 1.7.6-st: local bridge edition

This version talks to the **Keepcore Memory 1.7.6 local bridge** running
on your own machine (SQLite storage, `http://127.0.0.1:8765`). It is no
longer the standalone browser-only build: you need the Keepcore Memory
full edition backend running locally. The full edition is a one-time
USD 4.99 purchase; this extension itself is MIT-licensed.

What the bridge edition adds:

- Hard isolation per character, chat and branch — storylines do not
  bleed into each other.
- Swipe / edit / delete roll back the derived memories for those turns;
  pinned canon settings are exempt by default.
- Pinned settings that never decay, story time and turn numbers recorded
  alongside real timestamps.
- Optional LLM fact extraction (off by default): long roleplay turns can
  be distilled into atomic facts through an API endpoint **you**
  configure. When enabled, turn text is sent to that endpoint; memory
  storage itself stays in your local SQLite file.

## Install

1. Install this extension from URL in SillyTavern:
   `https://github.com/yyc77974-ctrl/keepcore-sillytavern`
2. Start the Keepcore Memory 1.7.6 local bridge (one-click
   `start_keepcore_st.bat` in the full edition package) and copy the
   printed Write / SillyTavern Token.
3. In the extension drawer, confirm the Bridge URL
   (`http://127.0.0.1:8765`), paste the token, and click
   **Test Connection**.

Tested earlier in a real SillyTavern 1.20.2 install with the built-in
Seraphina character over 200 rounds: 19 of 20 memory questions answered
correctly (95%). One honest miss: a fear-of-thunder fact came back as
fear of the dark.

## License

Extension code: MIT. The Keepcore Memory full edition backend is sold
under a separate commercial license.

1.7.6: automatic correction supersede, rollback revives replaced values, export preserves isolation/pins, same fact across characters no longer collides. Full version 1241 tests, USD 4.99 one-time.

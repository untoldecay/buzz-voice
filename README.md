# Voice: a Buzz 1.0 plugin that reads messages aloud

Hover a message and click the speaker icon (also **Read aloud** in the message menu). While it reads, **Stop** sits beside the message's time; playing another message stops the first.

| Language | Engine | Where it runs |
|---|---|---|
| French | [Tiny Voca French](https://huggingface.co/ymelka/tiny-voca-french) (5 voices) | The voice server, `voice.decaylab.com`: audio made on request, never stored, texts not logged |
| English | [Tiny Voca](https://github.com/n4ze3m/tiny-voca) (2 voices) | On your Mac, in a Web Worker. The 8 MB model downloads once and is checked by its hash |
| Either | The Mac's voices | Fallback when Tiny Voca can't play, or your choice in Settings |

The language is guessed per message. Code blocks are read as "code", links by their text, bare URLs as "link". Recent clips stay in memory so a replay starts at once.

**Settings → Voice** picks the engine and voice per language, the speed, and the fallback, with a sample to try.

## Install

In Buzz 1.0: **Settings → Plugins → Manage plugins → Add → Add from Git**, repository `https://github.com/untoldecay/buzz-voice`, folder `plugin`. Buzz shows that the plugin connects to `https://voice.decaylab.com`; confirm. Later versions: **Update** on the plugin in Settings.

## Develop

- `src/`: the plugin (text, audio, engines, speaker, Settings UI). `npm run build` bundles it, with the English worker inlined, into `plugin/plugin.js`, the one file Buzz loads.
- `vendor/tiny-voca-js/`: tiny-voca's plain-JS engine, unchanged (Apache-2.0, see `SOURCE.md`).
- `server/`: the voice server (Python, tiny-voca French with eSpeak NG), packaged for Cloudron. `POST /v1/speak {text, voice, speed}` answers `{format: "wav", audio: base64}`; `GET /v1/voices`; `GET /v1/models/tiny-voca-js.gguf`. Limits: 1500 characters; 60 requests a minute per address (the one Cloudron's proxy writes) and 600 in all; 6 English model downloads an hour per address; a queue of 6.
- Tests: `npm test` (put `tiny-voca-js.gguf` in `.models/` to include the real English model).

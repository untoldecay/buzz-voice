# Voice: a Buzz 1.0 plugin that reads messages aloud

Hover a message and click the speaker icon (also **Read aloud** in the message menu). While it reads, **Stop** sits beside the message's time; playing another message stops the first.

**Settings → Voice → Quality** chooses between two sets of voices:

| Quality | Language | Engine | Where it runs |
|---|---|---|---|
| Fastest | French | [Tiny Voca French](https://huggingface.co/ymelka/tiny-voca-french) (5 voices) | The voice server, `voice.decaylab.com`: audio made on request, never stored, texts not logged |
| Fastest | English | [Tiny Voca](https://github.com/n4ze3m/tiny-voca) (2 voices) | On your Mac, in a Web Worker. The 8 MB model downloads once and is checked by its hash |
| Best quality | Both | [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) (1 French voice, 5 English) | The voice server. Reading starts 2 to 4 seconds later |
| | Either | The Mac's voices | Fallback when the voice can't play, or your choice in Settings |

The language is guessed per message. Code blocks are read as "code", links by their text, bare URLs as "link". Recent clips stay in memory so a replay starts at once.

**Settings → Voice** also picks the engine and voice per language, the speed, and the fallback, with a sample to try.

## Install

In Buzz 1.0: **Settings → Plugins → Manage plugins → Add → Add from Git**, repository `https://github.com/untoldecay/buzz-voice`, folder `plugin`. Buzz shows that the plugin connects to `https://voice.decaylab.com`; confirm. Later versions: **Update** on the plugin in Settings.

## On a phone

The voice server also reads text sent by an iPhone Shortcut: copy a message's text, then POST `{"text": …}` to `https://voice.decaylab.com/v1/speak` with **Get Contents of URL**, take `audio` with **Get Dictionary Value**, **Base64 Encode** in Decode mode, **Set Name** `voice.wav` and **Play Sound**. The server guesses French or English. Add `"quality": "best"` for Kokoro's voices, or pick one with `voice_fr` / `voice_en`. A long text can take a minute or two: the server starts its answer after 20 s and sends a space every 10 s, so the Shortcut keeps waiting.

## Scribe: huddle transcripts

`scribe-plugin/` is a second plugin: an agent that writes down what its owner says in a huddle and posts each
finished sentence in the huddle's channel, in French or English. Speech to text runs on the computer, with our own
WebAssembly build of [TinyASR](https://github.com/dkaraush/tinyasr) (Apache-2.0, commit `c2e03f2`) in a Web Worker.
Its models (about 81 MB for both languages) are downloaded once from the voice server in 8 MiB parts, each
checked by sha256, and kept in IndexedDB.

- Install: Add from Git with this repository and `scribe-plugin` as the folder.
- Create the agent: Agents → New agent → Custom → harness Scribe. Then start a huddle in its direct messages, or
  add it to one with Huddle options → Add someone.
- Buzz gives an agent only its owner's microphone, so each person who wants their words written down runs their
  own Scribe. With Times on (Settings → Scribe), each line starts with the time the sentence began, so lines from
  several people can be put back in order.
- Scribe is also a speech provider (Settings → Speech to text → "Scribe (on this computer)"): it answers Buzz's
  WebRTC offer itself, with a loopback peer whose microphone track feeds TinyASR, and speaks the few OpenAI Realtime
  transcription events Buzz reads on the `oai-events` channel. In Buzz 1.0.23 only "Try it" and Voice Jump use it.
- Source: `scribe/src`. `scribe/asr` is the small C-ABI wrapper over TinyASR; `sh scribe/asr/build.sh` rebuilds
  `scribe/vendor/*.wasm` offline in a hardened container. `npm run build` inlines the worker and both wasm builds
  (relaxed SIMD when the WebView has it) into `scribe-plugin/plugin.js`.

## Develop

- `src/`: the plugin (text, audio, engines, speaker, Settings UI). `npm run build` bundles it, with the English worker inlined, into `plugin/plugin.js`, the one file Buzz loads.
- `vendor/tiny-voca-js/`: tiny-voca's plain-JS engine, unchanged (Apache-2.0, see `SOURCE.md`).
- `server/`: the voice server, packaged for Cloudron (build from the repository root: `docker build -f server/Dockerfile .`). Fastest French: tiny-voca French with eSpeak NG (Python). Fastest English: the plugin's own engine, run by node (`server/english.mjs`). Best quality: Kokoro-82M v1.0 through kokoro-onnx, about two times faster than real time on two threads. `POST /v1/speak {text, voice, speed}` answers `{format: "wav", audio: base64, lang, voice}`. The text is cleaned like the plugin does (`server/text_rules.py` mirrors `src/text.js`). A voice picks the language (Kokoro: `ff_siwis`; `af_heart`, `af_bella`, `bf_emma`, `am_michael`, `am_fenrir`); with no voice or `"auto"`, the server guesses it, `voice_fr` / `voice_en` pick each language's voice, and `"quality": "best"` makes Kokoro's voices the defaults. `GET /v1/voices`; `GET /v1/models/tiny-voca-js.gguf`. Limits: 20,000 characters (`VOICE_MAX_CHARS`); 60 requests a minute per address (the one Cloudron's proxy writes) and 600 in all; 6 English model downloads an hour per address; a queue of 6.
- Tests: `npm test` (put `tiny-voca-js.gguf` in `.models/` to include the real English model). Server text rules: `python3 -I server/test_text_rules.py`.

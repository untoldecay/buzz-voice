// Voice for Buzz: https://github.com/untoldecay/buzz-voice. Built from src/ by build.mjs; edit there.
// The English worker bundles tiny-voca's JS engine: Vendored from https://github.com/n4ze3m/tiny-voca (js/), commit 789f433e70ec782006f86a43f4b91a4a986dde3b, Apache-2.0 (LICENSE).

// src/audio.js
function decodeWav(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (tag(0) !== "RIFF" || tag(8) !== "WAVE") throw new Error("not a WAV file");
  let rate = 24e3;
  let bits = 16;
  for (let at = 12; at + 8 <= bytes.length; ) {
    const id = tag(at);
    const size = view.getUint32(at + 4, true);
    if (id === "fmt ") {
      rate = view.getUint32(at + 12, true);
      bits = view.getUint16(at + 22, true);
    } else if (id === "data") {
      if (bits !== 16) throw new Error("expected 16-bit audio");
      const count = Math.min(size, bytes.length - at - 8) >> 1;
      const audio = new Float32Array(count);
      for (let i = 0; i < count; i++) audio[i] = view.getInt16(at + 8 + 2 * i, true) / 32768;
      return { audio, rate };
    }
    at += 8 + size + (size & 1);
  }
  throw new Error("WAV file has no audio");
}
function base64Bytes(text) {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
function createPlayer(makeContext = () => new AudioContext()) {
  let context;
  let sources = /* @__PURE__ */ new Set();
  let nextAt = 0;
  let waiters = [];
  const settle = () => {
    if (sources.size) return;
    const list = waiters;
    waiters = [];
    list.forEach((resolve) => resolve());
  };
  return {
    /** Queue one chunk; `onStart` runs when its sound begins. */
    enqueue(audio, rate, onStart) {
      if (!audio.length) return;
      context ??= makeContext();
      if (context.state === "suspended") context.resume?.();
      const buffer = context.createBuffer(1, audio.length, rate);
      buffer.getChannelData(0).set(audio);
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(context.destination);
      const at = Math.max(nextAt, context.currentTime + 0.03);
      nextAt = at + buffer.duration;
      sources.add(source);
      source.onended = () => {
        sources.delete(source);
        settle();
      };
      source.start(at);
      if (onStart) setTimeout(onStart, Math.max(0, (at - context.currentTime) * 1e3));
    },
    drained() {
      return sources.size ? new Promise((resolve) => waiters.push(resolve)) : Promise.resolve();
    },
    stop() {
      const playing = sources;
      sources = /* @__PURE__ */ new Set();
      nextAt = 0;
      playing.forEach((source) => {
        source.onended = null;
        try {
          source.stop();
        } catch {
        }
      });
      settle();
    }
  };
}

// src/text.js
var CHUNK = 220;
function cleanText(markdown) {
  return String(markdown ?? "").replace(/```[\s\S]*?(```|$)/g, " (code) ").replace(/<[^>]+>/g, " ").replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/nostr:(npub|nprofile|note|nevent|naddr)1[0-9a-z]+/gi, "").replace(/https?:\/\/\S+/g, "link").replace(/`([^`]*)`/g, "$1").replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, "").replace(/^\s*\|?\s*:?-{3,}.*$/gm, "").replace(/[*_~|#]+/g, " ").replace(/[ \t]+/g, " ").replace(/\s*\n\s*/g, "\n").trim();
}
var FR = new Set(
  "le la les des une est et pas pour que qui avec dans sur ce je tu il elle nous vous du au aux ne mais ou donc \xE7a c'est j'ai sont \xEAtre fait plus tr\xE8s".split(" ")
);
var EN = new Set(
  "the and is are to of in that it you for with this not be on was have i we they but or so what can will an at from".split(" ")
);
function detectLang(text, fallback = "en") {
  const words = text.toLowerCase().match(/[a-zàâçéèêëîïôûùüÿœ']+/g) ?? [];
  let fr = (text.match(/[àâçéèêëîïôûùüœ]/gi) ?? []).length * 0.5;
  let en = 0;
  for (const w of words) {
    if (FR.has(w)) fr += 1;
    if (EN.has(w)) en += 1;
  }
  if (fr === 0 && en === 0) return fallback;
  return fr > en ? "fr" : "en";
}
function chunks(text, size = CHUNK) {
  const out = [];
  for (const sentence of text.match(/[^.!?…\n]+[.!?…]*\s*|\n+/g) ?? []) {
    let s = sentence.trim();
    if (!s) continue;
    while (s.length > size) {
      const cut = s.lastIndexOf(" ", size) > 0 ? s.lastIndexOf(" ", size) : size;
      out.push(s.slice(0, cut));
      s = s.slice(cut).trim();
    }
    const last = out[out.length - 1];
    if (last && last.length + s.length + 1 <= size) out[out.length - 1] = last + " " + s;
    else out.push(s);
  }
  return out;
}
var quality = (v) => /premium/i.test(v.name + v.voiceURI) ? 3 : /enhanced|siri/i.test(v.name + v.voiceURI) ? 2 : v.localService ? 1 : 0;
function pickVoice(voices, lang, chosenURI) {
  const forLang = voices.filter((v) => v.lang?.toLowerCase().startsWith(lang));
  const chosen = forLang.find((v) => v.voiceURI === chosenURI);
  if (chosen) return chosen;
  return forLang.slice().sort((a, b) => quality(b) - quality(a) || Number(b.default) - Number(a.default))[0];
}

// src/engines.js
var SERVER = "https://voice.decaylab.com";
var ENGLISH_MODEL = {
  url: SERVER + "/v1/models/tiny-voca-js.gguf",
  sha256: "8436ad1c9b57c3533c925588a1b3563f906079a89c081ac0bec9f31ad6e28653",
  bytes: 7988384
};
var FRENCH_VOICES = [
  { id: "F1", label: "Femme \xB7 F1" },
  { id: "GF2", label: "Femme \xB7 GF2" },
  { id: "SW", label: "Femme \xB7 SW (studio)" },
  { id: "M1", label: "Homme \xB7 M1" },
  { id: "NM", label: "Homme \xB7 NM" }
];
var ENGLISH_VOICES = [
  { id: "F2", label: "Female \xB7 F2" },
  { id: "M2", label: "Male \xB7 M2" }
];
var BEST_VOICES = {
  fr: [{ id: "ff_siwis", label: "Femme \xB7 Siwis" }],
  en: [
    { id: "af_heart", label: "Female \xB7 Heart (US)" },
    { id: "af_bella", label: "Female \xB7 Bella (US)" },
    { id: "bf_emma", label: "Female \xB7 Emma (UK)" },
    { id: "am_michael", label: "Male \xB7 Michael (US)" },
    { id: "am_fenrir", label: "Male \xB7 Fenrir (US)" }
  ]
};
var FIRST = 90;
function serverError(response) {
  try {
    return JSON.parse(response.body).error || `voice server answered ${response.status}`;
  } catch {
    return `voice server answered ${response.status}`;
  }
}
function serverEngine(request, origin = SERVER) {
  return {
    async read(text, { voice, speed }, { play, signal }) {
      const pieces = chunks(text);
      if (pieces[0]?.length > FIRST) pieces.splice(0, 1, ...chunks(pieces[0], FIRST));
      for (const piece of pieces) {
        if (signal.aborted) return;
        const response = await request({
          url: origin + "/v1/speak",
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: piece, voice, speed }),
          timeoutMs: 3e4
        });
        if (signal.aborted) return;
        if (response.status === 422) continue;
        if (response.status !== 200) throw new Error(serverError(response));
        const { audio, rate } = decodeWav(base64Bytes(JSON.parse(response.body).audio));
        play(audio, rate);
      }
    },
    async check() {
      const response = await request({ url: origin + "/v1/voices", timeoutMs: 8e3 });
      if (response.status !== 200) throw new Error(serverError(response));
      return JSON.parse(response.body);
    }
  };
}
function localEngine({ workerSource, loadModel, makeWorker }) {
  let worker;
  let starting;
  let next = 0;
  const pending = /* @__PURE__ */ new Map();
  const create = makeWorker ?? (() => new Worker(URL.createObjectURL(new Blob([workerSource], { type: "text/javascript" }))));
  function start() {
    starting ??= (async () => {
      const buffer = await loadModel();
      worker = create();
      return new Promise((resolve, reject) => {
        worker.onmessage = ({ data }) => {
          if (data.type === "ready") return resolve(data);
          if (data.type === "error" && data.id === void 0) return reject(new Error(data.message));
          pending.get(data.id)?.(data);
        };
        worker.onerror = (event) => reject(new Error(event.message || "the English voice failed to start"));
        worker.postMessage({ type: "load", buffer }, [buffer]);
      });
    })().catch((error) => {
      starting = void 0;
      worker?.terminate?.();
      worker = void 0;
      throw error;
    });
    return starting;
  }
  return {
    start,
    loaded: () => !!worker,
    async read(text, { voice, speed }, { play, signal }) {
      const { rate } = await start();
      if (signal.aborted) return;
      const id = ++next;
      await new Promise((resolve, reject) => {
        const done = () => {
          pending.delete(id);
          resolve();
        };
        pending.set(id, (data) => {
          if (data.type === "error") {
            pending.delete(id);
            return reject(new Error(data.message));
          }
          if (data.type === "chunk") {
            play(data.audio, rate);
            if (data.last) done();
          }
        });
        signal.addEventListener("abort", () => {
          worker?.postMessage({ type: "stop" });
          done();
        });
        worker.postMessage({ type: "speak", id, text, voice, speed });
      });
    },
    stop() {
      worker?.terminate?.();
      worker = void 0;
      starting = void 0;
    }
  };
}
function voicesReady(synth) {
  const now = synth.getVoices();
  if (now.length) return Promise.resolve(now);
  return new Promise((resolve) => {
    const done = () => {
      synth.removeEventListener?.("voiceschanged", done);
      resolve(synth.getVoices());
    };
    synth.addEventListener?.("voiceschanged", done);
    setTimeout(done, 1500);
  });
}
function macEngine(synth) {
  return {
    available: !!synth,
    async read(text, { lang, voiceURI, speed }, { signal, onStart }) {
      if (!synth) throw new Error("no Mac voices in this Buzz");
      const voices = await voicesReady(synth);
      if (signal.aborted) return;
      const voice = pickVoice(voices, lang, voiceURI);
      const parts = chunks(text);
      if (!parts.length) return;
      await new Promise((resolve) => {
        let started = false;
        signal.addEventListener("abort", () => {
          synth.cancel();
          resolve();
        });
        parts.forEach((part, i) => {
          const u = new SpeechSynthesisUtterance(part);
          if (voice) u.voice = voice;
          u.lang = voice?.lang ?? lang;
          u.rate = speed;
          u.onstart = () => {
            if (!started) {
              started = true;
              onStart?.();
            }
          };
          if (i === parts.length - 1) {
            u.onend = resolve;
            u.onerror = resolve;
          }
          synth.speak(u);
        });
      });
    }
  };
}
var DB = "untoldecay.voice";
function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore("models");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function idb(mode, run) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("models", mode);
      const req = run(tx.objectStore("models"));
      tx.oncomplete = () => resolve(req?.result);
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}
async function sha256Hex(buffer) {
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function englishModelLoader(requestBytes, model = ENGLISH_MODEL) {
  const key = "tiny-voca-js@" + model.sha256.slice(0, 16);
  return {
    async cached() {
      try {
        return !!await idb("readonly", (store) => store.getKey(key));
      } catch {
        return false;
      }
    },
    async load() {
      try {
        const saved = await idb("readonly", (store) => store.get(key));
        if (saved) return saved.slice(0);
      } catch {
      }
      if (!requestBytes) throw new Error("this Buzz cannot download the English voice");
      const response = await requestBytes({ url: model.url, maxBytes: 16777216, timeoutMs: 3e4 });
      if (response.status !== 200) throw new Error(`English voice download failed (${response.status})`);
      const bytes = response.body;
      const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      if (await sha256Hex(buffer) !== model.sha256) throw new Error("the English voice download is corrupt");
      try {
        await idb("readwrite", (store) => store.put(buffer.slice(0), key));
      } catch {
      }
      return buffer;
    }
  };
}

// src/speaker.js
var STORE_KEY = "untoldecay.voice:settings";
var CACHE_SIZE = 30;
var DEFAULTS = {
  quality: "fast",
  // "fast": Tiny Voca; "best": Kokoro on the voice server
  rate: 1,
  fallback: true,
  fr: { engine: "tiny", voice: "F1", best: "ff_siwis", macVoice: "" },
  en: { engine: "tiny", voice: "F2", best: "af_heart", macVoice: "" }
};
function normalizeSettings(saved) {
  const s = saved && typeof saved === "object" ? saved : {};
  const lang = (code) => ({
    ...DEFAULTS[code],
    ...s.voices?.[code] ? { macVoice: s.voices[code] } : {},
    ...s[code] && typeof s[code] === "object" ? s[code] : {}
  });
  return {
    quality: s.quality === "best" ? "best" : DEFAULTS.quality,
    rate: typeof s.rate === "number" ? s.rate : DEFAULTS.rate,
    fallback: typeof s.fallback === "boolean" ? s.fallback : DEFAULTS.fallback,
    fr: lang("fr"),
    en: lang("en")
  };
}
function loadSettings(storage = globalThis.localStorage) {
  try {
    return normalizeSettings(JSON.parse(storage.getItem(STORE_KEY) ?? "{}"));
  } catch {
    return normalizeSettings({});
  }
}
function saveSettings(settings, storage = globalThis.localStorage) {
  try {
    storage.setItem(STORE_KEY, JSON.stringify(settings));
  } catch {
  }
}
function createSpeaker({ engines, player, settings, fallbackLang = "en" }) {
  let current;
  let token = 0;
  let lastError = "";
  const listeners = /* @__PURE__ */ new Set();
  const cache = /* @__PURE__ */ new Map();
  const emit = () => listeners.forEach((l) => l());
  function remember(key, clip) {
    cache.delete(key);
    cache.set(key, clip);
    while (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value);
  }
  function stop() {
    const was = current;
    token += 1;
    was?.controller.abort();
    player.stop();
    was?.finish();
  }
  async function speak(messageId, markdown, onEnd, { lang: forced } = {}) {
    stop();
    const mine = token;
    const controller = new AbortController();
    const { signal } = controller;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      if (current?.token === mine) {
        current = void 0;
        emit();
      }
      onEnd?.();
    };
    current = { messageId, phase: "preparing", token: mine, finish, controller };
    emit();
    const playing = () => {
      if (current?.token === mine && current.phase !== "playing") {
        current = { ...current, phase: "playing" };
        emit();
      }
    };
    const text = cleanText(markdown);
    if (!text) return finish();
    const lang = forced ?? detectLang(text, fallbackLang);
    const s = settings();
    const choice = s[lang] ?? s.en;
    const best = s.quality === "best";
    const engine = best ? engines.best : engines[lang];
    const voice = best ? choice.best : choice.voice;
    const mac = () => engines.mac.read(text, { lang, voiceURI: choice.macVoice, speed: s.rate }, { signal, onStart: playing });
    try {
      if (choice.engine !== "tiny" || !engine) {
        await mac();
      } else {
        const key = [lang, voice, s.rate, text].join("\0");
        const saved = cache.get(key);
        if (saved) {
          saved.forEach(([audio, rate]) => player.enqueue(audio, rate, playing));
        } else {
          const clip = [];
          try {
            await engine.read(text, { voice, speed: s.rate }, {
              signal,
              play: (audio, rate) => {
                clip.push([audio, rate]);
                player.enqueue(audio, rate, playing);
              }
            });
            lastError = "";
          } catch (error) {
            if (signal.aborted) return;
            lastError = String(error?.message ?? error);
            emit();
            if (!s.fallback || clip.length) throw error;
            await mac();
            return;
          }
          if (signal.aborted) return;
          remember(key, clip);
        }
        await player.drained();
      }
    } catch (error) {
      if (!signal.aborted) lastError = String(error?.message ?? error);
    } finally {
      if (token === mine) finish();
    }
  }
  return {
    speak,
    stop,
    /** The message being read and whether its sound has started: { messageId, phase } or undefined. */
    state: () => current,
    lastError: () => lastError,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }
  };
}

// src/ui.js
var SPEEDS = [0.8, 0.9, 1, 1.1, 1.25, 1.5];
var speedLabel = (rate) => rate === 1 ? "Normal" : `${rate}\xD7`;
var mb = (bytes) => `${Math.round(bytes / 1e6)} MB`;
function icons(h) {
  const svg = (d) => function Icon() {
    return h(
      "svg",
      { width: 16, height: 16, viewBox: "0 0 256 256", fill: "currentColor", "aria-hidden": true },
      h("path", { d })
    );
  };
  return {
    Speaker: svg(
      "M155.5 24.8a8 8 0 0 0-8.4.9L77.3 80H32a16 16 0 0 0-16 16v64a16 16 0 0 0 16 16h45.3l69.8 54.3A8 8 0 0 0 160 224V32a8 8 0 0 0-4.5-7.2ZM144 207.6l-61.1-47.5A8 8 0 0 0 78 158H32V98h46a8 8 0 0 0 4.9-1.7L144 48.4ZM200 104v48a8 8 0 0 1-16 0v-48a8 8 0 0 1 16 0Zm32-16v80a8 8 0 0 1-16 0V88a8 8 0 0 1 16 0Z"
    ),
    Stop: svg("M200 40H56a16 16 0 0 0-16 16v144a16 16 0 0 0 16 16h144a16 16 0 0 0 16-16V56a16 16 0 0 0-16-16Z")
  };
}
function stopMarker(React, speaker, Stop) {
  const h = React.createElement;
  return function VoiceMarker({ message }) {
    const state = React.useSyncExternalStore(speaker.subscribe, speaker.state);
    if (state?.messageId !== message.id) return null;
    const preparing = state.phase === "preparing";
    return h(
      "button",
      {
        type: "button",
        "data-buzz-ui": "",
        className: "text-metadata",
        title: "Stop reading",
        "aria-label": preparing ? "Preparing voice, stop" : "Stop reading",
        onClick: () => speaker.stop(),
        style: {
          display: "inline-flex",
          alignItems: "center",
          gap: "var(--space-1, 4px)",
          border: 0,
          background: "none",
          padding: "0 var(--space-1, 4px)",
          color: "var(--text-subtle, inherit)",
          cursor: "pointer",
          font: "inherit",
          opacity: preparing ? 0.7 : 1
        }
      },
      h(Stop),
      preparing ? "Preparing\u2026" : "Stop"
    );
  };
}
function settingsCard(React, { ui, speaker, getSettings, setSettings, engines, model, synth }) {
  const h = React.createElement;
  const css = {
    select: {
      font: "inherit",
      color: "inherit",
      background: "var(--surface-inset, transparent)",
      border: "1px solid var(--border-standard, currentColor)",
      borderRadius: "var(--radius-control, 6px)",
      padding: "var(--space-1, 4px) var(--space-2, 8px)",
      maxWidth: 240
    }
  };
  const header = (title, subtitle) => h(
    "div",
    { "data-buzz-ui": "", className: "buzz-content-header" },
    h(
      "div",
      { className: "buzz-content-header-copy" },
      h("h2", { className: "buzz-content-header-title" }, title),
      subtitle ? h("p", { className: "buzz-content-header-subtitle" }, subtitle) : null
    )
  );
  const group = (title, ...rows) => h(
    "div",
    { className: "grid", style: { gap: "var(--space-2, 8px)" } },
    h("h3", { "data-buzz-ui": "", className: "text-label text-subtle m-0" }, title),
    h("div", { "data-buzz-ui": "", className: "buzz-settings-group", "data-layout": "rows" }, ...rows.filter(Boolean))
  );
  const row = (label, description, trailing, key) => h(
    "div",
    { "data-buzz-ui": "", className: "buzz-preference-row", key },
    h(
      "div",
      { className: "buzz-preference-row-content" },
      h("div", { className: "buzz-preference-row-label" }, label),
      description ? h("span", { className: "buzz-preference-row-description" }, description) : null
    ),
    h("div", { className: "buzz-preference-row-trailing" }, trailing)
  );
  const button = (label, onClick, extra = {}) => ui?.Button ? h(ui.Button, { size: "sm", variant: "subtle", onClick, ...extra }, label) : h("button", { type: "button", "data-buzz-ui": "", onClick, disabled: extra.disabled }, label);
  const choice = (label, value, options, onChange) => {
    const current = options.find((o) => o.id === value) ?? options[0];
    if (ui?.Menu)
      return h(ui.Menu, {
        label: current?.label ?? "Choose",
        "aria-label": label,
        align: "end",
        items: options.map((o) => ({ label: (o.id === current?.id ? "\u2713 " : "") + o.label, onSelect: () => onChange(o.id) }))
      });
    return h(
      "select",
      { "aria-label": label, value: current?.id ?? "", onChange: (e) => onChange(e.target.value), style: css.select },
      ...options.map((o) => h("option", { key: o.id, value: o.id }, o.label))
    );
  };
  const segmented = (label, value, options, onChange) => h(
    "div",
    { "data-buzz-ui": "", className: "buzz-tabs", "data-variant": "segmented", "data-size": "sm" },
    h(
      "div",
      { className: "buzz-tabs-list", role: "radiogroup", "aria-label": label },
      ...options.map((o) => {
        const on = o.id === value;
        return h(
          "button",
          {
            key: o.id,
            type: "button",
            role: "radio",
            "aria-checked": on,
            className: "buzz-tabs-tab",
            "data-selected": on ? "" : void 0,
            onClick: () => onChange(o.id),
            style: on ? { background: "var(--surface-control-selected)", boxShadow: "var(--shadow-xs)", whiteSpace: "nowrap" } : { whiteSpace: "nowrap" }
          },
          o.label
        );
      })
    )
  );
  const toggle = (label, checked, onChange) => ui?.Switch ? h(ui.Switch, { "aria-label": label, checked, onCheckedChange: onChange }) : h("input", { type: "checkbox", "aria-label": label, checked, onChange: (e) => onChange(e.target.checked) });
  return function VoiceSettings() {
    const [s, setS] = React.useState(getSettings);
    const [macVoices, setMacVoices] = React.useState(() => synth?.getVoices() ?? []);
    const [server, setServer] = React.useState({ state: "checking" });
    const [english, setEnglish] = React.useState({ state: engines.en.loaded() ? "ready" : "checking" });
    const error = React.useSyncExternalStore(speaker.subscribe, speaker.lastError);
    React.useEffect(() => {
      let live = true;
      engines.fr.check().then((info) => live && setServer({ state: "ok", voices: info.voices })).catch((e) => live && setServer({ state: "error", message: String(e?.message ?? e) }));
      if (!engines.en.loaded())
        model.cached().then((yes) => live && setEnglish({ state: yes ? "cached" : "missing" }));
      if (synth) {
        voicesReady(synth).then((v) => live && setMacVoices(v));
        const update = () => setMacVoices(synth.getVoices());
        synth.addEventListener?.("voiceschanged", update);
        return () => {
          live = false;
          synth.removeEventListener?.("voiceschanged", update);
        };
      }
      return () => {
        live = false;
      };
    }, []);
    const change = (next) => {
      setSettings(next);
      setS(next);
    };
    const setLang = (lang, patch) => change({ ...s, [lang]: { ...s[lang], ...patch } });
    const macOptions = (lang) => {
      const list = macVoices.filter((v) => v.lang?.toLowerCase().startsWith(lang)).map((v) => ({ id: v.voiceURI, label: v.name }));
      return [{ id: "", label: "Best available" }, ...list];
    };
    const downloadEnglish = () => {
      setEnglish({ state: "loading" });
      engines.en.start().then(() => setEnglish({ state: "ready" })).catch((e) => setEnglish({ state: "error", message: String(e?.message ?? e) }));
    };
    const serverStatus = server.state === "ok" ? "voice.decaylab.com is reachable. Audio is made on request and never stored." : server.state === "error" ? `voice.decaylab.com can't be reached: ${server.message}` : "Checking voice.decaylab.com\u2026";
    const englishStatus = {
      ready: "Ready on this Mac.",
      cached: "Downloaded. Starts when you play an English message.",
      missing: `Downloads once (${mb(ENGLISH_MODEL.bytes)}) the first time you play an English message.`,
      loading: "Downloading and starting\u2026",
      checking: "Checking\u2026",
      error: `Couldn't start: ${english.message}`
    }[english.state];
    const best = s.quality === "best";
    const language = (lang, title, fastLabel, fastVoices, fastStatus, sample, extraRow) => {
      const tiny = s[lang].engine === "tiny";
      const status = best ? serverStatus : fastStatus;
      const voices = best ? BEST_VOICES[lang] : fastVoices;
      const voiceKey = best ? "best" : "voice";
      return group(
        title,
        row(
          "Engine",
          tiny ? status : "The voices installed on this Mac.",
          choice(
            `${title} engine`,
            s[lang].engine,
            [
              { id: "tiny", label: best ? "Kokoro \xB7 server" : fastLabel },
              { id: "mac", label: "Mac voices" }
            ],
            (engine) => setLang(lang, { engine })
          ),
          "engine"
        ),
        tiny ? row("Voice", null, choice(`${title} voice`, s[lang][voiceKey], voices, (v) => setLang(lang, { [voiceKey]: v })), "voice") : row(
          "Voice",
          "Better voices: System Settings \u2192 Accessibility \u2192 Spoken Content \u2192 Manage Voices.",
          choice(`${title} Mac voice`, s[lang].macVoice, macOptions(lang), (macVoice) => setLang(lang, { macVoice })),
          "mac-voice"
        ),
        tiny && !best ? extraRow : null,
        row(
          "Try it",
          null,
          button("Play sample", () => speaker.speak(`voice-test-${lang}`, sample, void 0, { lang })),
          "try"
        )
      );
    };
    return h(
      "section",
      { "aria-label": "Voice settings", className: "grid", style: { gap: "var(--space-section-gap, 24px)" } },
      header("Voice", "Read messages aloud. Hover a message and press the speaker, or pick Read aloud in its menu."),
      group(
        "Quality",
        row(
          "Voices",
          best ? "Kokoro, made by the voice server for both languages. Clearer, but reading starts a few seconds later." : "Tiny Voca. Reading starts at once; English is made on this Mac.",
          segmented("Voice quality", s.quality, [
            { id: "fast", label: "Fastest" },
            { id: "best", label: "Best quality" }
          ], (quality2) => change({ ...s, quality: quality2 })),
          "quality"
        )
      ),
      language(
        "fr",
        "French",
        "Tiny Voca \xB7 server",
        FRENCH_VOICES,
        serverStatus,
        "Bonjour ! Je lis tes messages \xE0 voix haute, avec la voix que tu choisis."
      ),
      language(
        "en",
        "English",
        "Tiny Voca \xB7 on this Mac",
        ENGLISH_VOICES,
        englishStatus,
        "Hello! I read your messages aloud, in the voice you pick.",
        english.state === "missing" || english.state === "error" ? row("Voice model", null, button("Download now", downloadEnglish), "download") : null
      ),
      group(
        "Playback",
        row(
          "Speed",
          null,
          choice(
            "Speed",
            String(s.rate),
            SPEEDS.map((r) => ({ id: String(r), label: speedLabel(r) })),
            (r) => change({ ...s, rate: Number(r) })
          ),
          "speed"
        ),
        row(
          "Use Mac voices when the voice can't play",
          "For example when the voice server is out of reach.",
          toggle("Use Mac voices as a fallback", s.fallback, (fallback) => change({ ...s, fallback })),
          "fallback"
        )
      ),
      error ? h("p", { role: "status", className: "text-body-sm text-danger m-0" }, `Last problem: ${error}`) : null,
      h(
        "p",
        { className: "text-caption text-subtle m-0" },
        "Recent clips stay in memory so a replay starts at once; nothing is written to disk except the Fastest English voice model."
      )
    );
  };
}

// src/plugin.js
var inject = ["react", "conversation", "settingsCards", "host"];
var WORKER_SOURCE = true ? '(()=>{function bs(s){let e=new DataView(s),t=new Uint8Array(s),r=new TextDecoder,n=0,i=()=>(n+=4,e.getUint32(n-4,!0)),o=()=>(n+=8,Number(e.getBigUint64(n-8,!0))),a=()=>{let w=o();return n+=w,r.decode(t.subarray(n-w,n))},l={0:[1,"getUint8"],1:[1,"getInt8"],2:[2,"getUint16"],3:[2,"getInt16"],4:[4,"getUint32"],5:[4,"getInt32"],6:[4,"getFloat32"],7:[1,"getUint8"],10:[8,"getBigUint64"],11:[8,"getBigInt64"],12:[8,"getFloat64"]},u=w=>{if(w===8)return a();if(w===9){let L=i(),W=o();return L<2?(n+=W,t.subarray(n-W,n)):Array.from({length:W},()=>u(L))}let[_,E]=l[w];return n+=_,Number(e[E](n-_,!0))};if(i()!==1179993927)throw new Error("not a GGUF file");i();let p=o(),c=o(),f={},d=[],g=n,m={};for(let w=0;w<c;w++){let _=n,E=a();f[E]=u(i()),m[E]=t.subarray(_,n)}for(let w=0;w<p;w++){let _=a(),E=Array.from({length:i()},o).reverse();d.push({name:_,shape:E,type:i(),offset:o()})}let y=f["general.alignment"]||32,b=Math.ceil(n/y)*y,N={};for(let{name:w,shape:_,type:E,offset:L}of d)N[w]={shape:_,type:E,data:kn(s,b+L,E,_.reduce((W,$e)=>W*$e,1))};let $={},O=f["audiocpp.embedded_files.names"]||[],A=f["audiocpp.embedded_files.offsets"];return O.forEach((w,_)=>{$[w]=f["audiocpp.embedded_files.data"].subarray(A[_],A[_+1])}),{meta:f,tensors:N,files:$,keys:m}}function kn(s,e,t,r){if(t===0)return new Float32Array(s,e,r);let n=new DataView(s,e),i=new Float32Array(r);if(t===1)for(let o=0;o<r;o++)i[o]=$t(n.getUint16(2*o,!0));else if(t===8)for(let o=0;o<r;o++){let a=(o>>5)*34;i[o]=$t(n.getUint16(a,!0))*n.getInt8(a+2+(o&31))}else if(t===2)for(let o=0;o<r;o++){let a=(o>>5)*18,l=n.getUint8(a+2+(o&15));i[o]=$t(n.getUint16(a,!0))*((o&16?l>>4:l&15)-8)}else throw new Error(`tensor type ${t} is not supported`);return i}function $t(s){let e=s>>10&31,t=s&1023,r=s>>15?-1:1;return e===0?r*t*2**-24:e===31?t?NaN:r*(1/0):r*(1+t/1024)*2**(e-15)}var gs={},ue=()=>performance.now(),we=(s,e)=>{gs[s]=(gs[s]||0)+ue()-e},ke=[],Le=new Map;function me(s){let e=Le.get(s)?.pop()||new Float32Array(s);return ke.push(e),e}function ys(s){for(let e of ke.splice(s))Le.has(e.length)||Le.set(e.length,[]),Le.get(e.length).push(e)}function Ot(s,e,t,r,n,i){let o=me(e*n),a=new Float64Array(4*i);for(let l=0;l<e;l+=4){let u=Math.min(l+1,e-1),p=Math.min(l+2,e-1),c=Math.min(l+3,e-1);for(let f=0;f<i;f++)a[4*f]=s[l*i+f],a[4*f+1]=s[u*i+f],a[4*f+2]=s[p*i+f],a[4*f+3]=s[c*i+f];for(let f=0;f<n;f+=2){let d=Math.min(f+1,n-1),g=r[f],m=g,y=g,b=g,N=r[d],$=N,O=N,A=N;for(let w=0,_=f*i,E=d*i;w<4*i;w+=4,_++,E++){let L=t[_],W=t[E],$e=a[w],q=a[w+1],pe=a[w+2],de=a[w+3];g+=L*$e,m+=L*q,y+=L*pe,b+=L*de,N+=W*$e,$+=W*q,O+=W*pe,A+=W*de}o[l*n+f]=g,o[u*n+f]=m,o[p*n+f]=y,o[c*n+f]=b,o[l*n+d]=N,o[u*n+d]=$,o[p*n+d]=O,o[c*n+d]=A}}return o}function ne(s,e,{weight:t,bias:r,shape:[n,i]}){let o=ue(),a=Ot(s,e,t,r,n,i);return we("linear",o),a}function De(s,e,{weight:t,bias:r}){let n=ue(),i=t.length,o=me(s.length);for(let a=0;a<e;a++){let l=a*i,u=0,p=0;for(let f=0;f<i;f++)u+=s[l+f];u/=i;for(let f=0;f<i;f++)p+=(s[l+f]-u)**2;let c=1/Math.sqrt(p/i+1e-5);for(let f=0;f<i;f++)o[l+f]=(s[l+f]-u)*c*t[f]+r[f]}return we("norm",n),o}function Pn(s){if(Math.abs(s)>6)return Math.sign(s);let e=s,t=s;for(let r=1;Math.abs(e)>1e-17*Math.abs(t);r++)t+=e*=2*s*s/(2*r+1);return 2/Math.sqrt(Math.PI)*Math.exp(-s*s)*t}var Mt=Float64Array.from({length:16*4096+1},(s,e)=>.5*(e/4096-8)*(1+Pn((e/4096-8)/Math.SQRT2)));function Ct(s){let e=ue();for(let t=0;t<s.length;t++){if(s[t]>=8)continue;let r=(Math.max(s[t],-8)+8)*4096,n=Math.floor(r);s[t]=Mt[n]+(r-n)*(Mt[n+1]-Mt[n])}return we("gelu",e),s}function ms(s,e,{weight:t,bias:r,shape:[n,i,o]}){let a=ue(),l=me(e*n),u=o>>1;for(let p=0;p<e;p++){let c=Math.max(0,u-p),f=Math.min(o,e+u-p);for(let d=0;d<n;d++){let g=r[d];for(let m=c;m<f;m++){let y=(p+m-u)*i;for(let b=0;b<i;b++)g+=t[(d*i+b)*o+m]*s[y+b]}l[p*n+d]=g}}return we("convolution",a),l}function Rn(s,e,{weight:t,bias:r,shape:[n,,i]}){let o=ue(),a=me(e*n),l=i>>1;for(let u=0;u<e;u++){let p=Math.max(0,l-u),c=Math.min(i,e+l-u);for(let f=0;f<n;f++){let d=r[f];for(let g=p;g<c;g++)d+=t[f*i+g]*s[(u+g-l)*n+f];a[u*n+f]=d}}return we("convolution",o),a}function Wn(s,e,t,r,n){let i=t.out.shape[0],o=i/r,a=new Float32Array(Math.max(e,o)),l=ne(s,e,t.qkv),u=ue(),p=me(e*i),c=1/Math.sqrt(o),f=me(e*o),d=me(e*o),g=me(o*e);for(let m=0;m<r;m++){let y=ke.length;for(let $=0;$<e;$++){let O=$*3*i+m*o,A=O+i,w=A+i,_=$*o;for(let E=0;E<o;E+=2){let L=n[_+E],W=n[_+E+1];f[_+E]=l[O+E]*L-l[O+E+1]*W,f[_+E+1]=l[O+E]*W+l[O+E+1]*L,d[_+E]=l[A+E]*L-l[A+E+1]*W,d[_+E+1]=l[A+E]*W+l[A+E+1]*L}for(let E=0;E<o;E++)g[E*e+$]=l[w+E]}let b=Ot(f,e,d,a,e,o);for(let $=0;$<e;$++){let O=$*e,A=-1/0,w=0;for(let _=0;_<e;_++)A=Math.max(A,b[O+_]);for(let _=0;_<e;_++)w+=b[O+_]=Math.exp((b[O+_]-A)*c);for(let _=0;_<e;_++)b[O+_]/=w}let N=Ot(b,e,g,a,o,e);for(let $=0;$<e;$++)p.set(N.subarray($*o,($+1)*o),$*i+m*o);ys(y)}return we("attention",u),ne(p,e,t.out)}function st(s,e){for(let t=0;t<s.length;t++)s[t]+=e[t];return s}function vt(s,e,t,r){let n=t.norm.weight.length/r,i=new Float64Array(e*n);for(let o=0;o<e;o++)for(let a=0;a<n;a+=2)i[o*n+a]=Math.cos(o/1e4**(a/n)),i[o*n+a+1]=Math.sin(o/1e4**(a/n));for(let o of t.blocks){let a=ke.length;st(s,Wn(De(s,e,o.norm1),e,o,r,i));let l=Rn(De(s,e,o.norm2),e,o.depthwise);st(s,ne(Ct(ne(l,e,o.expand)),e,o.project)),ys(a)}return De(s,e,t.norm)}var zn={};function Fn(s){return zn[s]||={cos:Float64Array.from({length:s/2},(e,t)=>Math.cos(-2*Math.PI*t/s)),sin:Float64Array.from({length:s/2},(e,t)=>Math.sin(-2*Math.PI*t/s))}}function Nt(s,e){let t=s.length,r=Fn(t);for(let n=1,i=0;n<t;n++){let o=t>>1;for(;i&o;o>>=1)i^=o;i^=o,n<i&&([s[n],s[i]]=[s[i],s[n]],[e[n],e[i]]=[e[i],e[n]])}for(let n=2;n<=t;n*=2)for(let i=0;i<n/2;i++){let o=r.cos[i*t/n],a=r.sin[i*t/n];for(let l=i;l<t;l+=n){let u=l+n/2,p=s[u]*o-e[u]*a,c=s[u]*a+e[u]*o;s[u]=s[l]-p,e[u]=e[l]-c,s[l]+=p,e[l]+=c}}}function ws(s,e,t,r,n){let i=ue(),o=e/2,a=Float64Array.from({length:e},(m,y)=>.5-.5*Math.cos(2*Math.PI*y/e)),l=new Float64Array(e),u=new Float64Array(e),p=new Float64Array(e),c=new Float64Array(e),f=new Float64Array(r*t+e),d=new Float64Array(f.length);for(let m=0;m<r;m++){let y=m*t-o;for(let b=0;b<e;b++){let N=y+b;l[b]=N>=0&&N<s.length?s[N]*a[b]:0,u[b]=0}Nt(l,u),p.fill(0),c.fill(0),n(m,p),Nt(p,c);for(let b=0;b<=o;b++){let N=Math.exp(Math.min(Math.max(p[b],-14),6)),$=N*Math.cos(c[b]),O=N*Math.sin(c[b]),A=l[b],w=u[b];l[b]=A*$-w*O,u[b]=-(A*O+w*$),b>0&&b<o&&(l[e-b]=l[b],u[e-b]=-u[b])}Nt(l,u);for(let b=0;b<e;b++)f[m*t+b]+=l[b]/e*a[b],d[m*t+b]+=a[b]*a[b]}let g=new Float32Array(s.length);for(let m=0;m<g.length;m++)g[m]=f[m+o]/d[m+o];return we("filters",i),g}function Dn(s,e,t,r){let n=ue(),i=s.length,o=new Float32Array(i*e),a=Float64Array.from({length:i+1},(u,p)=>Math.log(Math.max(s[Math.min(p,i-1)],1))),l=0;for(let u=0;u<o.length;u++){let p=Math.floor(u/e),c=u/e-p,f=Math.exp(a[p]*(1-c)+a[p+1]*c);l+=f/t;let d=2*Math.PI*l%(2*Math.PI),g=Math.max(r*t/f,1),m=Math.floor(g),y=2*Math.sin(d/2),b=Math.abs(y)<1e-7?m:Math.sin((m+.5)*d)/y-.5;o[u]=(b+(g-m)*Math.cos((m+1)*d))*Math.sqrt(2/g)}return we("pulses",n),o}function Un(s,e=0){let t=e+2654435769>>>0,r=()=>{t=t+1831565813>>>0;let i=Math.imul(t^t>>>15,t|1);return i^=i+Math.imul(i^i>>>7,i|61),((i^i>>>14)>>>0)/4294967296},n=new Float32Array(s);for(let i=0;i<s;i+=2){let o=Math.sqrt(-2*Math.log(1-r())),a=2*Math.PI*r();n[i]=o*Math.cos(a),i+1<s&&(n[i+1]=o*Math.sin(a))}return n}function Zn(s){let e=Math.floor(s),t=s-e;return t>.5||t===.5&&e%2?e+1:e}var tt=(s,e,t)=>Math.min(Math.max(s,e),t),It=s=>s===0?2:1/(1+s/4),Bn=["\\u0259","\\u0250","\\u025A","\\u1D7B","\\u026A","i","i\\u02D0","\\u025B","\\xE6","\\u028C","\\u0251\\u02D0","\\u0254","\\u0254\\u02D0","\\u028A","u\\u02D0","\\u025C\\u02D0","e\\u026A","a\\u026A","\\u0254\\u026A","o\\u028A","a\\u028A","i\\u0259","o\\u02D0","\\u0251\\u02D0\\u0279","\\u0254\\u02D0\\u0279","o\\u02D0\\u0279","\\u026A\\u0279","\\u025B\\u0279","\\u028A\\u0279","a\\u026A\\u025A","a\\u026A\\u0259","\\u0259l","n\\u0329"],jn=["<pad>","<bos>","<eos>","<sp>",",",".","?","!",";",":",\'"\',"\'","(",")","\\u2014","\\u2026"],nt=class{constructor(e){let t=JSON.parse(new TextDecoder().decode(e.files["config.json"])),r=this.config=t.model;this.voices=r.speakers,this.symbols=Object.entries(t.vocab).sort((a,l)=>a[1]-l[1]).map(([a])=>a),this.isVowel=this.symbols.map(a=>Bn.includes(a)),this.isPause=this.symbols.map(a=>jn.includes(a));let n=a=>e.tensors["model/"+a],i=a=>({weight:n(a+".weight").data,bias:n(a+".bias").data,shape:n(a+".weight").shape}),o=(a,l)=>({norm:i(a+".norm"),blocks:Array.from({length:l},(u,p)=>{let c=`${a}.blocks.${p}.`;return{norm1:i(c+"norm1"),qkv:i(c+"attention.qkv"),out:i(c+"attention.out"),norm2:i(c+"norm2"),depthwise:i(c+"depthwise"),expand:i(c+"expand"),project:i(c+"project")}})});this.tokens=n("tokens.weight").data,this.stress=n("stress.weight").data,this.voiceRows=n("voices.weight").data,this.frameVoices=n("frame_voices.weight").data,this.encoder=o("encoder",r.encoder_layers),this.duration={conv1:i("duration.conv1"),norm1:i("duration.norm1"),conv2:i("duration.conv2"),norm2:i("duration.norm2"),out:i("duration.out")},this.framePosition=i("frame_position"),this.prosodyStack=o("prosody_stack",r.prosody_layers),this.prosodyHead=i("prosody_head"),this.prosodyProjection=i("prosody_projection"),this.acousticStack=o("acoustic_stack",r.acoustic_layers),this.harmonic=i("vocoder.harmonic"),this.noise=i("vocoder.noise")}synthesize(e,t,{voice:r=0,speed:n=1,pitchShift:i=0,pitchRange:o=1,seed:a=0,noise:l=null}={}){let u=this.config,p=u.channels,c=e.length;if(typeof r=="string"&&(r=this.voices.indexOf(r)),c<1||c>u.max_tokens||t.length!==c||!(r>=0&&r<this.voices.length))throw new Error("expected 1 to max_tokens phoneme ids, as many stress values, and a known voice");ke=[],Le=new Map;let f=new Float32Array(c*p);for(let I=0;I<c;I++)for(let R=0;R<p;R++)f[I*p+R]=this.tokens[e[I]*p+R]+this.stress[t[I]*p+R]+this.voiceRows[r*p+R];let d=vt(f,c,this.encoder,u.heads),g=this.duration;f=De(Ct(ms(d,c,g.conv1)),c,g.norm1),f=ne(De(Ct(ms(f,c,g.conv2)),c,g.norm2),c,g.out);let m=new Int32Array(c),y=0;for(let I=0;I<c;I++){let R=Math.fround(Math.expm1(tt(f[2*I],0,Math.log1p(400)))),G=!this.isPause[e[I]]||f[2*I+1]>0;y+=m[I]=G?Math.max(Zn(R/n),1):0}if(y<1||y>u.max_frames)throw new Error("the utterance is too long or empty: split the text");let b=new Int32Array(y),N=new Float32Array(y*3);for(let I=0,R=0;I<c;I++)for(let G=0;G<m[I];G++,R++)b[R]=I,N.set([(G+.5)/m[I],1-(G+.5)/m[I],Math.log1p(m[I])/4],3*R);f=ne(N,y,this.framePosition);for(let I=0;I<y;I++)for(let R=0;R<p;R++)f[I*p+R]+=d[b[I]*p+R]+this.frameVoices[r*p+R];let $=vt(f,y,this.prosodyStack,u.heads),O=ne($,y,this.prosodyHead),A=0,w=0;for(let I=0;I<y;I++)this.isVowel[e[b[I]]]&&(O[3*I+1]=Math.max(O[3*I+1],2)),O[3*I+1]>0&&(A+=O[3*I],w++);let _=A/Math.max(w,1),E=new Float32Array(y),L=new Float32Array(y*3);for(let I=0;I<y;I++){let R=o===1?O[3*I]:_+(O[3*I]-_)*o;L.set([tt(R,-2,1.5),O[3*I+1]>0?1:0,tt(O[3*I+2],-4.5,3)],3*I),E[I]=tt(u.pitch_reference_hz*Math.exp(R+i),u.f0_min,u.f0_max)}let W=vt(st(ne(L,y,this.prosodyProjection),$),y,this.acousticStack,u.heads),$e=y*u.hop,q=ne(W,y,this.harmonic),pe=this.harmonic.shape[0],de=u.hop/u.synth_hop,Tn=ws(Dn(E,u.hop,u.sample_rate,u.harmonic_limit),u.synth_fft,u.synth_hop,de*y+3,(I,R)=>{let G=Math.min(I,de*y-1),Te=Math.floor(G/de),ge=Math.min(Math.floor((G+1)/de),y-1);for(let X=0;X<u.cep_causal;X++)R[X]=.5*(q[Te*pe+X]+q[ge*pe+X])*It(X);for(let X=0;X<u.cep_anti;X++){let ds=u.cep_causal+X;R[u.synth_fft-1-X]=.5*(q[Te*pe+ds]+q[ge*pe+ds])*It(X+1)}R[0]+=q[Te*pe+u.cep_causal+u.cep_anti+G%de]}),fs=ne(W,y,this.noise),ps=this.noise.shape[0],et=u.hop/u.noise_hop,Ln=ws(l||Un($e,a),u.noise_fft,u.noise_hop,et*y+3,(I,R)=>{let G=Math.min(I,et*y-1),Te=Math.floor(G/et);for(let ge=0;ge<u.noise_cep;ge++)R[ge]=fs[Te*ps+ge]*It(ge);R[0]+=fs[Te*ps+u.noise_cep+G%et]});return ke=[],Le=new Map,{audio:st(Tn,Ln),durations:m,f0:E}}};var z=class extends Error{constructor(e){super(e),this.name="ValueError"}},xn="<pad>",As="<bos>",_s="<eos>",Es="<sp>",rt="<unk>",Hn=[xn,As,_s,Es,rt],Tt=[",",".","?","!",";",":",\'"\',"\'","(",")","\\u2014","\\u2026"],Gn=["p","b","t","d","k","\\u0261","f","v","\\u03B8","\\xF0","s","z","\\u0283","\\u0292","h","m","n","\\u014B","l","\\u0279","j","w","t\\u0283","d\\u0292","\\u027E","\\u0294"],Ss=["\\u0259","\\u0250","\\u025A","\\u1D7B","\\u026A","i","i\\u02D0","\\u025B","\\xE6","\\u028C","\\u0251\\u02D0","\\u0254","\\u0254\\u02D0","\\u028A","u\\u02D0","\\u025C\\u02D0","e\\u026A","a\\u026A","\\u0254\\u026A","o\\u028A","a\\u028A","i\\u0259","o\\u02D0","\\u0251\\u02D0\\u0279","\\u0254\\u02D0\\u0279","o\\u02D0\\u0279","\\u026A\\u0279","\\u025B\\u0279","\\u028A\\u0279","a\\u026A\\u025A","a\\u026A\\u0259","\\u0259l","n\\u0329"],Pe=[...Gn,...Ss],Vn=[...Hn,...Tt,...Pe],Yn=new Map(Vn.map((s,e)=>[s,e])),Ue=new Set(Pe),Z=new Set(Ss);function $s(s){let e=[As],t=[0],r=[];for(let[n,i]of s){if(n){e.at(-1)!==i&&(e.push(i),t.push(0));continue}for(let o of i){(Ue.has(e.at(-1))||e.at(-1)===rt)&&(e.push(Es),t.push(0));for(let[a,l]of o)Ue.has(a)?(e.push(a),t.push(l)):(r.push(a),e.push(rt),t.push(0))}}if(e.push(_s),t.push(0),!e.some(n=>Ue.has(n)||n===rt))throw new z("the text has nothing to pronounce");return{symbols:e,ids:e.map(n=>Yn.get(n)),stress:t,unknown:r}}var qn=/(?:^|[^aeiou])[aeiou](?:[bcdfgklmnprstvz]|th)$/,Xn=new Set(["s","z","\\u0283","\\u0292","t\\u0283","d\\u0292"]),Is=new Set(["p","t","k","f","\\u03B8","\\u0294"]),Ms={\\u0251\\u02D0\\u0279:"\\u0251\\u02D0",\\u0254\\u02D0\\u0279:"\\u0254\\u02D0",o\\u02D0\\u0279:"o\\u02D0",\\u026A\\u0279:"\\u026A",\\u025B\\u0279:"\\u025B"},Kn=new Set(["\\u025A","\\u025C\\u02D0","a\\u026A\\u025A","\\u028A\\u0279"]),kt=new Set("bcdfghjklmnpqrstvwxz"),k=(...s)=>s.map(e=>[e,0]),Ze=s=>s&&s.length?s:null,Jn=[["fully",k("f","\\u0259l","i")],["lessly",k("l","\\u0259","s","l","i")],["ness",k("n","\\u0259","s")],["less",k("l","\\u0259","s")],["ments",k("m","\\u0259","n","t","s")],["ment",k("m","\\u0259","n","t")],["ful",k("f","\\u0259l")],["ship",[["\\u0283",0],["\\u026A",2],["p",0]]],["hood",[["h",0],["\\u028A",2],["d",0]]],["like",[["l",0],["a\\u026A",2],["k",0]]],["dom",k("d","\\u0259","m")],["ish",k("\\u026A","\\u0283")],["able",k("\\u0259","b","\\u0259l")],["ism",k("\\u026A","z","\\u0259","m")],["ist",k("\\u026A","s","t")],["wards",k("w","\\u025A","d","z")],["ward",k("w","\\u025A","d")],["age",k("\\u026A","d\\u0292")],["ers",k("\\u025A","z")],["er",k("\\u025A")],["est",k("\\u026A","s","t")],["y",k("i")]],Me=s=>[s,s],Qn=[["under",Me([["\\u028C",2],["n",0],["d",0],["\\u025A",0]])],["over",Me([["o\\u028A",2],["v",0],["\\u025A",0]])],["anti",Me([["\\xE6",2],["n",0],["t",0],["i",0]])],["semi",Me([["s",0],["\\u025B",2],["m",0],["i",0]])],["non",Me([["n",0],["\\u0251\\u02D0",2],["n",0]])],["out",Me([["a\\u028A",2],["t",0]])],["dis",[k("d","\\u026A","s"),[["d",0],["\\u026A",2],["s",0]]]],["mis",[k("m","\\u026A","s"),[["m",0],["\\u026A",2],["s",0]]]],["un",[k("\\u028C","n"),[["\\u028C",2],["n",0]]]],["in",[k("\\u026A","n"),[["\\u026A",2],["n",0]]]],["re",[k("\\u0279","\\u1D7B"),[["\\u0279",0],["i\\u02D0",2]]]],["pre",Me([["p",0],["\\u0279",0],["i\\u02D0",2]])]],er=[["isation","ization"],["ising","izing"],["ised","ized"],["ises","izes"],["ise","ize"],["yse","yze"],["our","or"],["ourable","orable"],["ours","ors"],["oured","ored"],["ouring","oring"],["tre","ter"],["tres","ters"],["bre","ber"],["ence","ense"],["ogue","og"],["mme","m"],["lled","led"],["lling","ling"],["ller","ler"],["oul","ol"],["ae","e"],["enqui","inqui"]];function ce(s,e){let t=[...s];if(!t.length||!e.length)return[...t,...e];let[r,n]=t.at(-1),[i,o]=e[0];return Z.has(i)?Ms[r]?t.splice(-1,1,[Ms[r],n],["\\u0279",0]):Kn.has(r)?t.push(["\\u0279",0]):r==="t"&&t.length>1&&(Z.has(t.at(-2)[0])||t.at(-2)[0]==="\\u0279")&&!o&&!(i==="\\u0259"&&e.length>1&&e[1][0]==="n")?t[t.length-1]=["\\u027E",0]:r==="i"&&(t[t.length-1]=i!=="\\u026A"?["\\u026A",n]:["i",n]):r==="i"&&["n","l","f","m"].includes(i)?t[t.length-1]=["\\u026A",n]:r==="n"&&["k","\\u0261"].includes(i)&&(t[t.length-1]=["\\u014B",0]),[...t,...e]}function he(s){let e=s.at(-1)[0];return ce(s,Xn.has(e)?k("\\u1D7B","z"):Is.has(e)?k("s"):k("z"))}function vs(s){let e=s.at(-1)[0];return["t","d","\\u027E"].includes(e)?ce(s,k("\\u1D7B","d")):ce(s,Is.has(e)||["s","\\u0283","t\\u0283"].includes(e)?k("t"):k("d"))}function Ns(s){let e=s.at(-1)[0];return ce(s,["\\u0259l","l"].includes(e)?k("i"):k("l","i"))}function Lt(s){let e=[s];return s.length>2&&s.at(-1)===s.at(-2)&&kt.has(s.at(-1))&&e.push(s.slice(0,-1)),s&&(kt.has(s.at(-1))||s.at(-1)==="u")&&e.splice(qn.test(s)?0:e.length,0,s+"e"),s.endsWith("i")&&s.length>2&&e.push(s.slice(0,-1)+"y"),e}var tr=s=>s.map(([e,t])=>[e,t===1?2:t]),Pt=(s,e)=>ce(s,tr(e));function Rt(s,e,t=null,r=0){t=t||e;let n=l=>l.length<2?null:Ze(e(l))||(r<2?Ze(Rt(l,e,t,r+1)):null),i=(l,u)=>{for(let p of l){let c=n(p);if(c)return Ze(u(c))}return null},o=s.length,a;if(s.endsWith("\'s"))return i([s.slice(0,-2)],he);if(s.endsWith("s\'"))return i([s.slice(0,-1)],l=>l);if(s.endsWith("ies")&&o>4&&(a=i([s.slice(0,-3)+"y"],he))||s.endsWith("ves")&&o>4&&(a=i([s.slice(0,-3)+"f",s.slice(0,-3)+"fe"],l=>l.at(-1)[0]==="f"?ce([...l.slice(0,-1),["v",0]],k("z")):null),a)||s.endsWith("es")&&o>3&&(a=i("sxzh".includes(s.at(-3))?[s.slice(0,-2)]:[],he))||s.endsWith("s")&&!["ss","us","is"].some(l=>s.endsWith(l))&&o>3&&(a=i([s.slice(0,-1)],he))||s.endsWith("ied")&&o>4&&(a=i([s.slice(0,-3)+"y"],vs))||s.endsWith("ed")&&o>3&&(a=i(Lt(s.slice(0,-2)),vs))||s.endsWith("ing")&&o>4&&(a=i(Lt(s.slice(0,-3)),l=>ce(l,k("\\u026A","\\u014B"))))||s.endsWith("ily")&&o>4&&(a=i([s.slice(0,-3)+"y"],Ns))||s.endsWith("ly")&&o>3&&(a=i(s.endsWith("bly")||s.endsWith("ply")?[s.slice(0,-2),s.slice(0,-2)+"le",s.slice(0,-1)+"e"]:[s.slice(0,-2)],Ns),a))return a;for(let[l,u]of Jn){if(!s.endsWith(l)||o-l.length<=2)continue;let p=s.slice(0,-l.length);if(l==="y"&&!kt.has(p.at(-1)))continue;let c=Z.has(u[0][0])?Lt(p):p.endsWith("i")?[p.slice(0,-1)+"y",p]:[p];if(a=i(c,f=>ce(f,u)))return a}for(let[l,[u,p]]of Qn)if(!(!s.startsWith(l)||o-l.length<=2)&&(a=n(s.slice(l.length)))){let c=a.filter(([f])=>Z.has(f)).map(([,f])=>f);return ce(c.length&&c[0]===1?u:p,a)}for(let[l,u]of er)if(s.includes(l)&&(a=n(s.replace(l,u))))return a;if(r===0){let l=null;for(let u=4;u<o-3;u++){let p=Ze(t(s.slice(0,u))),c=Ze(t(s.slice(u)));if(p&&c){let f=Math.min(u,o-u);(l===null||f>l[0])&&(l=[f,p,c])}}if(l)return Pt(l[1],l[2])}return null}var Os={\\u0251\\u02D0\\u0279:"\\u0251\\u02D0",\\u0254\\u02D0\\u0279:"\\u0254\\u02D0",o\\u02D0\\u0279:"o\\u02D0",\\u026A\\u0279:"\\u026A",\\u025B\\u0279:"\\u025B",\\u028A\\u0279:"\\u028A"},nr=new Set(["\\u025A","\\u025C\\u02D0","a\\u026A\\u025A"]),rr=new Set(["and","or","if"]),or=new Set(["it","at"]),K=class{constructor(e,t,r="c",n=null,i=!1,o=""){Object.assign(this,{word:e,phones:t,kind:r,final:n,attach:i,source:o})}get lastWord(){return this.word.slice(this.word.lastIndexOf(" ")+1)}get firstWord(){return this.word.split(" ",1)[0]}},ot=s=>s.map(([e])=>[e,0]);function Be(s){let e=s.map(([,r])=>r);if(e.includes(1))return[...s];let t=e.includes(2)?e.lastIndexOf(2):s.findIndex(([r])=>Z.has(r));return s.map(([r,n],i)=>[r,i===t?1:n])}function Cs(s){let e=!1;for(let t=s.length-1;t>=0;t--){let r=s[t],n=t===s.length-1,i=()=>r.final!==null?r.final:Be(r.phones),o=r.phones;r.kind==="u"?o=ot(r.phones):r.kind==="uf"?o=n?i():ot(r.phones):r.kind==="ur"?o=e?ot(r.phones):i():r.kind==="s"?o=e?r.phones:i():r.kind==="si"?o=e?t===0?r.phones:ot(r.phones):i():r.kind==="pf"&&(o=n?i():r.phones),r.phones=[...o],e=e||r.phones.some(([,a])=>a===1)}if(s.length&&!s.some(t=>t.phones.some(([,r])=>r))){for(let t of[...s].reverse())if(t.phones.some(([r])=>Z.has(r))){t.phones=Be(t.phones);break}}}function Ts(s){for(let e=0;e+1<s.length;e++){let t=s[e],r=s[e+1];if(!t.phones.length||!r.phones.length||!Z.has(r.phones[0][0]))continue;let[n,i]=t.phones.at(-1),o=t.phones.slice(0,-1);if(t.lastWord==="the"&&n==="\\u0259")t.phones=[...o,["\\u026A",i]];else if(t.lastWord==="to"&&n==="\\u0259")t.phones=[...o,["\\u028A",i]];else{if(rr.has(r.firstWord))continue;Os[n]?t.phones=[...o,[Os[n],i],["\\u0279",0]]:nr.has(n)?t.phones=[...t.phones,["\\u0279",0]]:n==="t"&&or.has(t.word)&&t.phones.length>1&&Z.has(t.phones.at(-2)[0])&&(t.phones=[...o,["\\u027E",0]])}}}function Ls(s){let e=[];for(let t of s)t.attach&&e.length?e[e.length-1]=[...e.at(-1),...t.phones]:e.push([...t.phones]);return e.filter(t=>t.length)}var Wt=s=>s.replace(/[012]+$/,""),it=class{constructor(e){this.table=new Map(Object.entries(e).map(([t,r])=>[t,new Map(Object.entries(r))]))}score(e,t){let r=this.table.get(e)?.get(t);return r??-14-2*Math.abs(t.length-1)}align(e,t){let r=t.map(Wt),n=e.length,i=r.length;if(!i||n>4*i)return null;let o=-1e18,a=Array.from({length:i+1},()=>new Array(n+1).fill(o)),l=Array.from({length:i+1},()=>new Array(n+1).fill(0));a[0][0]=0;for(let p=1;p<=i;p++){let c=r[p-1],f=a[p-1],d=a[p],g=l[p];for(let m=0;m<=n;m++)for(let y=0;y<=Math.min(4,m);y++)if(f[m-y]>o){let b=f[m-y]+this.score(c,e.slice(m-y,m));b>d[m]&&(d[m]=b,g[m]=y)}}if(a[i][n]<=o)return null;let u=[];for(let p=i,c=n;p>0;p--){let f=l[p][c];u.push(e.slice(c-f,c)),c-=f}return u.reverse()}};var Re=new Set("AA AE AH AO AW AY EH ER EY IH IY OW OY UH UW".split(" ")),Ft={B:"b",CH:"t\\u0283",D:"d",DH:"\\xF0",F:"f",G:"\\u0261",HH:"h",JH:"d\\u0292",K:"k",L:"l",M:"m",N:"n",NG:"\\u014B",P:"p",R:"\\u0279",S:"s",SH:"\\u0283",T:"t",TH:"\\u03B8",V:"v",W:"w",Y:"j",Z:"z",ZH:"\\u0292"},ar={AA:"\\u0251\\u02D0",AE:"\\xE6",AH:"\\u028C",AO:"\\u0254\\u02D0",AW:"a\\u028A",AY:"a\\u026A",EH:"\\u025B",ER:"\\u025C\\u02D0",EY:"e\\u026A",IH:"\\u026A",IY:"i\\u02D0",OW:"o\\u028A",OY:"\\u0254\\u026A",UH:"\\u028A",UW:"u\\u02D0"},lr=new Set([...Object.keys(Ft),...[...Re].flatMap(s=>["0","1","2"].map(e=>s+e))]),ur=new Set(["S","Z","SH","ZH","CH","JH"]),at=new Set("aeiouy"),cr=["forc","ford","sword","worn","torn","sworn","borne","shorn","pork","divorc"],hr=["dis","mis","un","in","re","non","over","pre"],fr=["be","de","re","pre"],pr=["ing","ings","ingly","able","y","er","ers","est"],Dt=(s,...e)=>e.some(t=>s.startsWith(t)),lt=s=>s.length>0&&s.every(e=>lr.has(e)),dr=s=>[...s].filter(e=>at.has(e)).join("");function V(s){let e=[];for(let t of s.trim().split(/\\s+/).filter(Boolean)){let r=t[0]==="\\u02C8"?1:t[0]==="\\u02CC"?2:0,n=r?t.slice(1):t;if(!Ue.has(n))throw new z(`\'${n}\' is not a phone of the inventory`);if(r&&!Z.has(n))throw new z(`stress mark on the consonant \'${n}\'`);e.push([n,r])}return e}var zt=class{constructor(e,t,r){this.word=e,this.bases=t.map(Wt),this.stress=t.map(i=>"012".includes(i.at(-1))?Number(i.at(-1)):null),t.forEach((i,o)=>{if(!(this.bases[o]in Ft)&&!Re.has(this.bases[o]))throw new z(`\'${i}\' is not an ARPABET symbol`)}),this.aligned=r!=null,this.runs=this.aligned?[...r]:t.map(()=>""),this.starts=[];let n=0;for(let i of this.runs)this.starts.push(n),n+=i.length;this.count=this.bases.length}base(e){return e>=0&&e<this.count?this.bases[e]:null}vowel(e){return e>=0&&e<this.count&&Re.has(this.bases[e])}unstressed(e){return this.vowel(e)&&!this.stress[e]}letters(e){return dr(this.runs[e])}before(e){return this.aligned?this.word.slice(0,this.starts[e]):""}after(e){return this.aligned?this.word.slice(this.starts[e]+this.runs[e].length):""}endsWith(e,...t){return this.bases.slice(e+1).join(" ")===t.join(" ")}firstVowel(e){return!this.bases.slice(0,e).some(t=>Re.has(t))}nextVowelStress(e){for(let t=e+1;t<this.count;t++)if(Re.has(this.bases[t]))return this.stress[t];return null}weakPrefix(e){return this.aligned&&this.firstVowel(e)&&this.letters(e)==="e"&&Dt(this.word,...fr)&&["b","d","r","pr"].includes(this.before(e))}};function gr(s,e,t){if(!s.aligned)return"\\u0254\\u02D0";let r=s.letters(e);if(["oa","oo","ou"].includes(r))return"o\\u02D0";if(r!=="o")return"\\u0254\\u02D0";let n=s.runs[e],i=n.slice(n.indexOf("o")+1)+s.after(e),o=i.slice(1);return t?o.startsWith("r")?"\\u0254\\u02D0":["y","ies","ied","a","as","ah","er","ers"].includes(o)||Dt(o,"ia","io","iu","ing","age")?"o\\u02D0":"\\u0254\\u02D0":o.startsWith("e")||s.before(e).endsWith("p")&&o.startsWith("t")||cr.some(a=>s.word.includes(a))?"o\\u02D0":"\\u0254\\u02D0"}function mr(s,e){let t=s.base(e+1),r=s.base(e+2);return t==="F"&&r==="AH"&&s.base(e+3)==="L"?"i":t==="T"&&r==="IY"||t==="B"&&["AH","L"].includes(r)||t==="F"&&r==="AY"||t==="T"&&s.endsWith(e,"T")&&["R","ER"].includes(s.base(e-1))&&s.word.endsWith("ite")?"\\u1D7B":"\\u026A"}function wr(s,e){let t=s.base(e+1),r=s.base(e-1);return t==="T"&&(s.endsWith(e,"T")||s.endsWith(e,"T","S"))?r==="L"?"\\u0259":r==="R"?"\\u1D7B":"\\u026A":t==="S"&&(s.endsWith(e,"S","T")||s.endsWith(e,"S","T","L","IY"))||t==="JH"?"\\u026A":t==="K"&&s.base(e+2)==="T"?"\\u025B":t==="D"&&s.endsWith(e,"D")?"\\u026A":"\\u0259"}function br(s,e){if(e+1>=s.count||s.aligned&&!(s.runs[e]+s.runs[e+1]).includes("e"))return!1;let t=s.base(e+1),r=s.base(e-1);return t==="D"&&["T","D"].includes(r)&&(s.endsWith(e,"D")||s.endsWith(e,"D","L","IY"))?!0:t==="Z"&&ur.has(r)&&s.endsWith(e,"Z")}function yr(s,e){if(!s.aligned||!s.firstVowel(e)||!s.nextVowelStress(e))return null;let t=s.word;return e===0&&t.startsWith("e")?t.startsWith("ex")||["n","m","s"].includes(t.slice(1,2))&&t.slice(2,3)&&!at.has(t[2])&&t[2]!==t[1]?"\\u025B":"\\u026A":s.weakPrefix(e)?t.startsWith("pre")||t.startsWith("be")&&["c","g"].includes(t.slice(2,3))?"\\u026A":"\\u1D7B":s.letters(e)==="i"&&t.startsWith("di")&&t.length>3&&!at.has(t[2])&&t[2]!=="s"&&at.has(t[3])?"\\u1D7B":null}function Ar(s,e){let t=s.bases[e],r=s.letters(e),n=s.base(e+1),i=s.base(e-1);if(t==="IH"&&n==="NG")return"\\u026A";if(br(s,e))return"\\u1D7B";if(t==="AH"){if(i==="Y"&&(s.runs[e-1]+s.runs[e]).includes("u"))return"\\u028A";if(e===0&&s.word.startsWith("a"))return"\\u0250";if(e===0&&n==="N"&&s.word.startsWith("un"))return"\\u028C";if(r==="a"&&hr.includes(s.before(e))&&s.runs[e].startsWith("a"))return"\\u0250"}let o=yr(s,e);return o||(r==="e"&&["K","G"].includes(n)&&s.runs[e+1].startsWith("x")&&s.nextVowelStress(e)?"\\u025B":["i","ai","ui","y"].includes(r)?mr(s,e):r==="e"?wr(s,e):r==="a"?n==="JH"||n==="N"&&s.base(e+2)==="JH"||n==="S"&&s.endsWith(e,"S")&&s.word.endsWith("ace")||t==="IH"&&!(n==="T"&&s.endsWith(e,"T"))?"\\u026A":"\\u0259":t==="AH"&&n==="M"&&s.endsWith(e,"M")&&s.word.endsWith("ome")?"\\u028C":t==="IH"&&!["o","u","ou"].includes(r)?"\\u026A":"\\u0259")}function _r(s,e){let t=s.base(e+1);return t===null||s.endsWith(e,"Z")||s.endsWith(e,"D")?["i",0]:s.vowel(e+1)?[t==="IH"&&s.base(e+2)==="NG"?"i":"\\u026A",0]:s.weakPrefix(e)?s.nextVowelStress(e)===1?["\\u1D7B",0]:["i\\u02D0",2]:["\\u026A",0]}function je(s,e,t=null){let r=new zt(s,[...e],t),n=[],i=(o,a=0)=>n.push([o,a||0]);for(let o=0;o<r.count;o++){let a=r.bases[o],l=r.stress[o]||0,u=r.base(o+1);if(!Re.has(a)){if(a==="Y"&&u==="AH"&&r.unstressed(o+1)&&["N","L"].includes(r.base(o-1))&&r.base(o+2)!=="L"&&(!r.aligned||(r.runs[o]+r.runs[o+1]).includes("i"))){i("i\\u0259"),o++;continue}i(Ft[a]);continue}let p=r.vowel(o+2);if(a==="ER")i(l?"\\u025C\\u02D0":"\\u025A",l),u==="R"&&o++,r.vowel(o+1)&&i("\\u0279");else if(u==="R"&&a==="AW")i("a\\u028A",l),i("\\u025A"),p&&i("\\u0279"),o++;else if(u==="R"&&["AA","AO","IH","IY","EH","UH","UW","AY"].includes(a)){let c,f;if(a==="AA")[c,f]=["\\u0251\\u02D0","\\u0251\\u02D0\\u0279"];else if(a==="AO")c=gr(r,o,p),f=c+"\\u0279";else if(a==="IH"||a==="IY")c=l&&["e","eo"].includes(r.letters(o))?"i\\u0259":"\\u026A",f="\\u026A\\u0279";else if(a==="EH"){let d=(r.runs[o+1]+r.after(o+1)).startsWith("rr")||r.runs[o].endsWith("r")&&r.runs[o+1].startsWith("r");[c,f]=[r.letters(o)==="a"&&d?"\\xE6":"\\u025B","\\u025B\\u0279"]}else a==="UH"||a==="UW"?c=f="\\u028A\\u0279":[c,f]=[!r.aligned||pr.includes(r.after(o+1))?"a\\u026A\\u025A":"a\\u026A","a\\u026A\\u025A"];p?(i(c,l),i("\\u0279")):i(f,l),o++}else if(a==="AY"&&u==="ER"&&r.unstressed(o+1)&&r.runs[o+1]==="er"&&r.runs[o]!=="i")i("a\\u026A",l);else if(a==="AY"&&u==="ER"&&r.unstressed(o+1))i("a\\u026A\\u025A",l),o++,r.vowel(o+1)&&i("\\u0279");else if(a==="AY"&&u==="AH"&&r.unstressed(o+1))i("a\\u026A\\u0259",l),o++;else if(a==="IY"&&u==="AH"&&r.unstressed(o+1)&&!r.weakPrefix(o)){let c=r.base(o+2);l!==1&&(["L","D","T"].includes(c)||c==="N"&&r.base(o+3)==="S")?i("\\u026A"):(i("i\\u0259",l),o++)}else!l&&a==="AH"&&u==="N"&&r.base(o-1)==="T"&&r.base(o+2)!=="T"&&n.length>=2&&n.at(-1)[0]==="t"&&Z.has(n.at(-2)[0])&&n.at(-2)[1]?(n.at(-1)[0]="\\u0294",i("n\\u0329"),o++):!l&&a==="AH"&&u==="W"&&r.base(o+2)==="AH"&&r.unstressed(o+2)&&(r.runs[o]+r.runs[o+1]).includes("u")?(i("u\\u02D0"),o++):!l&&a==="AH"&&u==="L"&&o>0&&!(r.vowel(o+2)&&r.stress[o+2])?r.letters(o)==="i"&&r.vowel(o+2)?i("\\u026A"):r.base(o-1)==="Y"&&(r.runs[o-1]+r.runs[o]).includes("u")?i("\\u028A"):(i("\\u0259l"),o++):!l&&(a==="AH"||a==="IH")?i(Ar(r,o)):a==="IY"&&(!l||l===2&&u===null)?i(..._r(r,o)):!l&&a==="AE"&&o===0&&Dt(r.word,"ad","acc")&&["D","K"].includes(u)?i("\\u0250"):!l&&a==="ER"?i("\\u025A"):["AA","AO"].includes(a)&&r.letters(o)==="a"&&(r.before(o).endsWith("w")||r.before(o).endsWith("qu"))&&u==="N"||a==="AO"&&r.letters(o)==="o"?i("\\u0254",l):i(ar[a],l)}Er(n);for(let o=0;o<n.length-1;o++)n[o][0]==="n"&&["k","\\u0261"].includes(n[o+1][0])&&(n[o][0]="\\u014B");return ks(n),n}function Er(s){for(let e=1;e<s.length-1;e++){if(s[e][0]!=="t")continue;let t=s[e-1][0],[r,n]=s[e+1];if(!Z.has(t)&&t!=="\\u0279"||["n\\u0329","\\u0259l"].includes(t)||!Z.has(r)||r==="n\\u0329")continue;let i=r==="o\\u028A"&&(e+2===s.length||e+3===s.length&&s[e+2][0]==="z");n&&!i||["\\u0259","\\u025A"].includes(r)&&e+2<s.length&&s[e+2][0]==="n"||(s[e][0]="\\u027E")}}function Ut(s){let e=s.map(([t,r])=>[t,r]);return ks(e),e}function ks(s){let e=s.flatMap(([r],n)=>Z.has(r)?[n]:[]),t=e.filter(r=>s[r][1]===1);for(let r of t.slice(0,-1))s[r][1]=2;e.forEach((r,n)=>{if(s[r][1]!==2)return;[n-1,n+1].filter(o=>o>=0&&o<e.length).map(o=>e[o]).some(o=>s[o][1]===1)&&(s[r][1]=0)})}var ut={},Sr=/\\t+| {2,}/,Ps=new Set(["u","uf","ur","s","ss","si","pf","p"]),ct=s=>s.trim().split(/\\s+/).filter(Boolean);function re(s){let e=/\\n| {2}|\\t/.test(s)?s:ut[s],t=[];return e.split(`\n`).forEach((r,n)=>{let i=r.trim();i&&!i.startsWith("#")&&t.push([n+1,i.split(Sr).map(o=>o.trim())])}),t}function Rs(){let s=new Map;for(let[e,t]of re("function_words.txt")){if(![3,4].includes(t.length)||!Ps.has(t[1]))throw new z(`function_words.txt line ${e}: expected word, class, form[, final form]`);s.set(t[0],[t[1],V(t[2]),t.length===4?V(t[3]):null])}return s}function Ws(){let s=new Map;for(let[e,t]of re("phrases.txt")){if(![3,4].includes(t.length)||!Ps.has(t[1]))throw new z(`phrases.txt line ${e}: expected words, class, form[, final form]`);let r=t[2].split("|").map(V),n=ct(t[0]);if(r.length>1&&(t[1]!=="p"||r.length!==n.length))throw new z(`phrases.txt line ${e}: a form with boundaries needs class p and one part per word`);s.set(n.join(" "),[t[1],r,t.length===4?V(t[3]):null])}return s}function zs(s){return typeof s!="string"?Object.entries(s).map(([e,t])=>[e,[e,t]]):re(s)}function Fs(s){let e=ct(s);return lt(e)?["arpabet",e]:["phones",V(s)]}function Zt(s){let e=new Map;for(let[t,r]of zs(s)){if(r.length!==2)throw new z(`${t}: expected a word and its pronunciation, separated by a tab or two spaces`);ct(r[0]).length===1&&e.set(r[0].toLowerCase(),Fs(r[1]))}return e}function Bt(s){let e=new Map;for(let[t,r]of zs(s)){let n=ct(r[0].toLowerCase());if(r.length!==2||n.length<2)continue;let i=r[1].split("|").map(o=>o.trim());if(i.length!==n.length)throw new z(`${t}: \'${r[0]}\' has ${n.length} words and ${i.length} pronunciations; write one per word, separated by |`);e.set(n.join(" "),i.map(Fs))}return e}function ht(s){return new Map(re(s).map(([,e])=>[e[0],e.length>1?e[1]:""]))}var be=String.raw,xe=be`\\t-\\r\\x1c-\\x20\\x85\\xa0\\u{1680}\\u{2000}-\\u{200a}\\u{2028}\\u{2029}\\u{202f}\\u{205f}\\u{3000}`,jt={d:[be`\\p{Nd}`,"0-9"],w:[be`\\p{L}\\p{N}_`,"A-Za-z0-9_"],s:[xe,be`\\t-\\r\\x20`]},$r=be`\\xb2\\xb3\\xb9\\u{1369}-\\u{1371}\\u{19da}\\u{2070}\\u{2074}-\\u{2079}\\u{2080}-\\u{2089}\\u{2460}-\\u{2468}\\u{2474}-\\u{247c}`+be`\\u{2488}-\\u{2490}\\u{24ea}\\u{24f5}-\\u{24fd}\\u{24ff}\\u{2776}-\\u{277e}\\u{2780}-\\u{2788}\\u{278a}-\\u{2792}`+be`\\u{10a40}-\\u{10a43}\\u{10e60}-\\u{10e68}`+be`\\u{11052}-\\u{1105a}\\u{1f100}-\\u{1f10a}`,Mr="69 131|73 17F|B5 3BC|345 3B9 1FBE|390 1FD3|3B0 1FE3|3B2 3D0|3B5 3F5|3B8 3D1|3BA 3F0|3C0 3D6|3C1 3F1|3C2 3C3|3C6 3D5|432 1C80|434 1C81|43E 1C82|441 1C83|442 1C84 1C85|44A 1C86|463 1C87|1C88 A64B|1E61 1E9B|FB05 FB06",js=new Map;for(let s of Mr.split("|")){let e=s.split(" ").map(t=>parseInt(t,16));for(let t of e)js.set(t,e.filter(r=>r!==t))}var pt={n:10,t:9,r:13,f:12,v:11,a:7},vr=4300,Nr=/^\\p{L}+$/u,Ir=/^\\p{Nd}+$/u,Or=new RegExp(`^[\\\\p{Nd}${$r}]+$`,"u"),Cr=/^[\\p{L}\\p{N}]+$/u,Tr=new RegExp(`^[${xe}]+$`,"u"),Lr=new RegExp(`[^${xe}]+`,"gu"),kr=new RegExp(`^[${xe}]+`,"u"),Pr=new RegExp(`[${xe}]+$`,"u"),Rr=/\\p{Uppercase}/u,Wr=/\\p{Lowercase}/u,zr=/[\\p{Lowercase}\\p{Lt}]/u,Fr=/[\\p{Uppercase}\\p{Lt}]/u,Dr=/[^\\x00-\\x7f]/,Ur=/^([-+]?)(\\p{Nd}+(?:_\\p{Nd}+)*)$/u;function B(s,e=""){let t=new Error(e);return t.name=s,t}var Ae=s=>Nr.test(s);var ee=s=>Or.test(s),He=s=>Cr.test(s),Ge=s=>Tr.test(s),Ve=s=>!Dr.test(s),F=s=>Rr.test(s)&&!zr.test(s),Ye=s=>Wr.test(s)&&!Fr.test(s),v=s=>{let e=0;for(let t of s)e+=1;return e},oe=s=>Array.from(s),xs=s=>s.codePointAt(0);function _e(s){if(!(s>=0&&s<=1114111))throw B("ValueError","chr() arg not in range(0x110000)");return String.fromCodePoint(s)}function Q(s,e){return e>=0&&e<s.length?String.fromCodePoint(s.codePointAt(e)):""}function ye(s,e){if(e<=0||e>s.length)return"";let t=s.charCodeAt(e-1);if(t>=56320&&t<=57343&&e>1){let r=s.charCodeAt(e-2);if(r>=55296&&r<=56319)return s.slice(e-2,e)}return s[e-1]}function Vt(s,e){let t=s.length;for(let r=e;r>0&&t>0;r--)t-=ye(s,t).length;return s.slice(t)}function Hs(s,e){let t=e<0?e+s.length:e;if(!(t>=0&&t<s.length))throw B("IndexError","list index out of range");return s[t]}function Yt(s,e){let t=Array.from(s),r=Array.from(e);for(let n=0;n<t.length&&n<r.length;n++){let i=t[n].codePointAt(0)-r[n].codePointAt(0);if(i)return i}return t.length-r.length}function qe(s,e){let t=Math.floor(s/e);return[t,s-t*e]}function P(s){return s.match(Lr)||[]}function Gs(s){let e=new Set(s);return[t=>{let r=0;for(;r<t.length&&e.has(Q(t,r));)r+=Q(t,r).length;return t.slice(r)},t=>{let r=t.length;for(;r>0&&e.has(ye(t,r));)r-=ye(t,r).length;return t.slice(0,r)}]}function Xe(s,e=null){return e===null?s.replace(kr,""):Gs(e)[0](s)}function ve(s,e=null){return e===null?s.replace(Pr,""):Gs(e)[1](s)}function mt(s,e=null){return Xe(ve(s,e),e)}function Vs(s,e){let t=s.indexOf(e);return t<0?[s,"",""]:[s.slice(0,t),e,s.slice(t+e.length)]}function Ys(s,e){let t=s.lastIndexOf(e);return t<0?["","",s]:[s.slice(0,t),e,s.slice(t+e.length)]}function qs(s,e,t=" "){return s+t.repeat(Math.max(0,e-v(s)))}function Xs(s){let e=String.fromCodePoint(837);return"\\u0F73\\u0F75\\u0F81".includes(s)?!1:s===e||(e+s).normalize("NFD")!==e+s.normalize("NFD")}function Zr(s){let e=s.codePointAt(0);if(e<128)return e-48;let t=e;for(;Ir.test(String.fromCodePoint(t-1));)t-=1;return(e-t)%10}function S(s){let e=Ur.exec(mt(String(s)));if(!e)throw B("ValueError",`invalid literal for int() with base 10: \'${s}\'`);let t=Array.from(e[2].replaceAll("_",""),Zr).join("");if(t.length>vr)throw B("ValueError","Exceeds the limit (4300 digits) for integer string conversion");let r=Number(t);return Number.isSafeInteger(r)?e[1]==="-"?-r:r:e[1]==="-"?-BigInt(t):BigInt(t)}function dt(s){return String.fromCodePoint(s).toLowerCase().codePointAt(0)}function Br(s){return String.fromCodePoint(s).toUpperCase().codePointAt(0)}function xt(s,e){return e?s>=65&&s<=90||s>=97&&s<=122:s!==dt(s)||s!==Br(s)}var We=null;function jr(s){if(We===null){We=new Map;for(let e=0;e<131072;e++){if(e>=55296&&e<=57343)continue;let t=dt(e);t!==e&&(We.has(t)||We.set(t,[]),We.get(t).push(e))}}return(dt(s)===s?[s]:[]).concat(We.get(s)||[])}function Us(s,e){let t=new Set;for(let r of s){if(e){t.add(r),xt(r,!0)&&t.add(r^32);continue}let n=dt(r);for(let i of[n].concat(js.get(n)||[]))for(let o of jr(i))t.add(o)}return[...t].sort((r,n)=>r-n)}function xr(s,e){let t=Array.from(s),r=new Map,n=0,i=0,o=A=>B("ValueError",`${A} at position ${n} of the pattern ${s}`),a=A=>t[n]!==A?!1:(n+=1,!0),l=A=>{if(!a(A))throw o(`missing ${A}`)},u=A=>{let w=n;for(;n<t.length&&t[n]!==A;)n+=1;if(n>=t.length)throw o(`missing ${A}`);return n+=1,t.slice(w,n-1).join("")},p=A=>{let w=t.slice(n,n+A).join("");if(w.length!==A||!/^[0-9a-fA-F]+$/.test(w))throw o("bad escape");return n+=A,parseInt(w,16)},c=()=>{let A=n;for(;n<t.length&&/^[0-9]$/.test(t[n]);)n+=1;return t.slice(A,n).join("")},f=A=>{if(/^[0-9]+$/.test(A))return Number(A);if(!r.has(A))throw o(`unknown group name ${A}`);return r.get(A)};function d(A){let w=t[n++];if(w===void 0)throw o("bad escape");if("dDwWsS".includes(w))return{type:"category",kind:w.toLowerCase(),negate:w!==w.toLowerCase()};if(w==="x")return{type:"char",code:p(2)};if(w==="u")return{type:"char",code:p(4)};if(w==="U")return{type:"char",code:p(8)};if(w==="0")return{type:"char",code:0};if(w in pt)return{type:"char",code:pt[w]};if(A){if(w==="b")return{type:"char",code:8}}else{if(w==="b"||w==="B")return{type:"boundary",negate:w==="B"};if(w==="A")return{type:"start"};if(w==="Z")return{type:"end",last:!0};if(/^[1-9]$/.test(w)){let _=/^[0-9]$/.test(t[n]||"")?t[n++]:"";return{type:"same",group:Number(w+_)}}}if(/^[A-Za-z0-9]$/.test(w))throw o(`bad escape \\\\${w}`);return{type:"char",code:w.codePointAt(0)}}function g(A){let w={type:"set",negate:a("^"),items:[],caseless:A.caseless,ascii:A.ascii},_=!0;for(;;){if(n>=t.length)throw o("unterminated character set");if(t[n]==="]"&&!_)break;_=!1;let E=t[n]==="\\\\"?(n++,d(!0)):{type:"char",code:t[n++].codePointAt(0)};if(E.type==="char"&&t[n]==="-"&&n+1<t.length&&t[n+1]!=="]"){n+=1;let L=t[n]==="\\\\"?(n++,d(!0)):{type:"char",code:t[n++].codePointAt(0)};if(L.type!=="char"||L.code<E.code)throw o("bad character range");w.items.push({type:"range",from:E.code,to:L.code})}else w.items.push(E)}return n+=1,w}function m(A){let w={i:"caseless",a:"ascii",s:"dotall",m:"multiline",u:null},_={...A},E=!0;for(;;){let L=t[n++];if(L===":"||L===")"){if(L===")")throw o("flags for the whole pattern are given as an argument");return _}if(L==="-")E=!1;else if(L in w)w[L]&&(_[w[L]]=E);else throw o("unknown flag")}}function y(A){if(!a("?"))return{type:"group",kind:"capture",index:++i,body:$(A)};let w=t[n++];if(w===":")return{type:"group",kind:"plain",body:$(A)};if(w==="="||w==="!")return{type:"group",kind:w==="="?"ahead":"notAhead",body:$(A)};if(w==="<"){let _=t[n++];if(_!=="="&&_!=="!")throw o("unknown extension");return{type:"group",kind:_==="="?"behind":"notBehind",body:$(A)}}if(w==="P"){if(a("=")){let L={type:"same",group:f(u(")"))};return n-=1,L}l("<");let _=u(">"),E=++i;return r.set(_,E),{type:"group",kind:"capture",index:E,body:$(A)}}if(w==="("){let _={type:"if",group:f(u(")")),yes:N(A),no:[]};return a("|")&&(_.no=N(A)),_}if(w==="#")return u(")"),n-=1,{type:"group",kind:"plain",body:{type:"choice",branches:[[]]}};if(w===">")throw o("atomic groups are not supported");return n-=1,{type:"group",kind:"plain",body:$(m(A))}}function b(A){let w=n,_=0,E=1/0;if(a("*"))E=1/0;else if(a("+"))_=1;else if(a("?"))E=1;else if(a("{")){let W=c(),q=a(",")?c():W;if(!a("}")||W===""&&q==="")return n=w,null;_=W===""?0:Number(W),E=q===""?1/0:Number(q)}else return null;let L=a("?");if(!L&&t[n]==="+")throw o("possessive repeats are not supported");return{type:"repeat",node:A,least:_,most:E,lazy:L}}function N(A){let w=[];for(;n<t.length&&t[n]!=="|"&&t[n]!==")";){let _=t[n++],E;_==="("?(E=y(A),l(")")):_==="["?E=g(A):_==="."?E={type:"any",dotall:A.dotall}:_==="^"?E={type:"start",multiline:A.multiline}:_==="$"?E={type:"end",multiline:A.multiline}:_==="\\\\"?E=d(!1):E={type:"char",code:_.codePointAt(0)},(E.type==="char"||E.type==="category"||E.type==="boundary"||E.type==="same")&&(E.caseless=A.caseless,E.ascii=A.ascii);let L="*+?{".includes(t[n]||" ")?b(E):null;w.push(L||E)}return w}function $(A){let w=[N(A)];for(;a("|");)w.push(N(A));return{type:"choice",branches:w}}let O=$({caseless:!!(e&2),ascii:!!(e&256),dotall:!!(e&16),multiline:!!(e&8)});if(n<t.length)throw o("unbalanced parenthesis");return{tree:O,groups:i,names:r}}function fe(s){let e=String.fromCodePoint(s);return/^[A-Za-z0-9]$/.test(e)?e:`\\\\u{${s.toString(16)}}`}function Zs(s){let e="";for(let t=0;t<s.length;t++){let r=t;for(;r+1<s.length&&s[r+1]===s[r]+1;)r+=1;e+=r>t+1?`${fe(s[t])}-${fe(s[r])}`:fe(s[t])+(r>t?fe(s[r]):""),t=r}return e}function Ht(s,e){return s.type==="group"?s.kind==="capture"&&s.index===e||s.body.branches.some(t=>t.some(r=>Ht(r,e))):s.type==="repeat"?Ht(s.node,e):!1}function Bs(s,e){let t=Array.from({length:s.groups+1},()=>[]),r=new Map,n=e;t[0].push(0);let i=c=>jt[c.kind][c.ascii?1:0];function o(c){let f=[],d="",g=[],m=!1;for(let b of c.items)if(b.type==="category"){let N=jt[b.kind][c.ascii?1:0];b.negate?g.push(`[^${N}]`):d+=N}else if(!c.caseless)d+=b.type==="char"?fe(b.code):`${fe(b.from)}-${fe(b.to)}`;else{let N=b.type==="char"?b.code:b.from,$=b.type==="char"?b.code:b.to;for(let O=N;O<=$;O++)f.push(O),m=m||xt(O,c.ascii)}if(f.length&&(d+=Zs(m?Us(f,c.ascii):f.sort((b,N)=>b-N))),!g.length)return`[${c.negate?"^":""}${d}]`;let y=(d?[`[${d}]`]:[]).concat(g).join("|");return c.negate?`(?:(?!${y})[^])`:`(?:${y})`}function a(c){if(c.type==="char"){if(!c.caseless||!xt(c.code,c.ascii))return fe(c.code);let f=Us([c.code],c.ascii);return f.length===1?fe(f[0]):`[${Zs(f)}]`}if(c.type==="category")return`[${c.negate?"^":""}${i(c)}]`;if(c.type==="set")return o(c);if(c.type==="any")return c.dotall?"[^]":"[^\\\\n]";if(c.type==="start")return c.multiline?"(?<![^\\\\n])":"^";if(c.type==="end")return c.last?"$":c.multiline?"(?=\\\\n|$)":"(?=\\\\n?$)";if(c.type==="boundary"){let f=`[${jt.w[c.ascii?1:0]}]`;return c.negate?`(?:(?<=${f})(?=${f})|(?<!${f})(?!${f}))`:`(?:(?<=${f})(?!${f})|(?<!${f})(?=${f}))`}if(c.type==="same"){if(c.caseless)throw B("ValueError","a group repeated without regard to case is not supported");if(!r.has(c.group))throw B("ValueError",`group ${c.group} is repeated before it is closed`);return`(?:\\\\${r.get(c.group)})`}if(c.type==="repeat"){let f=a(c.node),d=["char","category","set","any","group"].includes(c.node.type)&&!/^\\(\\?<?[=!]/.test(f)?f:`(?:${f})`,g=c.most===1/0?"":String(c.most),m=c.least===0&&c.most===1/0?"*":c.least===1&&c.most===1/0?"+":c.least===0&&c.most===1?"?":c.least===c.most?`{${c.least}}`:`{${c.least},${g}}`;return d+m+(c.lazy?"?":"")}if(c.type==="group"){if(c.kind==="capture"){let d=++n;t[c.index].push(d);let g=u(c.body);return r.set(c.index,d),`(${g})`}return`${{plain:"(?:",ahead:"(?=",notAhead:"(?!",behind:"(?<=",notBehind:"(?<!"}[c.kind]}${u(c.body)})`}throw B("ValueError","a test for a group can only follow that group in the same sequence")}function l(c){let f=c.findIndex(_=>_.type==="if");if(f<0)return c.map(a).join("");let d=c[f],g=c.findIndex((_,E)=>E<f&&Ht(_,d.group));if(g<0)throw B("ValueError","a test for a group can only follow that group in the same sequence");let m=c[g],y=c.slice(0,g),b=c.slice(g+1,f),N=c.slice(f+1),$=m.type==="repeat"&&m.least===0&&m.most===1;if(!$&&!(m.type==="group"&&m.kind==="capture"&&m.index===d.group))throw B("ValueError","a test for a group needs that group to be optional or always present");if(!$)return l([...y,m,...b,...d.yes,...N]);let O=[m.node,...b,...d.yes,...N],A=[...b,...d.no,...N],w=m.lazy?[A,O]:[O,A];return`${l(y)}(?:${w.map(l).join("|")})`}function u(c){return c.branches.map(l).join("|")}let p=u(s.tree);return{source:e?`(?=([^]*))(?:${p})(?!\\\\1)`:p,map:t}}var Gt=class{constructor(e,t,r,n){this.re=e,this.regex=t,this.found=r,this.string=n,this.from=r.index,this.to=r.index+r[0].length,this.spans=null}place(e){let t=typeof e=="string"?this.re.names.get(e):e;if(t===void 0||!(t>=0&&t<=this.re.groups))throw B("IndexError","no such group");for(let r of this.regex.map[t])if(this.found[r]!==void 0)return r;return-1}value(e){let t=this.place(e);return t<0?null:this.found[t]}group(...e){return e.length===0?this.found[0]:e.length===1?this.value(e[0]):e.map(t=>this.value(t))}groups(e=null){let t=[];for(let r=1;r<=this.re.groups;r++)t.push(this.value(r)??e);return t}groupdict(e=null){let t={};for(let[r,n]of this.re.names)t[r]=this.value(n)??e;return t}span(e=0){if(e===0)return[this.from,this.to];let t=this.place(e);if(t<0)return[-1,-1];if(this.spans===null){let r=this.re.twin(this.regex);r.lastIndex=this.from,this.spans=r.exec(this.string).indices}return this.spans[t]}start(e=0){return this.span(e)[0]}end(e=0){return this.span(e)[1]}},gt=class{constructor(e,t=0){this.pattern=e,this.flags=t,this.parsed=xr(e,t),this.groups=this.parsed.groups,this.names=this.parsed.names;let{source:r,map:n}=Bs(this.parsed,0);this.source=r,this.map=n,this.made=new Map,this.twins=new Map}regex(e){if(!this.made.has(e)){let t;if(e==="search")t=new RegExp(this.source,"gu");else if(e==="match")t=new RegExp(this.source,"yu");else if(e==="full")t=new RegExp(`(?:${this.source})$`,"yu");else{let{source:r,map:n}=Bs(this.parsed,1);t=new RegExp(r,"yu"),t.map=n}t.map=t.map||this.map,this.made.set(e,t)}return this.made.get(e)}twin(e){return this.twins.has(e)||this.twins.set(e,new RegExp(e.source,"dyu")),this.twins.get(e)}run(e,t,r){let n=this.regex(e);n.lastIndex=r;let i=n.exec(t);return i===null?null:new Gt(this,n,i,t)}search(e,t=0){return this.run("search",e,t)}match(e,t=0){return this.run("match",e,t)}fullmatch(e){return this.run("full",e,0)}finditer(e){let t=[],r=0;for(;r<=e.length;){let n=this.run("search",e,r);if(n===null)break;if(t.push(n),r=n.to,n.to>n.from)continue;let i=this.run("advance",e,r);i!==null?(t.push(i),r=i.to):r+=Math.max(1,Q(e,r).length)}return t}findall(e){return this.finditer(e).map(t=>this.groups===0?t.group(0):this.groups===1?t.value(1)??"":t.groups(""))}sub(e,t){let r=this.finditer(t);if(!r.length)return t;let n=typeof e=="function"?e:Hr(e),i="",o=0;for(let a of r)i+=t.slice(o,a.from)+n(a),o=a.to;return i+t.slice(o)}split(e){let t=[],r=0;for(let n of this.finditer(e))t.push(e.slice(r,n.from),...n.groups()),r=n.to;return t.push(e.slice(r)),t}};function Hr(s){let e=[],t=/\\\\(?:g<([^>]*)>|([1-9][0-9]?)|([\\s\\S]))|([^\\\\]+)/g;for(let[,r,n,i,o]of s.matchAll(t))if(o!==void 0)e.push(o);else if(r!==void 0)e.push({group:/^[0-9]+$/.test(r)?Number(r):r});else if(n!==void 0)e.push({group:Number(n)});else if(i in pt)e.push(String.fromCodePoint(pt[i]));else if(i==="\\\\")e.push("\\\\");else{if(/^[A-Za-z0-9]$/.test(i))throw B("ValueError",`bad escape \\\\${i}`);e.push("\\\\"+i)}return r=>e.map(n=>typeof n=="string"?n:r.value(n.group)??"").join("")}var ft=new Map;function T(s,e=0){if(s instanceof gt)return s;let t=e+":"+s,r=ft.get(t);return r===void 0&&(ft.size>=2e3&&ft.clear(),r=new gt(s,e),ft.set(t,r)),r}var J=(s,e,t=0)=>T(s,t).search(e),j=(s,e,t=0)=>T(s,t).match(e),Ke=(s,e,t=0)=>T(s,t).fullmatch(e);var ie=(s,e,t=0)=>T(s,t).findall(e),M=(s,e,t,r=0)=>T(s,r).sub(e,t),Ks=(s,e,t=0)=>T(s,t).split(e);function qt(s){return s.replace(/[()[\\]{}?*+\\-|^$\\\\.&~# \\t\\n\\r\\v\\f]/g,"\\\\$&")}var h=String.raw,Y=(s,e={})=>({text:s,attach:!1,raw:"",spell:!1,phones:null,...e}),Js=s=>({mark:s}),Ne=s=>s.mark!==void 0,le=_e(57344),te=_e(57345),wt=_e(57347),Qs=57600,Ce=P("zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen"),Vr=P("twenty thirty forty fifty sixty seventy eighty ninety"),Xt=["thousand","million","billion","trillion","quadrillion","quintillion"],Yr=new Map([["one","first"],["two","second"],["three","third"],["five","fifth"],["eight","eighth"],["nine","ninth"],["twelve","twelfth"]]),Oe=P("January February March April May June July August September October November December"),bt=new Map(Oe.map((s,e)=>[s.toLowerCase().slice(0,3),e+1])),ze=Oe.join("|")+"|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept|Sep|Oct|Nov|Dec",qr=new Map([["mon","Monday"],["tue","Tuesday"],["wed","Wednesday"],["thu","Thursday"],["fri","Friday"],["sat","Saturday"],["sun","Sunday"]]),en="Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|Thurs|Thur|Tues|Mon|Tue|Wed|Thu|Fri|Sat|Sun",Ie=new Map([["$",["dollar","dollars","cent","cents"]],["\\xA3",["pound","pounds","penny","pence"]],["\\u20AC",["euro","euros","cent","cents"]],["\\xA5",["yen","yen","",""]],["\\u20B9",["rupee","rupees","paisa","paise"]]]);for(let[s,e]of[["USD",Ie.get("$")],["EUR",Ie.get("\\u20AC")],["GBP",Ie.get("\\xA3")],["JPY",Ie.get("\\xA5")],["INR",Ie.get("\\u20B9")],["CHF",["Swiss franc","Swiss francs","centime","centimes"]],["CAD",["Canadian dollar","Canadian dollars","cent","cents"]],["AUD",["Australian dollar","Australian dollars","cent","cents"]],["CNY",["yuan","yuan","",""]]])Ie.set(s,e);var os="USD|EUR|GBP|JPY|INR|CHF|CAD|AUD|CNY",Xr=new Map([["k","thousand"],["m","million"],["b","billion"],["bn","billion"],["t","trillion"]]),Kr=new Map([[2,["half","halves"]],[4,["quarter","quarters"]]]),Kt=new Map([["&","and"],["@","at"],["+","plus"],["=","equals"],["%","percent"],["\\xD7","times"],["\\xF7","divided by"],["\\xB1","plus or minus"],["\\xA9","copyright"],["\\xA7","section"],["\\xB0","degrees"],["\\u2265","greater than or equal to"],["\\u2264","less than or equal to"],["\\u2260","not equal to"],["\\u2248","approximately"],["\\u221E","infinity"],["\\u221A","square root of"],["\\u03C0","pi"]]),Jr=new Map([[">=","greater than or equal to"],["<=","less than or equal to"],["!=","not equal to"]]),tn=new Set(P("US IT AI ID UN EU UK LA AD BC AM PM OS PE PA MA LED SAT RIP ER")),Qr=new Set(P("sh shh ss zz hm hmm mm tsk psst pfft hmph psh pssh")),x=_e(57350),eo=T(h`(?P<gap>[ \\t]?)(?P<sign>>=|<=|!=|[<>\u2265\u2264\u2260])(?P=gap)`),to=T(h`(?:(?<![\\w.,])\\d[\\d.,]*%?|(?<![\\w\'\u2019.-])[A-Za-z]|[)\\]])$`),so=T(h`(?:[-+]?[$\xA3\u20AC\xA5\u20B9]?\\d[\\d.,]*%?(?!\\w)|\\.\\d|[A-Za-z](?![\\w\'\u2019])|[(\\[])`),no=new Set(P("if elif while when whenever where whether that because since as and or but so then think thinks thought know knows say says said suppose assume means implies hence thus therefore although though unless until once else also clearly obviously indeed here now again first next finally similarly otherwise however moreover")),sn=h`[<>+*/^\u2264\u2265\u2260\u2248\xD7\xF7\xB1]`,nn=h` [<>+*\u2264\u2265\u2260\u2248\xD7\xF7\xB1] `,rn=h`(?![\\w\'\u2019-]|\\s+(?!(?:and|or|then|if|when|where|while|for|is|are|was|but|so|in|to)\\b)[A-Za-z])`,ro=[h`(?<![\\w\'\u2019.-])(?P<letter>[Aakur])(?=`+x+h`?\\s?[<>!=]?=)`,h`[<>!=]?=\\s?(?P<letter>[Aakur])`+rn,h`(?<![\\w\'\u2019.-])(?P<letter>[Aakur])(?=`+x+h`?`+sn+h`(?:[\\w($]|\\.\\d))`,h`(?<=[\\w)`+x+h`]`+sn+h`)(?<![Ww]/)(?P<letter>[Aakur])(?![\\w\'\u2019-])`,h`(?<![\\w\'\u2019.-])(?P<letter>[Aakur])(?=`+x+h`?`+nn+h`(?:[A-Za-z]|\\d[\\d.,]*)(?![\\w\'\u2019]))`,h`(?<![\\w\'\u2019.])(?:[A-Za-z]|\\d[\\d.,]*)`+x+h`?`+nn+h`(?P<letter>[Aakur])`+rn,h`(?<=\\()(?P<letter>[Aakur])(?=\\)|, )`,h`(?<=, )(?P<letter>[Aakur])(?=\\))`,h`(?:(?<=\\s)|^)(?P<letter>[akur])(?=\\)\\s)`].map(s=>T(s)),oo=T(h`(?<![\\w)`+te+x+h`])<[A-Za-z0-9/!?][^<>(){}+*;|\\n]*>`+h`|(?<=[\\w`+te+x+h`])<[^<>(){}+*;|\\n]{1,80}>(?![\\w$])`+h`|</?[A-Za-z][\\w-]+/?>`),on=_e(57349);function Jt(s){for(;s.includes("<")&&s.includes(">");){let e=oo.sub(t=>on+t.group(0).slice(1,-1)+on,s);if(e===s)break;s=e}return s}var io=T(h`(?<=[\\w)`+te+x+h`])[<>](?=[\\w(`+le+h`]|\\.\\d| minus \\d)`),ao=T(h`(?<![\\w.,])\\d[\\d.,]*%?$`),lo=T(h`(?:\\d[\\d.,]*%?(?!\\w)|\\.\\d| minus \\d)`),uo=T(h`(?:(?<![\\w\'\u2019.])[A-Za-z]|[)`+te+h`])$`),co=T(h`(?:[A-Za-z](?![\\w\'\u2019])|[(`+le+h`])`),yt=new Set(P("the he she it i we they this that there but and in on at a an if when what why how who my our you then so now after before however")),ho=new Set(P("in since by from until till before after during around circa of year early late mid summer winter spring fall autumn class")),fo=new Set(P("war chapter part book volume act scene section phase type class level stage title article appendix world")),po=new Set(P("plan vitamin grade type option class section part team group exhibit appendix point model series hepatitis level")),an=new Map([["II",2],["III",3],["IV",4],["VI",6],["VII",7],["VIII",8],["IX",9],["XI",11],["XII",12],["XIII",13],["XIV",14],["XV",15],["XVI",16],["XVIII",18],["XX",20]]),go=new Set(["\'em","\'tis","\'twas","\'til","\'cause","\'bout","\'round","\'n"]),mo=T("[\\u{1F000}-\\u{1FAFF}\\u2600-\\u27BF\\u{1F1E6}-\\u{1F1FF}\\u2190-\\u21FF\\u2B00-\\u2BFF\\uFE0F\\u200D\\u20E3]+"),wo=T(h`(?<![A-Za-z0-9])(?:[:;=][\'^-]?[DPpOo3|/\\\\*\\]\\[}{><]+|[)(\\]\\[][-^\']?[:;=]|<3+|</3|\\^_?\\^|-_-|[oO]_[oO]|>_<|T_T|\\\\o/|:\'[()])(?![A-Za-z0-9])`+h`|[:;][\'^-]?[)(]+`+h`|(?<![A-Za-z0-9)])=[\'^-]?[)(]+|=[\'^-]?[)(]+(?![A-Za-z0-9(.$-])`+h`|(?<=[A-Za-z]{2})<3+(?![.,]?\\d)`),Qt=new Set(P("call dial ring phone telephone tel mobile cell fax hotline text sms whatsapp")),bo=new Set(P("to on at or us me him her them back")),yo=new Set(P("code pin extension ext passcode password zip postcode cvv cvc otp")),Ao=new Set(P("number id reference ref serial account tracking booking confirmation")),_o=new Set(P("order ticket invoice case claim policy receipt transaction parcel shipment container payment reservation membership customer batch lot item job issue bug request")),Eo=new Set(P("is was are were ends ending in with starts starting begins beginning")),So=new Set(P("is was has does goes ships arrives departs leaves shows needs blocks remains includes contains says reads starts ends closes opens runs takes comes this his its us as yes plus minus less")),$o=new Set(P("ref reference serial account order invoice tracking part model phone tel fax id room flight case ticket policy licence license booking customer vat tax reg registration")),Mo=new Set(P("on dated due until till by since from before after for shipped delivered arriving arrives arrive arrived expires expired ends ending starts starting begins beginning monday tuesday wednesday thursday friday saturday sunday mon tue tues wed thu thur thurs fri sat sun")),vo=new Set([2,3,4,5,6,8,10,16,32,64,100]),ln=new Set(P("ratio ratios scale odds aspect mix split proportion")),un=new Set(P("lasted took duration runtime recording video clip track lap pace length long")),No=new Set(P("window slot open opens opening hours shift session served service available booked appointment delivery arrive arrives arriving")),cn=new Set(P("IN ON AT TO OF BY OR IS AS IF NO SO WE HE MY ME DO GO UP AN AM PM BE IT US THE AND FOR BUT NOT ALL")),Io=new Set(P("my to in on of go up no do me we us it is at by be so or an as if he hi ok")),Oo="ET|CT|MT|PT|EST|EDT|CST|CDT|MST|MDT|PST|PDT|GMT|UTC|BST|CET|CEST|IST|AEST|AEDT|JST",hn="XXXL|XXL|XXS|XL|XS|S|M|L",Co="mm|cm|km|m|ft|in|inch|inches|feet|foot|metres?|meters?|yards?|yd|px|pixels?",To="version|ver|release|firmware|patch|kernel|build|python|node|nodejs|ios|ipados|macos|watchos|tvos|android|chrome|firefox|safari|java|php|ruby|rust|swift|kotlin|golang|django|rails|react|angular|vue|docker|kubernetes|ubuntu|debian|fedora|windows|linux|postgres|postgresql|mysql|redis|numpy|pytorch|tensorflow|cuda|xcode|gcc|clang|unity|minecraft|typescript|bluetooth|usb|hdmi|opengl|vulkan|directx|upgrade[ds]?|update[ds]?|downgrade[ds]?",Lo=new Map([[".","dot"],["/","slash"],["@","at"],["-","dash"],["_","underscore"],[":","colon"],["=","equals"],["&","and"],["+","plus"]]),fn=h`(?:\\s?([AaPp])\\.[Mm]\\.?|\\s?([AaPp])[Mm]\\b)`,ko=h`(?P<whole>\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.(?P<fraction>\\d+))?`,Po=T(h`(?:(?<![\\w.])(?P<minus>-)\\s?)?(?P<symbol>[$\xA3\u20AC\xA5\u20B9]|(?<![A-Za-z])(?:`+os+h`)(?![A-Za-z]))\\s?`+h`(?P<inner>-)?`+ko+h`(?:\\s?(?P<scale>thousand|million|billion|trillion|bn|[kKmMbB])(?![A-Za-z]))?`),is=h`[$\xA3\u20AC\xA5\u20B9](?![\\w$\xA3\u20AC\xA5\u20B9])|(?:`+os+h`)(?![A-Za-z])`,Ro=T(h`(?:(?<![\\w.])(?P<minus>-)\\s?)?(?<![\\w.,^])`+h`(?P<whole>\\d{1,3}(?:,\\d{3})+|[1-9]\\d{0,2}(?: \\d{3})+|\\d+)(?:\\.(?P<fraction>\\d+))?`+h`\\s?(?P<symbol>`+is+h`)`),Wo=T(h`(?<![\\w.,-])(\\d[\\d,]*(?:\\.\\d+)?)-(?=\\d[\\d,]*(?:\\.\\d+)?\\s?(?:`+is+h`))`),zo=T(h`(?<![\\w.,])([1-9]\\d{0,2}(?:\\.\\d{3})+),(\\d{1,2})(?!\\d|[.,]\\d)`),Fo=T(h`((?:[$\xA3\u20AC\xA5\u20B9]|(?<![A-Za-z])(?:`+os+h`))\\s?-?\\d+),(\\d{1,2})(?!\\d|[.,]\\d)`),Do=T(h`(?<![\\w.,])(\\d+),(\\d{1,2})(?=\\s?(?:%|`+is+h`))`),Uo=_e(57348),Zo=T(h`(?<![\\w$])(?<!\\d\\s)\\$(?:(?=[^\\s\\d$.,;:!?)])[^$\\n]{0,80}`+h`|(?=\\d)[^$\\n]{0,80}[=^_\\\\{}+*/<>][^$\\n]{0,80}`+h`|(?=\\s)[^$\\n]{0,80}[=^_\\\\{}+*<>][^$\\n]{0,80})\\d\\s?\\$(?![\\w$])`),Bo=T(h`(?<![\\d.,/])(?:(\\d+)\\s?)?([\xBD\u2153\u2154\xBC\xBE\u2155\u2156\u2157\u2158\u2159\u215A\u2150\u215B\u215C\u215D\u215E\u2151\u2152])`),jo=T(h`(?P<url>(?:https?://|www\\.)[^\\s<>\\"\']+)`+h`|(?P<mail>[\\w.+-]+@[\\w-]+(?:\\.[\\w-]+)+)`+h`|(?P<file>(?<![\\w@./-])(?P<folder>/?(?:[\\w~-]+/)+)?(?P<stem>[\\w-]+(?:\\.[\\w-]+)*)\\.(?P<ending>[A-Za-z][A-Za-z0-9]{0,9})`+h`(?![\\w-])(?P<path>/[^\\s<>\\"\']*)?)`),xo=T(h`\\b(`+en+"|"+ze+h`)\\b(\\.?)\\s?[-\u2013]\\s?(`+en+"|"+ze+h`)\\b(\\.?)`),Ho=T(h`(?<![\\d:.,])(\\d{1,3}):(\\d{1,3}(?:,\\d{3})+|\\d+)(?![\\d:]|[.,]\\d)`),Go=T(h`(?<![\\w.,/-])(#)?([A-Za-z0-9]+(?:-[A-Za-z0-9]+)+)(?![\\w-]|[.,]\\d)`),Vo=T(h`(?<![\\w.,/-])(\\d+(?:/\\d+){2,})(?![\\w/]|[.,]\\d)`),Yo=T(h`(?<![\\w.,:/#+-])(?P<plus>\\+)?(?:(?P<lead>[A-Z]{2}) )?`+h`(?P<core>[A-Z0-9]*\\d[A-Z0-9]*(?: [A-Z0-9]*\\d[A-Z0-9]*)+)`+h`(?(lead)(?: (?P<trail>[A-Z]{2})(?![\\w]))?)`+h`(?![\\w]|[.,:/-]\\d|\\s?[%\xB0])`),qo=T(h`(?<![\\w\'.])(?=[A-Za-z0-9]*[A-Za-z])(?=[A-Za-z0-9]*\\d)[A-Za-z0-9]+(?![\\w\']|\\.\\d)`),mn=new Map([["r\\xE9sum\\xE9","R EH1 Z AH0 M EY2"],["resum\\xE9","R EH1 Z AH0 M EY2"],["expos\\xE9","EH2 K S P OW0 Z EY1"],["ros\\xE9","R OW0 Z EY1"],["p\\xE2t\\xE9","P AA0 T EY1"],["mat\\xE9","M AA1 T EY2"],["sak\\xE9","S AA1 K EY2"],["lam\\xE9","L AA0 M EY1"]]),Xo=T(h`\\b(`+[...mn.keys()].join("|")+h`)(s?)\\b`,2),pn=new Map([["\\xDF","ss"],["\\xE6","ae"],["\\xC6","Ae"],["\\u0153","oe"],["\\u0152","Oe"],["\\xF8","o"],["\\xD8","O"],["\\u0111","d"],["\\u0142","l"],["\\u0141","L"]]);function Ko(s){if(Ve(s)||!Ae(s))return s;if(pn.has(s))return pn.get(s);let e=oe(s.normalize("NFKD")).filter(t=>!Xs(t)).join("");return Ve(e)&&Ae(e)?e:s}function C(s){if(s<0)return"minus "+C(-s);if(s<20)return Ce[s];if(s<100){let[r,n]=qe(s,10);return Vr[r-2]+(n?" "+Ce[n]:"")}if(s<1e3){let[r,n]=qe(s,100);return Ce[r]+" hundred"+(n?" "+C(n):"")}let e=BigInt(s);if(e>=1000n**BigInt(Xt.length+1))return H(String(e));let t=[];for(let r=Xt.length;r>0;r--){let n=Number(e/1000n**BigInt(r));e%=1000n**BigInt(r),n&&t.push(C(n)+" "+Xt[r-1])}return e&&t.push(C(Number(e))),t.join(" ")}function ae(s){let e=C(s).split(" "),t=e[e.length-1];return e[e.length-1]=Yr.get(t)||(t.endsWith("y")?t.slice(0,-1)+"ieth":t+"th"),e.join(" ")}function H(s,e="zero"){return oe(s).filter(ee).map(t=>t==="0"?e:Ce[S(t)]).join(" ")}function Se(s){if(!(1e3<=s&&s<=2999))return C(s);let[e,t]=qe(s,100);return t===0?e%10===0?C(s):C(e)+" hundred":e===20&&t<10?"two thousand "+Ce[t]:C(e)+(t<10?" oh "+Ce[t]:" "+C(t))}function dn(s){let[e,t]=qe(s,100);return!(100<=s&&s<=9999)||t===0&&(e<10||e%10===0)?C(s):t===0?C(e)+" hundred":C(e)+(t<10?" oh "+Ce[t]:" "+C(t))}function U(s){let[e,,t]=Vs(s.replaceAll(",",""),".");return t?(e?C(S(e)):"")+" point "+H(t):v(e)>1&&e.startsWith("0")||v(e)>18?H(e):C(S(e))}function gn(s,e,t){let r=[[s,"hour"],[e,"minute"],[t,"second"]].filter(([n])=>n).map(([n,i])=>`${C(n)} ${n===1?i:i+"s"}`);return r.length<2?r.length?r[0]:"zero seconds":r.slice(0,-1).join(", ")+" and "+r[r.length-1]}function Jo(s){let[e,,t]=Ys(s," ");return t=t.endsWith("y")?t.slice(0,-1)+"ies":t+"s",(e?e+" ":"")+t}function es(s,e,t=!1){let[r,n]=Kr.get(e)||[ae(e),ae(e)+"s"];return s!==1?`${C(s)} ${n}`:(t?"aeiou".includes(r[0])?"an ":"a ":"one ")+r}function Qo(s){return v(s)>2?H(s):U(s)}function ts(s){return s.startsWith("0")?H(s,"oh"):C(S(s))}function ss(s){if(s.startsWith("0"))return!1;let e=oe(s).slice(1);return v(s)<=2||e.length>0&&e.every(t=>t==="0")}function D(s){return`${le}${s}${te}`}function Je(s,e,t=4){let r=Ks(h`[.!?;\u2026]\\s|[()\\"]`,Vt(s.slice(0,e),80)).at(-1);return ie(h`[A-Za-z]+`,r).map(n=>n.toLowerCase()).slice(-t)}function ns(s,e){let t=Je(s,e);if(!t.length)return null;if(Qt.has(t.at(-1))||bo.has(t.at(-1))&&t.slice(-3,-1).some(n=>Qt.has(n)))return"phone";let r=t.length-1;for(;r>0&&Eo.has(t[r]);)r-=1;for(let[n,i]of[["phone",Qt],["pin",yo],["strong",Ao],["weak",_o]])if(i.has(t[r]))return n;return t.at(-1)==="enter"?"enter":null}function rs(s){return Ke(h`\\d+,\\d{1,2}`,s)?s.replaceAll(",","."):s}function ei(s){return v(s)<=2&&!(v(s)===2&&s[0]==="0")?C(S(s)):v(s)===4&&1900<=S(s)&&S(s)<=2099?Se(S(s)):H(s)}var At=class s{constructor(e=null){this.isWord=e||(()=>!0),this.abbreviations=new Map(re("abbreviations.txt").map(([,a])=>[a[0],[a[1],a[2]]]));let t=[...this.abbreviations.keys(),"st","dr"].filter(a=>v(a)===2),r=[...new Set(t.flatMap(a=>[a[0].toUpperCase()+a.slice(1).toLowerCase(),a.toUpperCase()]))].sort(Yt).join("|"),n=h`(?:[A-Za-z]|(?!(?:`+r+h`)\\.)[A-Z][A-Za-z])\\.`,i=h`(?:(?:(?<=[a-z]\\.)[a-z]|(?<=[A-Z]\\.)[A-Z])(?![A-Za-z\\d]))`;this._dottedForm=T(h`\\b(?:(?:`+n+h`){2,}`+i+h`?`+h`|(?:[A-Z]|(?!(?:`+r+h`)\\.)[B-DF-HJ-NP-TV-Z][b-df-hj-np-tv-z])\\.[A-Z](?![A-Za-z\\d])`+h`|(?:[Ee]\\.[Gg]|[Ii]\\.[Ee])(?![A-Za-z\\d]))`),this.units=new Map,this.exactUnits=new Map;for(let[,a]of re("units.txt"))a.length>3&&a[3]==="exact"?this.exactUnits.set(a[0],[a[1],a[2]]):this.units.set(a[0].toLowerCase(),[a[1],a[2]]);this.chat=new Map,this.replies=new Set;for(let[a,l]of re("chat.txt")){if(l.length>2&&!(l.length===3&&l[2]==="alone"))throw B("ValueError",`chat.txt line ${a}: after the words to say there can only be "alone"`);this.chat.set(l[0],l.length>1?l[1]:"-"),l.length>2&&this.replies.add(l[0])}this.endings=ht("endings.txt");let o=[...new Set([...this.units.keys(),...this.exactUnits.keys()].map(qt))].sort((a,l)=>v(l)-v(a)||Yt(a,l));this._unitNames=o.join("|"),this._unit=T(h`(?<![\\w.])(\\d(?:[\\d,]*\\d)?(?:\\.\\d+)?)(?:[-\u2013](\\d(?:[\\d,]*\\d)?(?:\\.\\d+)?))?\\s?(`+this._unitNames+h`)(?![A-Za-z])(\\.(?=\\s+(?-i:[a-z])))?`,2),this._area=T(h`(?<![\\w.])(\\d[\\d,]*(?:\\.\\d+)?)\\s?(km|cm|mm|m|ft|mi|yd|in)([\xB2\xB3])`),this._areaPlain=T(h`(?<![\\w.])(\\d[\\d,]*(?:\\.\\d+)?)\\s?(km|cm|mm|m|ft)([23])(?![\\w])`),this.inline=[],this.dayFirst=!1,this.dated=!1}_amount(e,t,r,n){let[i,o,a,l]=Ie.get(e);if(n)return n=Xr.get(n.toLowerCase())||n.toLowerCase(),`${U(t+(r?"."+r:""))} ${n} ${o}`;if(r&&(v(r)>2||!a))return`${U(t+"."+r)} ${o}`;let u=S(t),p=S(qs(r||"0",2,"0")),c=[];return(u||!p)&&c.push(`${C(u)} ${u===1?i:o}`),p&&a&&c.push(`${C(p)} ${p===1?a:l}`),c.join(" and ")}static _continental(e){let t=e.group(1).split(".");return t.length===4&&t.every(r=>S(r)<=255)?e.group(0):t.join(",")+"."+e.group(2)}_money(e){let t=e.groupdict(),r=t.whole.replaceAll(",","").replaceAll(" ",""),n=this._amount(t.symbol,r,t.fraction,t.scale);return(t.minus||t.inner?" minus ":" ")+n+" "}static _halfDay(e,t,r){if(!(t||r))return"";let n=Xe(e.string.slice(e.end())),i=j(h`[A-Za-z\']+`,n),o=!!t&&e.group(0).endsWith(".")&&(!n||F(Q(n,0))&&i!==null&&yt.has(i.group(0).toLowerCase()));return`${le}${(t||r).toUpperCase()}M${te}${o?" .":""} `}_time(e){let t=S(e.group(1)),r=S(e.group(2)),n=e.group(3),i=e.group(4)||e.group(5),o=Je(e.string,e.start(),3);if(n!==null&&!i&&!(o.length&&o.at(-1)==="at"))return` ${gn(t,r,S(n))} `;if(t>24&&n===null&&!i){let l=j(h`\\s*([A-Za-z]+)`,e.string.slice(e.end()));return o.some(u=>un.has(u))||l&&un.has(l.group(1).toLowerCase())?` ${gn(0,t,r)} `:` ${C(t)} ${r<10?"oh ":""}${C(r)} `}if(t>24)return e.group(0);let a=C(t);return r===0?i||(t===0?a="midnight":t>12?a+=" hundred":a+=" o\'clock"):a+=(r<10?" oh ":" ")+C(r),n&&(a+=" and "+C(S(n))+(S(n)===1?" second":" seconds")),` ${a} `+s._halfDay(e,e.group(4),e.group(5))}_dotTimes(e){let t=e.string.slice(e.end());return S(e.group(1))>23||S(e.group(4))>23||!Je(e.string,e.start()).some(r=>No.has(r))||j(h`\\s?(?:%|percent|million|billion|`+this._unitNames+h`)(?![A-Za-z])`,t,2)?e.group(0):`${e.group(1)}:${e.group(2)}${e.group(3)}${e.group(4)}:${e.group(5)}`}_ratio(e){let t=e.group(1),r=e.group(2);if(v(t)<=2&&v(r)===2&&"012345".includes(r[0])){let n=j(h`\\s*([A-Za-z]+)`,e.string.slice(e.end()));if(!(Je(e.string,e.start(),3).some(i=>ln.has(i))||n&&ln.has(n.group(1).toLowerCase())))return e.group(0)}return` ${U(t)} to ${U(r)} `}_date(e,t,r=null,n=!1){if(!(1<=e&&e<=12)||!(1<=t&&t<=31))return null;let i=n?`the ${ae(t)} of ${Oe[e-1]}`:`${Oe[e-1]} ${ae(t)}`;return r&&(i+=" "+(v(r)===4?Se(S(r)):(S(r)<10?"oh ":"")+C(S(r)))),` ${i} `}_slashDate(e){let t=S(e.group(1)),r=S(e.group(2));return(t>12&&12>=r||this.dayFirst&&r<=12)&&([t,r]=[r,t]),this._date(t,r,e.group(3))||e.group(0)}_dotDate(e){let t=S(e.group(1)),r=S(e.group(2));return r>12&&12>=t&&([t,r]=[r,t]),this._date(r,t,e.group(3))||e.group(0)}_dayMonth(e){let t=e.group(2),r=this._date(bt.get(t.toLowerCase().slice(0,3)),S(e.group(1)),e.group(4),!0);return r===null?e.group(0):r+(e.group(3)&&Oe.includes(t)?". ":"")}_daysOfMonth(e){let t=Ae(Q(e.group(1),0)),[r,n,i]=t?[e.group(1),e.group(2),e.group(3)]:[e.group(3),e.group(1),e.group(2)];if(n=S(n),i=S(i),!(1<=n&&n<=31&&1<=i&&i<=31))return e.group(0);let o=Oe[bt.get(r.toLowerCase().slice(0,3))-1];return` ${t?`${o} ${ae(n)} to ${ae(i)}`:`the ${ae(n)} to the ${ae(i)} of ${o}`}${e.group(4)?" "+Se(S(e.group(4))):""} `}_dayRange(e){let t=[];for(let o of[e.group(1),e.group(3)]){let a=o.toLowerCase();t.push(this.abbreviations.has(a)?this.abbreviations.get(a)[1]:qr.get(a)??o)}let r=Xe(e.string.slice(e.end())),n=j(h`[A-Za-z\']+`,r),i=!!e.group(4)&&(!r||F(Q(r,0))&&n!==null&&yt.has(n.group(0).toLowerCase()));return`${t[0]} to ${t[1]}${i?" .":""}`}_shortDate(e){let t=e.group(1),r=e.group(2);if(v(t)>2||v(r)>2)return null;let n=S(t),i=S(r),o=Je(e.string,e.start());if(1<=n&&n<=12&&20<=i&&i<=49&&o.includes("card"))return` ${Oe[n-1]} ${Se(2e3+i)} `;let a=o.length?o.at(-1):"",l=n<i&&vo.has(i);return v(t)===2&&t[0]==="0"||v(r)===2&&r[0]==="0"||12<n&&n<=31&&i<=12&&!(n===24&&i===7)||Mo.has(a)&&(!l||a==="on")||this.dated&&!l&&n!==i?((n>12||this.dayFirst&&i<=12)&&([n,i]=[i,n]),this._date(n,i)):null}_fraction(e){let t=this._shortDate(e);if(t)return t;let r=S(e.group(1)),n=S(e.group(2));return r===24&&n===7||r===n?` ${C(r)} ${C(n)} `:!(0<r&&r<100)||!(1<n&&n<=100)?` ${C(r)} over ${C(n)} `:` ${es(r,n)} `}_mixedFraction(e){let t=S(e.group(2)),r=S(e.group(3));return 0<t&&t<r?` ${U(e.group(1))} and ${es(t,r,!0)} `:e.group(0)}_vulgar(e){let[t,r]=e.group(2).normalize("NFKC").split("\\u2044").map(n=>S(n));return e.group(1)===null?` ${t}/${r} `:` ${C(S(e.group(1)))} and ${es(t,r,!0)} `}_phone(e){return" "+e.groups().filter(r=>r).map(r=>r==="800"?"eight hundred":H(r,"oh")).join(", ")+" "}_measure(e){let t=e.group(3),r=this.exactUnits.get(t)||this.units.get(t.toLowerCase());if(r===void 0||v(t)===1&&["-","\'","/"].includes(Q(e.string,e.end(3)))||t==="p"&&Ge(ye(e.string,e.end(3)-1))&&j(h`\\.\\s?\\d`,e.string.slice(e.end(3))))return e.group(0);let[n,i]=r,o=rs(e.group(1)),a=e.group(2)&&rs(e.group(2));return a?` ${U(o)} to ${U(a)} ${i} `:` ${U(o)} ${["1","1.0"].includes(o)?n:i} `}_square(e){let t=e.group(2),r=new Map([["in",["inch","inches"]]]).get(t)||this.exactUnits.get(t)||this.units.get(t);if(r===void 0)throw B("KeyError",t);let[n,i]=r,o="\\xB22".includes(e.group(3))?"square":"cubic",a=rs(e.group(1));return` ${U(a)} ${o} ${["1","1.0"].includes(a)?n:i} `}_counted(e,t){let r=j(h`\\s*([A-Za-z]+)`,e.slice(t));if(!r)return!1;let n=r.group(1).toLowerCase();return["people","men","women","children","feet","miles"].includes(n)?!0:n.length>3&&n.endsWith("s")&&!n.endsWith("ss")&&!So.has(n)&&this.isWord(n.slice(0,-1))}_number(e,t){let r=e.group(0),n=r.replaceAll(",","");if(!n.includes(".")&&!r.includes(",")&&!n.startsWith("0")&&v(n)>2){let i=ns(t,e.start()),o=new Map([["phone",3],["pin",3],["strong",4],["enter",4],["weak",5]]).get(i)??7;if(v(n)>=o&&!(i===null&&n.endsWith("000"))&&!(i==="enter"&&v(n)===4&&1900<=S(n)&&S(n)<=2099)&&!([null,"phone","weak"].includes(i)&&this._counted(t,e.end())))return` ${H(n,i==="phone"?"oh":"zero")} `}if(!n.includes(".")&&!r.includes(",")&&v(n)===4&&!n.startsWith("0")){let i=S(n),o=ie(h`[A-Za-z]+`,Vt(t.slice(0,e.start()),24)),a=j(h`\\s*([A-Za-z]+)`,t.slice(e.end())),l=!!a&&J(h`(?:[^s]s|people|men|women|children|feet|miles)$`,a.group(1).toLowerCase())!==null,u=!!o.length&&(ho.has(o.at(-1).toLowerCase())||bt.has(o.at(-1).toLowerCase().slice(0,3))),p=J(h`(?<![A-Za-z])([A-Z]{2,5}) $`,t.slice(0,e.start()));if(p&&!cn.has(p.group(1))&&!l)return` ${dn(i)} `;if(1100<=i&&i<=1999||2e3<=i&&i<=2099&&(u||!l))return` ${Se(i)} `}return` ${U(r)} `}_readsAsWord(e){let t=e.toLowerCase();return t.length<3||!this.isWord(t)?!1:t.length>3||["s","es","ed","ing"].some(r=>this.isWord(t+r))}static _alnum(e,t="zero"){return ie(h`[A-Za-z]+|\\d+`,e).map(r=>ee(r)?H(r,t):D(r)).join(" ")}static _digitGroups(e,t="zero"){return e.every(r=>ss(r)&&v(r)<=2)?e.map(r=>C(S(r))).join(" , "):e.map(r=>H(r,t)).join(" , ")}_codeWords(e,t){let r=e.join("-");if(!oe(r).some(o=>ee(o)))return null;let n=e.map(o=>ee(o)?"d":oe(o).some(a=>ee(a))?"m":F(o)?"u":"l");if(n.every(o=>o==="d")){if(e.length===2){let o=e.every(a=>v(a)===4&&1e3<=S(a)&&S(a)<=2100);if(!(t.group(1)||e.some(a=>v(a)>1&&a[0]==="0")||Math.min(...e.map(a=>v(a)))>=4&&!o||["strong","pin"].includes(ns(t.string,t.start()))))return null}return s._digitGroups(e)}if(e.length===2&&n[1]==="d"&&"ul".includes(n[0])){let[o,a]=e;return n[0]==="l"&&v(o)>1||this._readsAsWord(o)?null:ss(a)?`${D(o)} ${C(S(a))}`:`${D(o)} , ${H(a)}`}if(e.length===2&&n[0]==="d"&&(n[1]==="l"||v(e[1])===1||Ke(h`\\d+[A-Za-z]+`,e[1]))||e.some((o,a)=>n[a]==="l"&&v(o)>2||n[a]==="m"&&Ke(h`\\d+(?:s|st|nd|rd|th)`,o))||!oe(r).some(o=>F(o))&&(n.includes("l")||n.some(o=>o==="m")))return null;let i=[];return e.forEach((o,a)=>{let l=n[a];l==="d"?i.push(H(o)):l==="m"?i.push(s._alnum(o)):v(o)>3&&this.isWord(o.toLowerCase())?i.push(o):i.push(v(o)<=5?D(o):o)}),i.join(" , ")}_code(e){let t=this._codeWords(e.group(2).split("-"),e);return t===null?e.group(0):(e.group(1)?" number ":" ")+t+" "}_grouped(e){let t=e.string,r=e.group("plus"),n=e.group("lead"),i=e.group("trail"),o=e.group("core").split(" "),a="",l="";cn.has(n)&&([a,l,n,i]=[n+" ",i?" "+i:"",null,null]);let u=ns(t,e.start()),p=o.every(d=>ee(d));if(p&&!r&&!n){let d=t.slice(e.end()),g=this._counted(t,e.end())||j(h`\\s?(?:`+this._unitNames+h`)(?![A-Za-z])`,d,2)!==null;if(u===null&&o[0][0]!=="0"&&v(o[0])<=3&&o.slice(1).every(m=>v(m)===3)&&(o.at(-1)==="000"||g&&o.length>2))return a+o.join(",")+l;if(!(u||v(o[0])>1&&o[0][0]==="0"||o.length>2&&o.some(m=>v(m)>2)))return e.group(0)}else if(!p&&!n&&!r&&u===null)return e.group(0);let c=r||u==="phone"||p&&o[0][0]==="0"&&o.reduce((d,g)=>d+v(g),0)>=10?"oh":"zero",f;return p?f=s._digitGroups(o,c):f=o.map(d=>ee(d)?H(d,c):s._alnum(d,c)).join(" , "),n&&(f=`${D(n)} , ${f}`),i&&(f=`${f} , ${D(i)}`),a+(r?" plus ":" ")+f+" "+l}_glued(e){let t=[];for(let r of ie(h`[A-Za-z]+|\\d+`,e.group(0)))ee(r)?t.push(ss(r)?C(S(r)):H(r)):v(r)===1||(F(r)||v(r)<=3)&&!this._readsAsWord(r)?t.push(D(r)):t.push(r);return" "+t.join(" ")+" "}_addressPart(e){let t=e.toLowerCase();return v(e)>1&&this.isWord(t)&&(v(e)>2||Io.has(t))?e:v(e)<=3?D(e):e}_spokenAddress(e){let t=ie(h`[A-Za-z]+|\\d+|.`,e),r=e.includes("@"),n=!1,i=[];return t.forEach((o,a)=>{let l=a+1<t.length?t[a+1]:"";if(o==="@"&&(n=!0),ee(o))i.push(ei(o));else if(!Ae(o))i.push(Lo.get(o)??"");else if(a&&t[a-1]==="."&&(n||!r)&&(["","/",":","?","#"].includes(l)||v(o)<=3&&(this.endings.has(o.toLowerCase())||!this.isWord(o.toLowerCase()))))i.push(this.endings.get(o.toLowerCase())==="word"?o.toLowerCase():D(o));else{let u="";for(let p of ie(h`[A-Z]?[a-z]+|[A-Z]+(?![a-z])`,o)){let c=this._addressPart(p);if(c.startsWith(le)){u+=p;continue}u&&(i.push(D(u)),u=""),i.push(c)}u&&i.push(D(u))}}),i.filter(o=>o).join(" ")}_address(e){let t=e.group(0),r=ve(t,".,;:!?)"),n=t.slice(r.length);if(e.group("file")){let o=e.group("ending"),a=this.endings.has(o.toLowerCase()),l=!!(e.group("folder")||e.group("path"))||e.group("stem").includes("_");if(!(a||l&&v(o)<=5&&(Ye(o)||F(o))&&!this.isWord(o.toLowerCase())))return t}let i=ve(M(h`^(?:https?://)?(?:www\\.)?`,"",r),"/");return` ${this._spokenAddress(i)} ${n}`}_chatForm(e){let t=this.chat.get(e.group(0).toLowerCase());return t===void 0?e.group(0):t==="-"?" ":" "+P(t).map(r=>r.startsWith("*")?`${le}${r.slice(1)}${te}`:r).join(" ")+" "}_inline(e){let t=P(e.group(2));if(!t.length||t.every(n=>v(n)===1&&Ve(n)))return e.group(0);let r;try{r=lt(t)?je("",t):V(t.join(" "))}catch{return e.group(0)}return this.inline.push([e.group(1)||"",r]),` ${wt}${_e(Qs+this.inline.length-1)}${wt} `}_dotted(e,t){let r=e.group(0).replaceAll(".",""),n=r.toLowerCase(),i=Xe(t.slice(e.end())),o;n==="eg"?o="for example":n==="ie"?o="that is":o=`${le}${r.toUpperCase()}${te}`;let a=j(h`[A-Za-z\']+`,i),l=!i||F(Q(i,0))&&a&&yt.has(a.group(0).toLowerCase());return` ${o}${l&&e.group(0).endsWith(".")?" .":""} `}_abbreviation(e,t){let r=e.group(1),n=e.group(2),i=r.toLowerCase(),o=t.slice(e.end()),a=j(h`\\s*([A-Za-z]+|\\d)`,o),l=!!a&&F(a.group(1)[0]),u=J(h`[A-Z][a-z]+\\s+$`,t.slice(0,e.start()))!==null;if(["st","dr"].includes(i)&&F(r[0]))return l&&(n||i==="dr")?i==="st"?" saint ":" doctor ":u&&n?(i==="st"?" street":" drive")+(mt(o)?" ":" ."):e.group(0);if(!this.abbreviations.has(i))return e.group(0);let[p,c]=this.abbreviations.get(i),f=!!a&&ee(a.group(1));if(p==="title"){if(!(F(r[0])&&(l||n)))return e.group(0)}else if(p==="number"){let g=J(h`([A-Za-z]+)\\.?\\s+$`,t.slice(0,e.start()));if(!(n&&(f||i==="no"&&g&&$o.has(g.group(1).toLowerCase()))))return e.group(0)}else{if(!n||p==="small"&&F(r))return e.group(0);if(["mar","sun","sat","jan","dec","max","min","est","no"].includes(i)&&!F(r[0])&&!f&&!(["max","min","est"].includes(i)&&a&&Ye(a.group(1)[0])))return e.group(0)}i==="est"&&!f&&(c="estimated");let d=p!=="title"&&(!mt(o)||l&&yt.has(a.group(1).toLowerCase()));return` ${c}${d?" .":""} `}rewrite(e){e=Bo.sub(t=>this._vulgar(t),e),e=this._area.sub(t=>this._square(t),e),e=e.replaceAll("\\xB2"," squared ").replaceAll("\\xB3"," cubed "),e=e.normalize("NFKC").replaceAll("\\u2044","/").replaceAll("\\u2212"," minus "),Ve(e)||(e=Xo.sub(t=>"{"+mn.get(t.group(1).toLowerCase())+(t.group(2)?" Z":"")+"}",e),e=oe(e).map(t=>Ko(t)).join("")),e=M(h`(?<=\\d)\u2013(?=\\d)`,"-",e),e=xo.sub(t=>this._dayRange(t),e);for(let[t,r]of[["\\u2018","\'"],["\\u2019","\'"],["\\u201A","\'"],["\\u201B","\'"],["`","\'"],["\\xB4","\'"],["\\u201C",\'"\'],["\\u201D",\'"\'],["\\u201E",\'"\'],["\\u201F",\'"\'],["\\xAB",\'"\'],["\\xBB",\'"\'],["\\u2013","\\u2014"],["\\u2015","\\u2014"],["[","("],["]",")"]])e=e.replaceAll(t,r);return this.inline=[],e=M(h`([A-Za-z\']+)?\\{([^{}]*)\\}`,t=>this._inline(t),e),e=e.replaceAll("{","(").replaceAll("}",")"),e=jo.sub(t=>this._address(t),e),e=e.replaceAll("\\u2192"," to "),e=mo.sub(" ",e),e=wo.sub(" ",e),e=M(h`\\.{3,}`,"\\u2026",e),e=M(h`(?<=\\d)\\s-\\s(?=\\d[\\d.,]*\\s?=)`," minus ",e),e=M(h`(?<![\\d.,/-])(\\d[\\d.,]*)-(?=\\d[\\d.,]*=)`,h`\\1 minus `,e),e=M(h`-{2,}|\\s-\\s`,"\\u2014",e),e=M(h`\\bw/o\\b`," without ",e,2),e=M(h`\\bw/(?=\\s|$)`," with ",e,2),e=M(h`\\bn/a\\b`," not applicable ",e,2),e=e.replaceAll("\'n\'"," \'n "),J(h`[<>\u2265\u2264\u2260]|!=`,e)&&(e=s._markComparisons(e)),J(h`\\d`,e)&&(e=this._figures(e)),this._signs(e)}_figures(e){e=Zo.sub(n=>n.group(0).slice(0,-1)+Uo,e),e=zo.sub(n=>s._continental(n),e),e=Fo.sub(h`\\1.\\2`,e),e=Do.sub(h`\\1.\\2`,e),e=Po.sub(n=>this._money(n),e),e=Wo.sub(h`\\1 to `,e),e=Ro.sub(n=>this._money(n),e),e=M(h`(?<![\\w.])(\\d[\\d,]*(?:\\.\\d+)?)\\s?\xA2`,n=>` ${U(n.group(1))} ${n.group(1)==="1"?"cent":"cents"} `,e);let t=h`\\d{1,2}:[0-5]\\d(?:\\s?[AaPp]\\.?[Mm]\\.?)?|\\b\\d{1,2}\\s?[AaPp]\\.?[Mm]\\.?`;e=M(h`(`+t+h`)\\s(`+Oo+h`)\\b`,n=>`${n.group(1)} ${D(n.group(2))}`,e),e=M(h`(?<![\\d.,:])(\\d{1,2})\\.([0-5]\\d)(?=\\s?[AaPp]\\.?[Mm]\\b)`,h`\\1:\\2`,e),e=M(h`(?<![\\d.,:])(\\d{1,2})\\.(00|15|30|45)(\\s?(?:to|until|till|and|[-\u2014])\\s?)(\\d{1,2})\\.(00|15|30|45)(?!\\d|\\.\\d)`,n=>this._dotTimes(n),e),e=M(h`(`+t+h`)\\s?[-\u2014]\\s?(?=\\d{1,2}(?::[0-5]\\d|\\s?[AaPp]\\.?[Mm]\\b))`,h`\\1 to `,e),e=Ho.sub(n=>this._ratio(n),e),e=M(h`(?<![\\d:])(\\d{1,2}):([0-5]\\d)(?::([0-5]\\d))?`+fn+h`?(?![\\d:])`,n=>this._time(n),e),e=M(h`(?<![\\d.:,])(\\d{1,2})`+fn+h`(?![A-Za-z])`,n=>` ${C(S(n.group(1)))} `+s._halfDay(n,n.group(2),n.group(3)),e);let r=ie(h`(?<![\\d/.])(\\d{1,2})/(\\d{1,2})(?:/(?:\\d{4}|\\d{2}))?(?![\\d/])`,e).map(([n,i])=>[S(n),S(i)]);return r=r.filter(([n,i])=>!(n===24&&i===7)),this.dayFirst=r.some(([n,i])=>n>12&&12>=i)&&!r.some(([n,i])=>i>12&&12>=n),this.dated=J(h`(?<![\\d/])\\d{1,2}/\\d{1,2}/(?:\\d{4}|\\d{2})(?![\\d/])`,e)!==null,e=M(h`(?<![\\d-])(\\d{4})-(\\d{1,2})-(\\d{1,2})(?![\\d-])`,n=>this._date(S(n.group(2)),S(n.group(3)),n.group(1))||n.group(0),e),e=M(h`(?<![\\d/])(\\d{4})/(\\d{1,2})/(\\d{1,2})(?![\\d/])`,n=>this._date(S(n.group(2)),S(n.group(3)),n.group(1))||n.group(0),e),e=M(h`(?<![\\d.])(\\d{1,2})\\.(\\d{1,2})\\.(\\d{4})(?!\\d|\\.\\d)`,n=>this._dotDate(n),e),e=M(h`(?<![\\d/])(\\d{1,2})/(\\d{1,2})/(\\d{4}|\\d{2})(?![\\d/])`,n=>this._slashDate(n),e),e=M(h`\\b(`+ze+h`)\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\s?[-\u2014]\\s?(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?(?![\\d:])`,n=>this._daysOfMonth(n),e),e=M(h`(?<![\\d.,/:-])(\\d{1,2})(?:st|nd|rd|th)?\\s?[-\u2014]\\s?(\\d{1,2})(?:st|nd|rd|th)?\\s+(`+ze+h`)\\b(?:,?\\s+(\\d{4}))?`,n=>this._daysOfMonth(n),e),e=M(h`\\b(`+ze+h`)\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?(?![\\d:])`,n=>this._date(bt.get(n.group(1).toLowerCase().slice(0,3)),S(n.group(2)),n.group(3))||n.group(0),e),e=M(h`(?<![\\d.,/:-])(\\d{1,2})(?:st|nd|rd|th)?\\s+(`+ze+h`)\\b(\\.(?=\\s+[a-z\\d]))?(?:,?\\s+(\\d{4}))?`,n=>this._dayMonth(n),e),e=M(h`(?<![\\d-])(?:\\+?(1)[-.\\s])?\\(?(\\d{3})\\)?[-.\\s](\\d{3})[-.\\s](\\d{4})(?![\\d-])`,n=>this._phone(n),e),e=M(h`(?<![\\w.,-])(\\d{3})-(\\d{4})(?![\\w-])`,n=>this._phone(n),e),e=M(h`(?<![\\w.])([vV])?(\\d+(?:\\.\\d+){2,})(?:-(\\d+)(?![\\w-]|\\.\\d))?(?![\\w])`,n=>" "+(n.group(1)?D(n.group(1))+" ":"")+n.group(2).split(".").map(i=>Qo(i)).join(" point ")+(n.group(3)?" dash "+U(n.group(3)):"")+" ",e),e=M(h`(?<![\\w.])([vV])(\\d+)\\.(\\d{2,3})(?!\\d|\\.\\d|\\w)`,n=>` ${D(n.group(1))} ${C(S(n.group(2)))} point ${ts(n.group(3))} `,e),e=M(h`\\b(`+To+h`)(\\.?\\s(?:(?:from|to)\\s)?)(\\d+)\\.(\\d{2,3})(?:(\\s(?:to|or|and)\\s)(\\d+)\\.(\\d{2,3}))?(?!\\d|\\.\\d|\\s?%|\\s(?:percent|million|billion)\\b)`,n=>`${n.group(1)}${n.group(2)}${C(S(n.group(3)))} point ${ts(n.group(4))}`+(n.group(5)?`${n.group(5)}${C(S(n.group(6)))} point ${ts(n.group(7))}`:"")+" ",e,2),e=Go.sub(n=>this._code(n),e),e=Vo.sub(n=>" "+s._digitGroups(n.group(1).split("/"))+" ",e),e=Yo.sub(n=>this._grouped(n),e),e=M(h`(?<![\\w.])-(?=\\d)`," minus ",e),e=M(h`(?:(?<=\\d)\\s?[xX\xD7]|\xD7)\\s?(?=\\d[\\d.,]*\\s?(?:`+Co+h`)\\b)`," by ",e),e=M(h`(?<=\\d)\\s[xX\xD7]\\s(?=\\d)`," times ",e),e=M(h`(?<![\\w/\'])[A-Za-z0-9/]*[0-9/][A-Za-z0-9/]*(?![\\w/\'])`,n=>this._chatForm(n),e),e=M(h`(?<![\\w.])\'?(\\d{2}|\\d{4})\'?s\\b`,n=>" "+Jo(v(n.group(1))===4?Se(S(n.group(1))):C(S(n.group(1))))+" ",e),e=M(h`(?<![\\w.])(\\d+)(?:st|nd|rd|th)\\b`,n=>` ${ae(S(n.group(1)))} `,e),e=M(h`(?<![\\w.])(144|240|360|480|540|576|720|900|1080|1440|2160|4320)([pi])\\b`,n=>` ${dn(S(n.group(1)))} ${D(n.group(2))} `,e),e=M(h`(\\d[\\d,]*(?:\\.\\d+)?)\\s?%`,n=>` ${U(n.group(1))} percent `,e),e=this._areaPlain.sub(n=>this._square(n),e),e=this._unit.sub(n=>this._measure(n),e),e=M(h`(?<![\\d/.,-])(\\d+) (\\d)/(2|3|4|5|6|8|10|16)(?![\\d/]|\\.\\d)`,n=>this._mixedFraction(n),e),e=M(h`(?<![\\d/.])(\\d+)/(\\d+)(?![\\d/]|\\.\\d)`,n=>this._fraction(n),e),e=M(h`(?<![\\w.,-])(\\d{4})[-\u2013](\\d{4})(?![\\w.,-])`,n=>` ${Se(S(n.group(1)))} to ${Se(S(n.group(2)))} `,e),e=M(h`(?<![\\w.,-])(\\d+)[-\u2013](\\d+)(?![\\w-]|[.,]\\d)`,n=>` ${U(n.group(1))} to ${U(n.group(2))} `,e),e=M(h`(?<![\\w.])(\\d+)x\\b`,n=>` ${U(n.group(1))} times `,e),e=M(h`(?<=\\d)\\^(?=\\d)`," to the power of ",e),e}static _namedLetters(e){if(!oe("=<>+*/^()\\u2264\\u2265\\u2260\\u2248\\xD7\\xF7\\xB1").some(o=>e.includes(o)))return e;let t=Jt(e),r=new Set(ro.flatMap(o=>o.finditer(t).map(a=>a.start("letter"))));if(!r.size)return e;let n="",i=0;for(let o of e)n+=r.has(i)?`${le}${o.toUpperCase()}${te}`:o,i+=o.length;return n}static _markComparisons(e){let t=Jt(e),r=n=>{let i=t.slice(0,n.start()),o=t.slice(n.end()),a=to.search(i);if(t[n.start("sign")]!==n.group("sign")[0]||a===null||!so.match(o))return n.group(0);let l=a.start();if(")]".includes(a.group(0))){let p=0;for(;l>=0&&(p+=(")]".includes(i[l])?1:0)-("([".includes(i[l])?1:0),p!==0);)l-=1;for(;l>0&&(He(ye(i,l))||"_.".includes(i[l-1]));)l-=ye(i,l).length}let u=J(h`[A-Za-z\']+$`,ve(i.slice(0,Math.max(l,0))));return u&&!no.has(u.group(0).toLowerCase())?n.group(0):x+n.group(0)};return eo.sub(r,e)}static _compared(e,t){return` ${e.group(0).startsWith(x)||ve(e.string.slice(0,e.start())," ").endsWith(x)?"is ":""}${t} `}_joinedComparisons(e){let t=Jt(e),r=n=>{let i=ve(e.slice(0,n.start()),x),o=e.slice(n.end());return t[n.start()]!==n.group(0)||!(ao.search(i)||lo.match(o)||uo.search(i)&&co.match(o))?n.group(0):s._compared(n,n.group(0)==="<"?"less than":"greater than")};return io.sub(r,e)}_signs(e){return e=s._namedLetters(e),(e.includes("<")||e.includes(">"))&&(e=this._joinedComparisons(e)),e=M(h`(?<![\\w-])(`+hn+h`)-(`+hn+h`)(?![\\w-])`,t=>` ${D(t.group(1))} to ${D(t.group(2))} `,e),e=M(h`#(?=\\d)`," number ",e),e=M(h`#(?=[A-Z]{1,4}-?\\d)`," number ",e),e=M(h`#(?=[A-Za-z])`," hashtag ",e),e=M(h`~(?=\\s?\\d)`," about ",e),e=M(h`(?<=[\\w\\s`+te+x+h`])(>=|<=|!=)(?=[\\w\\s`+le+h`])`,t=>s._compared(t,Jr.get(t.group(1))),e),e=M(h`(?<=\\d) Ti\\b`,` ${D("TI")}`,e),e=M(h`\\b([Rr])ef\\.\\s?[Nn]o\\.(?=\\s)`,h`\\1eference number`,e),e.includes(".")&&(e=M(h`(?<![\\w.])(?:[A-Z]\\.(?: [A-Z]\\.)+|[Ee]\\. g\\.|[Ii]\\. e\\.)`,t=>["E. G.","I. E."].includes(t.group(0))?` ${D(t.group(0)[0]+t.group(0)[3])} `:t.group(0).replaceAll(" ",""),e),e=this._dottedForm.sub(t=>this._dotted(t,e),e)),e=M(h`\\b([A-Za-z]{1,6})\\b(\\.?)(?![A-Za-z\'\u2019])`,t=>this._abbreviation(t,e),e),J(h`\\d`,e)&&(e=qo.sub(t=>this._glued(t),e),e=M(h`(?<![\\w.])\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|\\d+(?:\\.\\d+)?|(?<![\\w.])\\.\\d+`,t=>this._number(t,e),e)),e=M(h`(?<=[A-Za-z])/(?=[A-Za-z])`," ",e),e=M(h`(?<=\\d)`+x+h`?\\s?[<>]\\s?(?=\\d)|(?<=\\s)[<>](?=\\s)`,t=>s._compared(t,t.group(0).includes("<")?"less than":"greater than"),e),e=M("["+qt([...Kt.keys()].join(""))+"]",t=>"\\u2265\\u2264\\u2260".includes(t.group(0))?s._compared(t,Kt.get(t.group(0))):` ${Kt.get(t.group(0))} `,e),e.replaceAll(x,"")}static _unstretched(e){if(!J(h`(.)\\1\\1`,e))return[];let t=(i,o)=>{let a=l=>{let u=l.end()===e.length;return l.group(1).repeat((u?o:i)?2:1)};return M(h`(.)\\1{2,}`,a,e)},r=!!J(h`([lfsz])\\1\\1+$`,e)||e.length>0&&oe(e).every(i=>i==="m")||M(h`(.)\\1{2,}$`,h`\\1`,e)==="to",n=[t(!0,r),t(!0,!r),t(!1,r),t(!1,!r)];return[...new Set(n)]}static _chatWords(e,t){return e==="-"?[]:P(e).map(r=>r.startsWith("*")?Y(r.slice(1).toLowerCase(),{raw:t,spell:!0}):Y(r.toLowerCase(),{raw:r}))}static _reply(e,t){let r=[];for(let n of[-1,1]){let i=t+n;for(;0<=i&&i<e.length&&Ne(e[i])&&`"\'()`.includes(e[i].mark);)i+=n;if(!(0<=i&&i<e.length))r.push("");else if(Ne(e[i])){r.push(e[i].mark);let o=0<=i+n&&i+n<e.length?e[i+n]:null;if(e[i].mark===","&&o!==null&&!Ne(o)&&v(o.text)===1&&o.text!=="i")return!1}else return!1}return!(r[0]===","&&r[1]===",")}_wordTokens(e,t,r,n=!0,i=!1){let o=e.toLowerCase(),a=this.chat.get(o);if(a!==void 0&&(v(e)>1||Ye(e))&&!this.replies.has(o))return s._chatWords(a,e);if(an.has(e)&&r&&F(r[0])){let f=an.get(e),d=fo.has(r.toLowerCase())?C(f):"the "+ae(f);return P(d).map(g=>Y(g,{raw:e}))}let l=e.replaceAll("\'",""),u=o.endsWith("\'s"),p=u?e.slice(0,-2):e;if(v(p)===1&&Ae(p)){let f=p==="A"&&r&&(!n||!i&&po.has(r.toLowerCase()));return["a","A","I","i"].includes(p)&&!u&&!f?[Y(p.toLowerCase(),{raw:e})]:[Y(o,{raw:e,spell:!0})]}if(v(p)>2&&"SsZz".includes(p[0])&&new Set(o).size===1&&(t||!F(p)))return[Y(o,{raw:e,phones:[[o[0],0]]})];if(F(p)&&Ae(p)&&2<=v(p)&&v(p)<=5&&(!t||!this.isWord(p.toLowerCase()))&&(tn.has(p)||!this.isWord(p.toLowerCase())))return[Y(o,{raw:e,spell:!0})];if(!Ae(l))return[];let c=Ke(h`[a-z]+(?:[A-Z][a-z]+)*[A-Z]{2,}(?:\'s)?`,e)!==null;if(c||!this.isWord(o)){for(let d of c?[]:s._unstretched(o))if(this.isWord(d))return[Y(d,{raw:e})];let f=ie(h`[A-Z]?[a-z\']+|[A-Z]+(?![a-z])`,e);if(f.length>1&&f.join("")===e){let d=[];for(let g of f){let m=c&&F(g)?tn.has(g):!1,y=v(g)===1||m||F(g)&&!this.isWord(g.toLowerCase());c&&d.length&&d.at(-1).spell&&(y||g==="\'s")?d[d.length-1]={...d.at(-1),text:d.at(-1).text+g.toLowerCase(),raw:d.at(-1).raw+g}:d.push(Y(g.toLowerCase(),{attach:!!d.length,raw:g,spell:y}))}return d}}return[Y(o,{raw:e})]}tokens(e){e=this.rewrite(e);let t=ie(h`[A-Za-z]{2,}`,e),r=t.length>=3&&t.filter(c=>F(c)).length>=.6*t.length,n=[],i=T(le+h`([A-Za-z ]+)`+te+h`|`+wt+h`(.)`+wt+h`|(\'?[A-Za-z]+(?:\'[A-Za-z]+)*)|(\\d+)|(-)|(\\S)`),o=!1,a="",l=!0,u=[],p=[];for(let c of i.finditer(e)){let[f,d,g,m,y,b]=c.groups(),N=c.start()?ye(e,c.start()):" ";if(y){o=!!n.length&&!Ne(n.at(-1))&&!Ge(N)&&c.end()<e.length&&He(Q(e,c.end()));continue}let $=[];if(f!==null)$=[Y(f.replaceAll(" ","").toLowerCase(),{raw:f,spell:!0})];else if(d!==null){let[O,A]=Hs(this.inline,xs(d)-Qs);$=[Y(O.toLowerCase(),{raw:O,phones:A})]}else if(g!==null)g.startsWith("\'")&&!go.has(g.toLowerCase())?(n.push(Js("\'")),g=g.slice(1)):g.startsWith("\'")&&!this.isWord(g.toLowerCase())&&(g=g.slice(1)),$=this._wordTokens(g,r,a,j(h`\\s*[A-Za-z]`,e.slice(c.end()))!==null,l),a=g,["Ss","ss","Zz","zz"].includes(g)&&$.length===1&&(Ge(N)||`"\'(`.includes(N))&&j(h`[.!?\u2026,;:\u2014\\"\')]*(?:\\s|$)`,e.slice(c.end()))&&u.push(n.length),this.replies.has(g.toLowerCase())&&(v(g)>1||Ye(g))&&$.length===1&&(Ge(N)||`"\'`.includes(N))&&j(h`(?:[.?\u2026,;\u2014]*[\\"\']?(?:\\s|$)|!+[\\"\']?\\s*$)`,e.slice(c.end()))&&p.push(n.length);else if(m!==null)$=P(U(m)).map(O=>Y(O,{raw:m}));else if(Tt.includes(b)){b==="\'"&&He(N)&&c.end()<e.length&&He(Q(e,c.end()))||n.push(Js(b)),".!?;\\u2026".includes(b)&&(l=!0),o=!1;continue}$.length&&o&&($[0]={...$[0],attach:!0}),n.push(...$),o=!1,l=l&&!$.length}for(let c of u){let f=c,d=c+1;for(;f&&(!Ne(n[f-1])||`"\'()`.includes(n[f-1].mark));)f-=1;for(;d<n.length&&(!Ne(n[d])||`"\'()`.includes(n[d].mark));)d+=1;n.slice(f,d).filter(g=>!Ne(g)).every(g=>Qr.has(g.text)||g.phones!==null&&new Set(g.text).size===1)&&(n[c]={...n[c],phones:[[n[c].text[0],0]]})}for(let c of[...p].reverse())if(s._reply(n,c)){let f=n[c].raw;n.splice(c,1,...s._chatWords(this.chat.get(f.toLowerCase()),f))}return n}};var wn=s=>1/(1+Math.exp(-s));function as(s,e,{data:t,shape:[r,n]},i){let o=new Float64Array(e*r);for(let a=0;a<e;a++)for(let l=0;l<r;l++){let u=i?i.data[l]:0;for(let p=0;p<n;p++)u+=t[l*n+p]*s[a*n+p];o[a*r+l]=u}return o}function ti(s,e,t,r){let n=t.data.length,i=new Float64Array(s.length);for(let o=0;o<e;o++){let a=0,l=0;for(let u=0;u<n;u++)a+=s[o*n+u]/n;for(let u=0;u<n;u++)l+=(s[o*n+u]-a)**2/n;for(let u=0;u<n;u++)i[o*n+u]=(s[o*n+u]-a)/Math.sqrt(l+1e-5)*t.data[u]+r.data[u]}return i}function si(s,e,{data:t,shape:[r,n,i]},o){let a=new Float64Array(e*r),l=i>>1;for(let u=0;u<e;u++)for(let p=0;p<r;p++){let c=o.data[p];for(let f=0;f<i;f++){let d=u+f-l;if(!(d<0||d>=e))for(let g=0;g<n;g++)c+=t[(p*n+g)*i+f]*s[d*n+g]}a[u*r+p]=c}return a}function ni(s,e,t,r,n,i,o){let a=r.shape[1],l=as(s,e,t,n),u=new Float64Array(e*a),p=new Float64Array(a);for(let c=0;c<e;c++){let f=o?e-1-c:c,d=f*3*a,g=as(p,1,r,i),m=new Float64Array(a);for(let y=0;y<a;y++){let b=wn(l[d+y]+g[y]),N=wn(l[d+a+y]+g[a+y]),$=Math.tanh(l[d+2*a+y]+b*g[2*a+y]);m[y]=(1-N)*$+N*p[y]}p=m,u.set(p,f*a)}return u}var _t=class{constructor(e,t){this.settings=e,this.tensor=t,this.letters=new Map([...e.letters].map((r,n)=>[r,n+1])),this.symbols=e.symbols}spellable(e){return[...e.toLowerCase().normalize("NFKD")].filter(t=>this.letters.has(t)).join("").replace(/^\'+|\'+$/g,"")}logits(e){let t=this.tensor,{slots:r,convs:n,layers:i}=this.settings,o=[...e].map(f=>this.letters.get(f)),a=t("embed__weight"),l=t("slot"),u=a.shape[1],p=o.length*r,c=new Float64Array(p*u);o.forEach((f,d)=>{for(let g=0;g<r;g++)for(let m=0;m<u;m++)c[(d*r+g)*u+m]=a.data[f*u+m]+l.data[g*u+m]});for(let f=0;f<n;f++){let d=ti(c,p,t(`norms__${f}__weight`),t(`norms__${f}__bias`)),g=si(d,p,t(`convs__${f}__weight`),t(`convs__${f}__bias`));c=c.map((m,y)=>m+Math.max(g[y],0))}for(let f=0;f<i;f++){let d=["","_reverse"].map(m=>ni(c,p,t(`gru__weight_ih_l${f}${m}`),t(`gru__weight_hh_l${f}${m}`),t(`gru__bias_ih_l${f}${m}`),t(`gru__bias_hh_l${f}${m}`),m!=="")),g=d[0].length/p;c=new Float64Array(p*2*g);for(let m=0;m<p;m++)c.set(d[0].subarray(m*g,(m+1)*g),m*2*g),c.set(d[1].subarray(m*g,(m+1)*g),m*2*g+g)}return{rows:p,values:as(c,p,t("out__weight"),t("out__bias"))}}predict(e){if(e=this.spellable(e),!e)return[];let{rows:t,values:r}=this.logits(e),n=r.length/t,i=[],o=0;for(let a=0;a<t;a++){let l=0;for(let u=1;u<n;u++)r[a*n+u]>r[a*n+l]&&(l=u);l!==o&&l!==0&&i.push(this.symbols[l-1]),o=l}return i}};var ri=[["TO","to"],["DET","the a an this that these those every each no some any another such what which whose"],["POSS","my your his her its our their"],["SUBJ","i you he she it we they who"],["OBJ","me him us them"],["MODAL","will would shall should can could may might must \'ll \'d won\'t can\'t cannot couldn\'t shouldn\'t wouldn\'t let\'s please"],["DO","do does did don\'t doesn\'t didn\'t"],["BE","am is are was were be been being isn\'t aren\'t wasn\'t weren\'t i\'m you\'re we\'re they\'re he\'s she\'s it\'s that\'s there\'s"],["HAVE","have has had having haven\'t hasn\'t hadn\'t i\'ve you\'ve we\'ve they\'ve"],["NEG","not never"],["PREP","of in on at by for from with into onto over under about after before between through during without within against among around across behind beside near upon toward towards as than like"],["CONJ","and or but nor so yet if because although though while when where unless until since whether"],["ADV","very too quite rather more most less least also just only even still always often sometimes usually again now then here there soon already almost"]],bn=new Map(ri.flatMap(([s,e])=>e.split(" ").map(t=>[t,s]))),yn=new Set([".","?","!"]),Et=6,En=s=>/^\\p{L}/u.test(s),oi=s=>/^[\\p{Nd}\xB2\xB3\xB9\u2070\u2074-\u2079\u2080-\u2089\u2460-\u2468\u2474-\u247C\u2488-\u2490\u24EA\u24F5-\u24FD\u24FF\u2776-\u277E\u2780-\u2788\u278A-\u2792]/u.test(s),Sn=s=>/^\\p{Uppercase}/u.test(s),se=s=>s.toLowerCase();function Qe(s){if(s==="<s>"||s==="</s>")return s;if(!En(s))return oi(s)?"NUM":"PUNCT";let e=se(s);if(bn.has(e))return bn.get(e);for(let[t,r]of[["\'s","POS"],["ly","LY"],["ing","ING"],["ed","ED"]])if(e.endsWith(t)&&[...e].length>t.length+1)return r;return e.endsWith("s")&&!e.endsWith("ss")&&[...e].length>3?"S":Sn(s)?"CAP":"W"}function ii(s,e){let t=m=>{let y=e+m;return y>=0&&y<s.length?s[y]:m<0?"<s>":"</s>"},r=t(-2),n=t(-1),i=t(1),o=t(2),a=Qe(r),l=Qe(n),u=Qe(i),p=Qe(o),c=["tp1="+l,"tp2="+a,"tn1="+u,"tn2="+p,"tp2p1="+a+"+"+l,"tp1n1="+l+"+"+u,"tn1n2="+u+"+"+p];e===0?c.push("first"):Sn(s[e])&&c.push("cap"),c.push("p1="+se(n),"p2="+se(r),"n1="+se(i),"n2="+se(o));let f=se(s[e]),d=new Set(s.slice(Math.max(0,e-Et),e+Et+1).filter(En).map(se));d.delete(f);let g=(m,y)=>{let b=[...m],N=[...y];for(let $=0;$<b.length&&$<N.length;$++)if(b[$]!==N[$])return b[$].codePointAt(0)-N[$].codePointAt(0);return b.length-N.length};return c.push(...[...d].sort(g).map(m=>"w="+m)),c}var ai=s=>s.filter(e=>e[0]==="t"||e==="first"||e==="cap");function An(s,e){let t=e,r=e;for(;t>0&&!yn.has(s[t-1]);)t--;for(;r<s.length&&!yn.has(s[r]);)r++;return[s.slice(t,r+1),e-t]}var $n=new Set(["ADV","NEG","LY"]),li=new Set([...$n,"SUBJ","OBJ","DET","POSS"]);function _n(s,e,t){for(let r=e-1;r>Math.max(e-6,-1);r--){let n=s[r];if(t.has(Qe(n)))continue;let i=se(n);return i.endsWith("\'ll")?"will":i.endsWith("\'ve")?"have":i}return"<s>"}function ui(s="homograph_rules.txt"){let e=new Map;for(let[t,r]of re(s)){if(r.length!==3)throw new z(`homograph_rules.txt line ${t}: expected word, sense, conditions`);let n=r[2].split(";").map(i=>{let o=i.trim(),a=o.indexOf(":"),l=a<0?o:o.slice(0,a),u=(a<0?"":o.slice(a+1)).trim().split(/\\s+/).filter(Boolean);if(!["aux","before","next","near","first","joined"].includes(l)||l==="first"==u.length>0)throw new z(`homograph_rules.txt line ${t}: bad condition \'${o}\'`);return[l,new Set(u)]});e.has(r[0])||e.set(r[0],[]),e.get(r[0]).push([r[1],n])}return e}function ci(s,e,t,r,n){return s==="first"?r===0:s==="joined"?n&&r>0&&e.has(se(t[r-1])):s==="aux"?e.has(_n(t,r,li)):s==="before"?e.has(_n(t,r,$n)):s==="next"?e.has(r+1<t.length?se(t[r+1]):"</s>"):t.slice(Math.max(0,r-Et),r+Et+1).some(i=>e.has(se(i)))}var St=class{constructor(e,t=null){this.words=new Map(Object.entries(e.words)),this.pooled=e.pooled,this.pluralBases=new Set(e.plural_bases||[]),this.rules=t===null?ui():t;for(let[r,n]of this.rules){let i=new Set(this.words.has(r)?this.words.get(r).senses.map(o=>o.id):[]);for(let[o]of n)if(!i.has(o))throw new z(`homograph rule for \'${r}\' names the unknown sense \'${o}\'`)}}covers(e){return this.words.has(e)||e.endsWith("s")&&this.pluralBases.has(e.slice(0,-1))}pronounce(e,t,r,n=!1){if(this.words.has(e))return[this.choose(e,t,r,n).phones,!1];let i=this.words.get(e.slice(0,-1)),o=i.senses.find(a=>a.role==="n");return o&&o.id==="adj"?[i.senses.find(a=>a.role==="v").phones,!0]:[this.choose(e.slice(0,-1),t,r,n).phones,!0]}scores(e,t,r){let n=this.words.get(e),i=ii(...An(t,r)),o=n.model,a=(l,u)=>u.reduce((p,c)=>p+(Object.hasOwn(l,c)?l[c]:0),0);if(o.kind==="noun-verb"){let l=this.pooled.bias+a(this.pooled.weights,ai(i));return l+=o.bias+a(o.weights,i),n.senses.map(u=>u.role==="v"?l:-l)}return o.bias.map((l,u)=>l+a(o.weights[u],i))}choose(e,t,r,n=!1){let i=this.words.get(e),[o,a]=An(t,r);for(let[u,p]of this.rules.get(e)||[])if(p.every(([c,f])=>ci(c,f,o,a,n)))return i.senses.find(c=>c.id===u);let l=this.scores(e,t,r);return i.senses[l.indexOf(Math.max(...l))]}};var Mn="lexicon.packed.gz",hi=["","\\u02C8","\\u02CC"];var fi=s=>hi[Math.floor((s-1)/Pe.length)]+Pe[(s-1)%Pe.length];function vn(s){let e=new DataView(s.buffer,s.byteOffset).getUint32(0,!0),t=new TextDecoder,r=new Uint8Array(4096),n=new Array(e),i=new Map,o=4,a=()=>{let l=s[o++],u=s.indexOf(0,o),p=l+u-o;return r.set(s.subarray(o,u),l),o=u+1,p};for(let l=0;l<e;l++)n[l]=t.decode(r.subarray(0,a()));for(let l=0;l<e;l++)i.set(n[l],Array.from(r.subarray(0,a()),fi).join(" "));return i}async function Nn(s){let e=new Blob([s]).stream().pipeThrough(new DecompressionStream("gzip"));return new Uint8Array(await new Response(e).arrayBuffer())}var ls=/(?<=[a-z]{2})leigh(?=s?$)/g,pi=["viruses","virus"],us=null,cs=class{constructor({lexicon:e,align:t,model:r=null,homographs:n=null},i=null,o=!0){this.lexicon=e,this.aligner=new it(t),this.model=r,this.homographs=n?new St(n):null,this.functions=Rs(),this.phrases=o?Ws():new Map,this.phraseLength=Math.max(1,...[...this.phrases.keys()].map(a=>a.split(" ").length)),this.exceptions=Zt("exceptions.txt"),this.names=Bt("exceptions.txt"),this.userNames=new Set,this.overrides=new Map,this.countNames(),i&&this.addOverrides(i),this.normalizer=new At(a=>this.isWord(a)),this.cache=new Map}countNames(){this.nameStarts=new Set([...this.names.keys()].map(e=>e.split(" ")[0])),this.nameLength=Math.max(1,...[...this.names.keys()].map(e=>e.split(" ").length))}addOverrides(e){for(let[t,r]of Zt(e))this.overrides.set(t,r);for(let[t,r]of Bt(e))this.names.set(t,r),this.userNames.add(t);this.countNames(),this.cache=new Map}entry(e,[t,r]){return t==="phones"?r:je(e,r,this.aligner.align(e,r))}known(e){if(this.overrides.has(e))return this.entry(e,this.overrides.get(e));if(this.exceptions.has(e))return this.entry(e,this.exceptions.get(e));let t=this.lexicon.get(e);return t!=null?V(t):null}ordinary(e){return e.length<3||!["s","es","ed","ing"].some(t=>this.lexicon.has(e+t))?null:this.known(e)}guess(e){if(this.model===null)return this.spell(e);let t=this.model.spellable(e),r=this.model.predict(t),n=i=>"012".includes(i.at(-1));return r.forEach((i,o)=>{i==="R"&&![o-1,o+1].some(a=>a>=0&&a<r.length&&n(r[a]))&&(r[o]="ER0")}),r.some(n)?Be(je(t,r,this.aligner.align(t,r))):this.spell(e)}spell(e){us||=new Map([...ht("letters.txt")].map(([o,a])=>[o,V(a)]));let t=e.toLowerCase(),r=t.endsWith("\'s"),n=[...(r?[...e].slice(0,-2).join(""):e).toLowerCase()].filter(o=>us.has(o)).map(o=>us.get(o)),i=n.flatMap((o,a)=>o.map(([l,u])=>[l,u&&a<n.length-1?2:u]));return r&&i.length?he(i):i}isWord(e){return this.lexicon.has(e)||this.functions.has(e)||this.exceptions.has(e)||this.overrides.has(e)}fromParts(e){if(e.endsWith("\'s")&&e.length>3){let t=this.fromParts(e.slice(0,-2));return t&&[he(t[0]),t[1]]}if(ls.lastIndex=0,ls.test(e))return this.word(e.replace(ls,"ley"));for(let t of pi){let r=e.endsWith(t)&&e.length-t.length>2?this.known(t):null;if(r!==null){let[n,i]=this.word(e.slice(0,-t.length));return[Be(Ut(Pt(n,r))),i==="model"?"model":"ending"]}}return null}word(e){if(this.cache.has(e))return this.cache.get(e);let t=this.known(e),r="dictionary";if(t===null&&(t=Rt(e,n=>this.known(n),n=>this.ordinary(n)),r="ending",t!==null&&(t=Ut(t))),t===null){let n=this.fromParts(e);n&&([t,r]=n)}return t===null&&e.endsWith("\'s")&&e.length>3&&([t,r]=[he(this.guess(e.slice(0,-2))),"model"]),t===null&&([t,r]=[this.guess(e),"model"]),this.cache.set(e,[t,r]),[t,r]}units(e,t=null,r=null){let n=[];for(let i=0;i<e.length;i++){let o=e[i];if(o.phones!==null){n.push(new K(o.text,[...o.phones],"p",null,o.attach,"inline"));continue}if(o.spell){n.push(new K(o.text,this.spell(o.text),"p",null,o.attach,"letters"));continue}let a=this.nameStarts.has(o.text)?this.nameSize(e,i):0;if(a){let l=e.slice(i,i+a).map(u=>u.text);this.names.get(l.join(" ")).forEach((u,p)=>{n.push(new K(l[p],this.entry(l[p],u),"p",null,o.attach&&p===0,"name"))}),i+=a-1;continue}if(a=this.phraseSize(e,i),a){let l=e.slice(i,i+a).map(f=>f.text),[u,p,c]=this.phrases.get(l.join(" "));p.length===1?n.push(new K(l.join(" "),p[0],u,c,o.attach,"phrase")):p.forEach((f,d)=>n.push(new K(l[d],f,u,null,o.attach&&d===0,"phrase"))),i+=a-1;continue}if(this.overrides.has(o.text))n.push(new K(o.text,this.known(o.text),"c",null,o.attach,"override"));else if(this.homographs&&r&&r.length&&this.homographs.covers(o.text)&&!this.exceptions.has(o.text)){let[l,u]=this.homographs.pronounce(o.text,r,t[i],o.attach);n.push(new K(o.text,u?he(V(l)):V(l),"c",null,o.attach,"homograph"))}else if(this.functions.has(o.text)){let[l,u,p]=this.functions.get(o.text);n.push(new K(o.text,u,l,p,o.attach,"function"))}else{let[l,u]=this.word(o.text);n.push(new K(o.text,l,"c",null,o.attach,u))}}return n}nameSize(e,t){for(let r=Math.min(this.nameLength,e.length-t);r>1;r--){let n=e.slice(t,t+r),i=n.map(o=>o.text).join(" ");if(this.names.has(i)&&n.every(o=>o.phones===null&&!o.spell)&&!n.slice(1).some(o=>o.attach)&&(this.userNames.has(i)||!n.some(o=>this.overrides.has(o.text))))return r}return 0}phraseSize(e,t){for(let r=Math.min(this.phraseLength,e.length-t);r>1;r--){let n=e.slice(t,t+r);if(n.slice(1).every(i=>i.phones===null&&!i.spell&&!i.attach)&&n[0].phones===null&&!n[0].spell&&this.phrases.has(n.map(i=>i.text).join(" "))&&!n.some(i=>this.overrides.has(i.text)))return r}return 0}analyse(e){let t=this.normalizer.tokens(e),r=u=>"mark"in u,n=t.map(u=>r(u)?u.mark:u.raw||u.text||"x"),i=[],o=[],a=[],l=()=>{if(!o.length)return;let u=this.units(o,a,n);Cs(u),Ts(u),i.push(["clause",u]),o=[],a=[]};return t.forEach((u,p)=>{r(u)?(l(),i.push(["punct",u.mark])):(o.push(u),a.push(p))}),l(),i}pieces(e){return this.analyse(e).map(([t,r])=>t==="punct"?[!0,r]:[!1,Ls(r)])}phonemize(e){if(typeof e!="string"||!e.trim())throw new z("text must not be empty");return $s(this.pieces(e))}};async function In(s){let e=new TextDecoder,t=o=>e.decode(s.files["phonemizer/"+o]);for(let o in s.files)o.endsWith(".txt")&&(ut[o.replace("phonemizer/","")]=e.decode(s.files[o]));if(!ut["units.txt"])throw new Error("this file has no phonemizer tables: make one with pack.mjs");let r=s.files["phonemizer/"+Mn],n=r?vn(await Nn(r)):new Map(t("lexicon.tsv").split(`\n`).filter(Boolean).map(o=>{let a=o.indexOf("	");return[o.slice(0,a),o.slice(a+1)]})),i=new _t(JSON.parse(t("g2p.json")),o=>s.tensors["g2p/"+o]);return new cs({lexicon:n,align:JSON.parse(t("align.json")),model:i,homographs:JSON.parse(t("homographs.json"))})}var di=/(?:\\b(?:mr|mrs|ms|dr|prof|sr|jr|st|vs|etc|no|inc|ltd|co|e\\.g|i\\.e|a\\.m|p\\.m)|\\b[A-Z])\\.$/i;function gi(s){let e=[],t="";for(let r of s.replace(/\\s+/g," ").trim().split(/(?<=[.!?\u2026]["\')\\]]?)\\s+(?=["\'(\\[]?[A-Z0-9])/))t=t?t+" "+r:r,di.test(t)||(e.push(t),t="");return t&&e.push(t),e.filter(r=>/[\\p{L}\\p{N}]/u.test(r))}function mi(s){let e=s.replace(/\\s+$/,"");if(!e)return s;let t=e.split(/\\s+/).pop();return(/[\\p{L}\\p{N}]/u.test(t)?/[.!?\u2026,;:]["\'\u201D\u2019)\\]\xBB]*$/.test(t):/[.!?\u2026]/.test(t)||/^[,;:]$/.test(t))?s:e+"."}function On(s,e,t){let r=n=>{let i;try{i=e.phonemize(n)}catch(u){if(u.message!=="the text has nothing to pronounce")throw u;return[]}if(i.ids.length<=t){let u=i.symbols.map((p,c)=>["","\\u02C8","\\u02CC"][i.stress[c]]+p).slice(1,-1).join(" ");return[{ids:i.ids,stress:i.stress,phonemes:u}]}let o=n.split(/(?<=[,;:\u2014])\\s+/);if(o.length>1)return o.flatMap(r);let a=n.split(" ");if(a.length<2)return[];let l=Math.ceil(a.length/2);return[...r(a.slice(0,l).join(" ")),...r(a.slice(l).join(" "))]};return gi(mi(s)).flatMap(r)}var Fe,Cn,hs=0,wi=()=>new Promise(s=>setTimeout(s,0));async function bi(s,e){if(s.type==="load"){let n=bs(s.buffer);Fe=new nt(n),Cn=await In(n),e({type:"ready",voices:Fe.voices,rate:Fe.config.sample_rate});return}if(s.type==="stop"){hs+=1;return}if(s.type!=="speak")return;let t=++hs;if(!Fe)return e({type:"error",id:s.id,message:"the English voice is not loaded"});let r=On(s.text,Cn,Fe.config.max_tokens-12);if(!r.length)return e({type:"chunk",id:s.id,audio:new Float32Array(0),last:!0});for(let n=0;n<r.length;n++){if(await wi(),t!==hs)return;let{audio:i}=Fe.synthesize(r[n].ids,r[n].stress,{voice:s.voice,speed:s.speed,seed:n});e({type:"chunk",id:s.id,audio:i,last:n===r.length-1},[i.buffer])}}typeof self<"u"&&typeof self.postMessage=="function"&&typeof window>"u"&&(self.onmessage=({data:s})=>bi(s,(e,t)=>self.postMessage(e,t??[])).catch(e=>self.postMessage({type:"error",id:s?.id,message:String(e?.message??e)})));})();\n' : "";
function apply(ctx) {
  const React = ctx.react;
  const h = React.createElement;
  const synth = globalThis.speechSynthesis;
  const ui = ctx.reflect?.get?.("ui");
  let settings = loadSettings();
  const getSettings = () => settings;
  const setSettings = (next) => {
    settings = next;
    saveSettings(next);
  };
  const request = (options) => ctx.host.request(options);
  const model = englishModelLoader(ctx.host.requestBytes ? (options) => ctx.host.requestBytes(options) : void 0);
  const server = serverEngine(request);
  const engines = {
    fr: server,
    best: server,
    en: localEngine({ workerSource: WORKER_SOURCE, loadModel: () => model.load() }),
    mac: macEngine(synth)
  };
  const fallbackLang = (globalThis.navigator?.language ?? "en").startsWith("fr") ? "fr" : "en";
  const speaker = createSpeaker({ engines, player: createPlayer(), settings: getSettings, fallbackLang });
  ctx.effect?.(() => () => {
    speaker.stop();
    engines.en.stop();
  });
  const { Speaker, Stop } = icons(h);
  function Read({ message, close }) {
    React.useEffect(() => {
      speaker.speak(message.id, message.content, close);
      return void 0;
    }, []);
    return null;
  }
  ctx.conversation.registerMessageAction({
    id: "read-aloud",
    title: "Read aloud",
    icon: Speaker,
    placement: "toolbar",
    matches: (message) => !message.diff && cleanText(message.content).length > 0,
    component: Read,
    marker: stopMarker(React, speaker, Stop)
  });
  ctx.settingsCards.register({
    id: "voice",
    title: "Voice",
    component: settingsCard(React, { ui, speaker, getSettings, setSettings, engines, model, synth })
  });
}
export {
  apply,
  inject
};

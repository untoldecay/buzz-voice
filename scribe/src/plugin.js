// Scribe: a Buzz 1.0 plugin agent that writes down what its owner says in a huddle.
//
// Create an agent with the Scribe harness and add it to a huddle: it hears only
// its owner's microphone (Buzz gives an agent no one else's audio) and posts
// each finished sentence in the huddle's channel. Speech to text runs on this
// computer: our own wasm build of TinyASR (github.com/dkaraush/tinyasr), in a
// Web Worker. Its models are downloaded once from voice.decaylab.com. Each
// person who wants their words written down runs their own Scribe. Scribe is
// also a speech provider (Settings → Speech to text), on this computer. Built into
// scribe-plugin/plugin.js by build.mjs.

import { createModelStore } from "./models.js";
import { createClock, createRecognizer, formatLine } from "./recognizer.js";
import { speechProvider } from "./speech.js";
import { settingsCard } from "./ui.js";

export const inject = ["react", "agents", "settingsCards", "host", "speech"];

/* global __ASR_WORKER__, __ASR_WASM__, __ASR_WASM_RELAXED__ */
const WORKER_SOURCE = typeof __ASR_WORKER__ === "string" ? __ASR_WORKER__ : "";
const WASM_BASE64 = typeof __ASR_WASM__ === "string" ? __ASR_WASM__ : "";
const WASM_RELAXED_BASE64 = typeof __ASR_WASM_RELAXED__ === "string" ? __ASR_WASM_RELAXED__ : "";

const SETTINGS = "untoldecay.scribe.settings";
export const DEFAULTS = { lang: "auto", times: true };

export function loadSettings(storage = globalThis.localStorage) {
  try {
    const saved = JSON.parse(storage?.getItem(SETTINGS) ?? "{}");
    return {
      lang: ["auto", "fr", "en"].includes(saved.lang) ? saved.lang : DEFAULTS.lang,
      times: typeof saved.times === "boolean" ? saved.times : DEFAULTS.times,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

function bytes(base64) {
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

/** The relaxed-SIMD build where this WebView supports it, else the plain SIMD one. */
function wasmBytes() {
  if (WASM_RELAXED_BASE64) {
    const relaxed = bytes(WASM_RELAXED_BASE64);
    if (WebAssembly.validate(relaxed)) return relaxed.buffer;
  }
  return bytes(WASM_BASE64).buffer;
}

export function apply(ctx) {
  const React = ctx.react;
  const ui = ctx.reflect?.get?.("ui");
  let settings = loadSettings();
  const models = createModelStore({
    request: (options) => ctx.host.request(options),
    requestBytes: (options) => ctx.host.requestBytes(options),
  });
  const recognizer = createRecognizer({ workerSource: WORKER_SOURCE, wasm: wasmBytes, models });

  let ready = false;
  const readyListeners = new Set();
  const refresh = async () => {
    ready = await models.ready(settings.lang);
    for (const l of readyListeners) l();
    return ready;
  };
  // First use: fetch what the language setting needs, in the background.
  refresh().then((yes) => (yes ? models.prune() : models.ensure(settings.lang).then(refresh))).catch(() => {});

  const setSettings = (next) => {
    settings = next;
    try {
      globalThis.localStorage?.setItem(SETTINGS, JSON.stringify(next));
    } catch {
      // Kept for this session only.
    }
    refresh();
  };
  // Dictation (Settings → Speech to text) gets a recognizer of its own, so it works during a huddle too.
  const dictation = createRecognizer({ workerSource: WORKER_SOURCE, wasm: wasmBytes, models });
  ctx.effect?.(() => () => {
    recognizer.dispose();
    dictation.dispose();
  });
  const subscribeReady = (l) => {
    readyListeners.add(l);
    const off = models.subscribe(l);
    return () => {
      readyListeners.delete(l);
      off();
    };
  };
  ctx.speech?.registerProvider?.(
    speechProvider({
      recognizer: dictation,
      getLang: () => settings.lang,
      isReady: () => ready,
      isLoading: () => models.progress().state === "downloading",
      subscribeReady,
    }),
  );

  ctx.agents.register({
    id: "scribe",
    title: "Scribe",
    description: "Writes down what you say in a huddle, in French or English. Speech to text runs on this computer.",
    defaults: () => ({ config: {} }),
    summary: () => "Writes down what you say in huddles",
    // A huddle invites the agent only once the models are on this computer.
    voiceReady: () => ready,

    // Chat messages: Scribe has nothing to say, it only listens in huddles.
    async run(delivery) {
      try {
        const kit = ctx.agents.harness;
        const conversation = kit && (await kit.conversation(delivery, "thread"));
        if (!conversation) return delivery.ignored?.();
        await kit.reply(delivery.agent, conversation, "I only write down what you say in huddles. Start a huddle with me, or add me to one.");
      } catch {
        delivery.ignored?.();
      }
    },

    async voice(seat) {
      if (seat.agent.protection) throw new Error("Scribe can't listen for a protected agent");
      const lang = settings.lang;
      if (!(await models.ready(lang))) throw new Error("Scribe's speech models are still downloading (Settings → Scribe)");
      await recognizer.prepare(lang);
      seat.signal.throwIfAborted();

      const clock = createClock();
      const withTime = settings.times;
      const fail = (error) => {
        if (!seat.signal.aborted) seat.ended(error instanceof Error ? error : new Error(String(error)));
      };
      const session = recognizer.start(lang, {
        onFinal: ({ text, start }) => void seat.transcript("owner", formatLine(text, clock.at(start), withTime)).catch(fail),
        onError: (message) => fail(new Error(message)),
      });
      // The host aborts the seat before close(), and transcript() posts nothing after that, so a
      // sentence still being recognized when the owner leaves is lost. Free the session at once.
      seat.signal.addEventListener("abort", () => void session.stop(0), { once: true });

      return {
        input(samples) {
          // Borrowed array: copy it before it goes to the worker.
          const frame = Float32Array.from(samples);
          clock.add(frame.length);
          session.push(frame);
        },
        close() {
          return session.stop(0);
        },
      };
    },
  });

  ctx.settingsCards.register({
    id: "scribe",
    title: "Scribe",
    component: settingsCard(React, {
      ui,
      models,
      getSettings: () => settings,
      setSettings,
      ready: () => ready,
      subscribeReady,
      download: () => models.ensure(settings.lang).then(refresh),
    }),
  });
}

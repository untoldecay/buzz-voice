// The speaker: one message read at a time, by the engine chosen for its language.

import { cleanText, detectLang } from "./text.js";

const STORE_KEY = "untoldecay.voice:settings";
const CACHE_SIZE = 30;

export const DEFAULTS = {
  quality: "fast", // "fast": Tiny Voca; "best": Kokoro on the voice server
  rate: 1,
  fallback: true,
  fr: { engine: "tiny", voice: "F1", best: "ff_siwis", macVoice: "" },
  en: { engine: "tiny", voice: "F2", best: "af_heart", macVoice: "" },
};

/** Saved settings over the defaults; v0.1's `voices` become the Mac voices. */
export function normalizeSettings(saved) {
  const s = saved && typeof saved === "object" ? saved : {};
  const lang = (code) => ({
    ...DEFAULTS[code],
    ...(s.voices?.[code] ? { macVoice: s.voices[code] } : {}),
    ...(s[code] && typeof s[code] === "object" ? s[code] : {}),
  });
  return {
    quality: s.quality === "best" ? "best" : DEFAULTS.quality,
    rate: typeof s.rate === "number" ? s.rate : DEFAULTS.rate,
    fallback: typeof s.fallback === "boolean" ? s.fallback : DEFAULTS.fallback,
    fr: lang("fr"),
    en: lang("en"),
  };
}

export function loadSettings(storage = globalThis.localStorage) {
  try {
    return normalizeSettings(JSON.parse(storage.getItem(STORE_KEY) ?? "{}"));
  } catch {
    return normalizeSettings({});
  }
}

export function saveSettings(settings, storage = globalThis.localStorage) {
  try {
    storage.setItem(STORE_KEY, JSON.stringify(settings));
  } catch {
    // Settings then last for this session only.
  }
}

/**
 * engines: { fr, en, best, mac }, where fr, en and best (Kokoro, both languages) hand audio to `play`
 * and mac speaks itself.
 * Recent clips stay in memory (never on disk) so a replay starts at once.
 */
export function createSpeaker({ engines, player, settings, fallbackLang = "en" }) {
  let current; // { messageId, phase, token, finish, controller }
  let token = 0;
  let lastError = "";
  const listeners = new Set();
  const cache = new Map();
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
        current = undefined;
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
    const mac = () =>
      engines.mac.read(text, { lang, voiceURI: choice.macVoice, speed: s.rate }, { signal, onStart: playing });

    try {
      if (choice.engine !== "tiny" || !engine) {
        await mac();
      } else {
        const key = [lang, voice, s.rate, text].join("\u0000");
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
              },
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
    },
  };
}

// Engines: each reads a text and hands audio to `play`, or speaks it itself.
//
//   read(text, options, { play, signal }) -> Promise, resolved once all audio is handed over
//   (the Mac engine resolves when it has finished speaking).

import { base64Bytes, decodeWav } from "./audio.js";
import { chunks, pickVoice } from "./text.js";

export const SERVER = "https://voice.decaylab.com";
export const ENGLISH_MODEL = {
  url: SERVER + "/v1/models/tiny-voca-js.gguf",
  sha256: "8436ad1c9b57c3533c925588a1b3563f906079a89c081ac0bec9f31ad6e28653",
  bytes: 7988384,
};

export const FRENCH_VOICES = [
  { id: "F1", label: "Femme · F1" },
  { id: "GF2", label: "Femme · GF2" },
  { id: "SW", label: "Femme · SW (studio)" },
  { id: "M1", label: "Homme · M1" },
  { id: "NM", label: "Homme · NM" },
];
export const ENGLISH_VOICES = [
  { id: "F2", label: "Female · F2" },
  { id: "M2", label: "Male · M2" },
];
/** Best quality: Kokoro's voices, made by the voice server for both languages. */
export const BEST_VOICES = {
  fr: [{ id: "ff_siwis", label: "Femme · Siwis" }],
  en: [
    { id: "af_heart", label: "Female · Heart (US)" },
    { id: "af_bella", label: "Female · Bella (US)" },
    { id: "bf_emma", label: "Female · Emma (UK)" },
    { id: "am_michael", label: "Male · Michael (US)" },
    { id: "am_fenrir", label: "Male · Fenrir (US)" },
  ],
};

const FIRST = 90; // characters in the first piece sent to the server

function serverError(response) {
  try {
    return JSON.parse(response.body).error || `voice server answered ${response.status}`;
  } catch {
    return `voice server answered ${response.status}`;
  }
}

/** Voices made by the voice server (French, and Best quality), one sentence group at a time. */
export function serverEngine(request, origin = SERVER) {
  return {
    async read(text, { voice, speed }, { play, signal }) {
      // A short first piece, so reading starts sooner; the next ones are made while it plays.
      const pieces = chunks(text);
      if (pieces[0]?.length > FIRST) pieces.splice(0, 1, ...chunks(pieces[0], FIRST));
      for (const piece of pieces) {
        if (signal.aborted) return;
        const response = await request({
          url: origin + "/v1/speak",
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: piece, voice, speed }),
          timeoutMs: 30000,
        });
        if (signal.aborted) return;
        if (response.status === 422) continue; // nothing to pronounce in this piece
        if (response.status !== 200) throw new Error(serverError(response));
        const { audio, rate } = decodeWav(base64Bytes(JSON.parse(response.body).audio));
        play(audio, rate);
      }
    },
    async check() {
      const response = await request({ url: origin + "/v1/voices", timeoutMs: 8000 });
      if (response.status !== 200) throw new Error(serverError(response));
      return JSON.parse(response.body);
    },
  };
}

/** English, made on this computer by tiny-voca's JS engine in a Web Worker. */
export function localEngine({ workerSource, loadModel, makeWorker }) {
  let worker;
  let starting;
  let next = 0;
  const pending = new Map();

  const create =
    makeWorker ??
    (() => new Worker(URL.createObjectURL(new Blob([workerSource], { type: "text/javascript" }))));

  function start() {
    starting ??= (async () => {
      const buffer = await loadModel();
      worker = create();
      return new Promise((resolve, reject) => {
        worker.onmessage = ({ data }) => {
          if (data.type === "ready") return resolve(data);
          if (data.type === "error" && data.id === undefined) return reject(new Error(data.message));
          pending.get(data.id)?.(data);
        };
        worker.onerror = (event) => reject(new Error(event.message || "the English voice failed to start"));
        worker.postMessage({ type: "load", buffer }, [buffer]);
      });
    })().catch((error) => {
      starting = undefined;
      worker?.terminate?.();
      worker = undefined;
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
      worker = undefined;
      starting = undefined;
    },
  };
}

export function voicesReady(synth) {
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

/** The voices of this Mac (Web Speech API); speaks by itself. */
export function macEngine(synth) {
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
    },
  };
}

// ── English model cache ──

const DB = "untoldecay.voice";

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

export async function sha256Hex(buffer) {
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The English model: from this computer's cache, else downloaded once and checked. */
export function englishModelLoader(requestBytes, model = ENGLISH_MODEL) {
  const key = "tiny-voca-js@" + model.sha256.slice(0, 16);
  return {
    async cached() {
      try {
        return !!(await idb("readonly", (store) => store.getKey(key)));
      } catch {
        return false;
      }
    },
    async load() {
      try {
        const saved = await idb("readonly", (store) => store.get(key));
        if (saved) return saved.slice(0);
      } catch {
        // No cache: download.
      }
      if (!requestBytes) throw new Error("this Buzz cannot download the English voice");
      const response = await requestBytes({ url: model.url, maxBytes: 16777216, timeoutMs: 30000 });
      if (response.status !== 200) throw new Error(`English voice download failed (${response.status})`);
      const bytes = response.body;
      const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      if ((await sha256Hex(buffer)) !== model.sha256) throw new Error("the English voice download is corrupt");
      try {
        await idb("readwrite", (store) => store.put(buffer.slice(0), key));
      } catch {
        // Downloaded again next session.
      }
      return buffer;
    },
  };
}

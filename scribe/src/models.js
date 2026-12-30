// TinyASR's model files: downloaded once from the voice server in 8 MiB parts
// (a Buzz plugin gets at most 16 MiB per request), each part checked by its
// sha256, the whole file checked too, then kept in this computer's IndexedDB.

export const SERVER = "https://voice.decaylab.com";
const DB = "untoldecay.scribe";

/** The files each language setting needs. */
export function filesFor(lang) {
  const asr = { fr: ["fr-de.tzf"], en: ["en-es-it-pt.tzf"], auto: ["fr-de.tzf", "en-es-it-pt.tzf"] }[lang] ?? [];
  return [...asr, "silero_vad.onnx", ...(lang === "auto" ? ["tinylid.bin"] : [])];
}

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore("files");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idb(mode, run) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("files", mode);
      const req = run(tx.objectStore("files"));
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

const keyOf = (name, info) => `${name}@${info.sha256.slice(0, 16)}`;

/**
 * Downloads and caches the model files. `request` is ctx.host.request (the
 * index, as text), `requestBytes` ctx.host.requestBytes (the parts).
 */
export function createModelStore({ request, requestBytes }) {
  let index;
  let progress = { state: "idle" };
  const listeners = new Set();
  const set = (next) => {
    progress = next;
    for (const l of listeners) l();
  };

  async function getIndex() {
    if (index) return index;
    const response = await request({ url: `${SERVER}/v1/models/tinyasr`, timeoutMs: 8000 });
    if (response.status !== 200) throw new Error(`the voice server answered ${response.status}`);
    index = JSON.parse(response.body);
    return index;
  }

  async function cachedNames() {
    try {
      return new Set((await idb("readonly", (store) => store.getAllKeys())) ?? []);
    } catch {
      return new Set();
    }
  }

  async function download(name, info, done, total) {
    const whole = new Uint8Array(info.bytes);
    for (let n = 0; n < info.parts.length; n++) {
      let response;
      for (let attempt = 0; ; attempt++) {
        try {
          response = await requestBytes({ url: `${SERVER}/v1/models/tinyasr/${name}/${n}`, maxBytes: 16777216, timeoutMs: 30000 });
          if (response.status === 200) break;
          if (response.status === 429) throw new Error("too many model downloads from this address, try in an hour");
          throw new Error(`the voice server answered ${response.status}`);
        } catch (e) {
          if (attempt >= 2 || /too many/.test(String(e?.message))) throw e;
        }
      }
      const bytes = response.body;
      const part = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      if ((await sha256Hex(part)) !== info.parts[n]) throw new Error(`${name} part ${n + 1} arrived damaged, try again`);
      whole.set(new Uint8Array(part), n * index.part_bytes);
      done += part.byteLength;
      set({ state: "downloading", done, total });
    }
    if ((await sha256Hex(whole.buffer)) !== info.sha256) throw new Error(`${name} arrived damaged, try again`);
    await idb("readwrite", (store) => store.put(whole.buffer, keyOf(name, info)));
    return done;
  }

  let pending;
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    progress: () => progress,

    /** Whether every file for `lang` is on this computer. */
    async ready(lang) {
      try {
        const idx = await getIndex();
        const have = await cachedNames();
        return filesFor(lang).every((name) => idx.files[name] && have.has(keyOf(name, idx.files[name])));
      } catch {
        return false;
      }
    },

    /** Downloads what `lang` still needs (one download at a time). */
    ensure(lang) {
      pending ??= (async () => {
        try {
          const idx = await getIndex();
          const have = await cachedNames();
          const missing = filesFor(lang).filter((name) => !have.has(keyOf(name, idx.files[name] ?? { sha256: "" })));
          for (const name of missing) if (!idx.files[name]) throw new Error(`the voice server has no ${name}`);
          const total = missing.reduce((sum, name) => sum + idx.files[name].bytes, 0);
          let done = 0;
          if (total) set({ state: "downloading", done, total });
          for (const name of missing) done = await download(name, idx.files[name], done, total);
          set({ state: "ready" });
        } catch (e) {
          set({ state: "error", message: String(e?.message ?? e) });
          throw e;
        } finally {
          pending = undefined;
        }
      })();
      return pending;
    },

    /** The files for `lang`, as {name: ArrayBuffer}. */
    async load(lang) {
      const idx = await getIndex();
      const out = {};
      for (const name of filesFor(lang)) {
        const buffer = await idb("readonly", (store) => store.get(keyOf(name, idx.files[name])));
        if (!buffer) throw new Error(`${name} is not downloaded yet`);
        out[name] = buffer;
      }
      return out;
    },

    /** Removes files no setting uses anymore (old versions). */
    async prune() {
      try {
        const idx = await getIndex();
        const keep = new Set(Object.entries(idx.files).map(([name, info]) => keyOf(name, info)));
        const have = await cachedNames();
        for (const key of have) if (!keep.has(key)) await idb("readwrite", (store) => store.delete(key));
      } catch {
        // Next time.
      }
    },
  };
}

// Scribe tests. Unit tests always run. The end-to-end test runs the built
// plugin against a voice server and a WAV clip:
//   SCRIBE_SERVER=http://127.0.0.1:18001 SCRIBE_CLIP=path/to/clip.wav SCRIBE_TEXT="expected words" node --test
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { filesFor } from "./src/models.js";
import { createClock, formatLine } from "./src/recognizer.js";
import { loadSettings } from "./src/plugin.js";

test("each language setting downloads only what it needs", () => {
  assert.deepEqual(filesFor("fr"), ["fr-de.tzf", "silero_vad.onnx"]);
  assert.deepEqual(filesFor("en"), ["en-es-it-pt.tzf", "silero_vad.onnx"]);
  assert.deepEqual(filesFor("auto"), ["fr-de.tzf", "en-es-it-pt.tzf", "silero_vad.onnx", "tinylid.bin"]);
});

test("settings fall back to auto language with times", () => {
  const storage = (value) => ({ getItem: () => value });
  assert.deepEqual(loadSettings(storage(null)), { lang: "auto", times: true });
  assert.deepEqual(loadSettings(storage('{"lang":"fr","times":false}')), { lang: "fr", times: false });
  assert.deepEqual(loadSettings(storage('{"lang":"de"}')), { lang: "auto", times: true });
  assert.deepEqual(loadSettings(storage("{broken")), { lang: "auto", times: true });
});

test("the clock maps audio time to the wall clock, even across gaps", () => {
  const clock = createClock(48000);
  clock.add(48000, 1000); // 1 s of audio arriving at t=1000 ms
  clock.add(48000, 2000);
  clock.add(48000, 10000); // a gap: the next second arrived 8 s later
  assert.equal(clock.at(0.5), 1500);
  assert.equal(clock.at(1.25), 2250);
  assert.equal(clock.at(2.5), 10500);
});

test("lines start with the sentence's time when asked", () => {
  const ms = new Date(2026, 11, 30, 14, 3, 7).getTime();
  assert.equal(formatLine(" Bonjour à tous. ", ms, true), "[14:03:07] Bonjour à tous.");
  assert.equal(formatLine(" Bonjour à tous. ", ms, false), "Bonjour à tous.");
});

// ── End to end ──

function fakeIndexedDb() {
  const stores = new Map();
  const request = (run) => {
    const req = {};
    queueMicrotask(() => {
      req.result = run();
      req.onsuccess?.();
    });
    return req;
  };
  return {
    open() {
      const db = {
        createObjectStore: (name) => stores.set(name, new Map()),
        transaction(name) {
          const store = stores.get(name);
          const tx = {
            objectStore: () => ({
              get: (k) => request(() => store.get(k)),
              put: (v, k) => request(() => void store.set(k, v)),
              delete: (k) => request(() => void store.delete(k)),
              getAllKeys: () => request(() => [...store.keys()]),
              getKey: (k) => request(() => (store.has(k) ? k : undefined)),
            }),
          };
          setTimeout(() => tx.oncomplete?.(), 0);
          return tx;
        },
        close() {},
      };
      return request(() => {
        if (!stores.size) {
          const upgrade = { result: db };
          db.createObjectStore("files");
          return upgrade.result;
        }
        return db;
      });
    },
  };
}

/** A Worker that runs its blob source in this thread (enough for one worker). */
function fakeWorkerClass(blobs) {
  return class {
    constructor(url) {
      const self = { postMessage: (data) => setTimeout(() => this.onmessage?.({ data }), 0) };
      new Function("self", "window", "module", blobs.get(url))(self, undefined, undefined);
      this.self = self;
    }
    postMessage(data) {
      setTimeout(() => this.self.onmessage({ data }), 0);
    }
    terminate() {}
  };
}

function wav48k(path) {
  const b = readFileSync(path);
  const rate = b.readUInt32LE(24);
  let off = 12;
  while (b.toString("ascii", off, off + 4) !== "data") off += 8 + b.readUInt32LE(off + 4);
  const n = b.readUInt32LE(off + 4) / 2;
  const src = new Float32Array(n);
  for (let i = 0; i < n; i++) src[i] = b.readInt16LE(off + 8 + i * 2) / 32768;
  const out = new Float32Array(Math.floor((n * 48000) / rate));
  for (let i = 0; i < out.length; i++) {
    const x = (i * rate) / 48000;
    const j = Math.floor(x);
    out[i] = src[j] + (src[Math.min(j + 1, n - 1)] - src[j]) * (x - j);
  }
  return out;
}

const words = (s) => s.toLowerCase().replace(/\[\d\d:\d\d:\d\d\]/g, "").replace(/[^\p{L}\p{N}' ]/gu, " ").split(/\s+/).filter(Boolean);

test("end to end: a huddle seat posts what its owner said", { skip: !process.env.SCRIBE_SERVER, timeout: 300000 }, async () => {
  const server = process.env.SCRIBE_SERVER;
  const toServer = (url) => url.replace("https://voice.decaylab.com", server);
  const blobs = new Map();
  globalThis.indexedDB = fakeIndexedDb();
  globalThis.Blob = class {
    constructor(parts) {
      this.text = parts.join("");
    }
  };
  URL.createObjectURL = (blob) => {
    const url = `blob:${blobs.size}`;
    blobs.set(url, blob.text);
    return url;
  };
  URL.revokeObjectURL = () => {};
  globalThis.Worker = fakeWorkerClass(blobs);
  globalThis.localStorage = { getItem: () => null, setItem() {} };

  const plugin = await import("../scribe-plugin/plugin.js");
  let type;
  const ctx = {
    react: { createElement() {} },
    agents: { register: (t) => (type = t) },
    settingsCards: { register() {} },
    host: {
      async request({ url }) {
        const r = await fetch(toServer(url));
        return { status: r.status, body: await r.text() };
      },
      async requestBytes({ url }) {
        const r = await fetch(toServer(url));
        return { status: r.status, body: new Uint8Array(await r.arrayBuffer()) };
      },
    },
  };
  plugin.apply(ctx);
  assert.equal(type.id, "scribe");
  const start = Date.now();
  while (!type.voiceReady()) {
    assert.ok(Date.now() - start < 240000, "models never downloaded");
    await new Promise((r) => setTimeout(r, 200));
  }

  const posted = [];
  const abort = new AbortController();
  const seat = {
    agent: { key: "a", name: "Scribe" },
    conversation: { channelId: "room" },
    signal: abort.signal,
    transcript: async (speaker, text) => void posted.push([speaker, text]),
    output: async () => {},
    ended: (e) => posted.push(["ended", String(e)]),
  };
  const connection = await type.voice(seat);
  const audio = wav48k(process.env.SCRIBE_CLIP);
  const silence = new Float32Array(48000 * 4);
  for (const clip of [audio, silence]) {
    for (let i = 0; i < clip.length; i += 480) {
      connection.input(Array.from(clip.subarray(i, i + 480)));
      if (i % 4800 === 0) await new Promise((r) => setTimeout(r, 0));
    }
  }
  const until = Date.now() + 30000;
  while (!posted.length && Date.now() < until) await new Promise((r) => setTimeout(r, 200));
  abort.abort();
  await connection.close();

  assert.ok(posted.length, "nothing was posted");
  assert.ok(posted.every(([speaker]) => speaker === "owner"), JSON.stringify(posted));
  assert.match(posted[0][1], /^\[\d\d:\d\d:\d\d\] /);
  const heard = words(posted.map(([, t]) => t).join(" "));
  const expected = words(process.env.SCRIBE_TEXT ?? "");
  const hits = expected.filter((w) => heard.includes(w)).length;
  console.log("posted:", posted.map(([, t]) => t));
  assert.ok(hits / expected.length > 0.8, `heard ${hits} of ${expected.length} words`);
});

test("dictation: partials become appended deltas, commits and finals complete items", async () => {
  const { createItems } = await import("./src/speech.js");
  const events = [];
  const items = createItems((e) => events.push(e));
  items.partial("Bonjour");
  items.partial("Bonjour à tous");
  items.commit(); // Buzz commits after a pause in new text
  items.partial("Bonjour à tous, comment");
  items.partial("Bonjour à tous, comment ça va"); // same recognizer sentence, new item
  items.final("Bonjour à tous, comment ça va ?");
  items.commit(); // nothing new
  items.final("Merci."); // a final with no partial before it
  const short = events.map((e) => [e.type.split(".").pop(), e.item_id, e.delta ?? e.transcript ?? e.error?.code]);
  assert.deepEqual(short, [
    ["delta", "scribe_1", "Bonjour"],
    ["delta", "scribe_1", " à tous"],
    ["committed", "scribe_1", undefined],
    ["completed", "scribe_1", "Bonjour à tous"],
    ["delta", "scribe_2", "comment"],
    ["delta", "scribe_2", " ça va"],
    ["completed", "scribe_2", "comment ça va ?"],
    ["error", undefined, "input_audio_buffer_commit_empty"],
    ["delta", "scribe_3", "Merci."],
    ["completed", "scribe_3", "Merci."],
  ]);
});

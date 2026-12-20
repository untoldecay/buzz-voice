import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { cleanText, chunks, detectLang, pickVoice } from "./src/text.js";
import { decodeWav } from "./src/audio.js";
import { englishModelLoader, localEngine, serverEngine } from "./src/engines.js";
import { createSpeaker, normalizeSettings, DEFAULTS } from "./src/speaker.js";
import { handle } from "./src/english-worker.js";
import { apply, inject } from "./plugin/plugin.js";

const tick = () => new Promise((r) => setTimeout(r, 0));

function wavBytes(samples, rate = 24000) {
  const view = new DataView(new ArrayBuffer(44 + 2 * samples.length));
  const text = (at, s) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF"); view.setUint32(4, 36 + 2 * samples.length, true); text(8, "WAVEfmt ");
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, 2 * rate, true); view.setUint16(32, 2, true);
  view.setUint16(34, 16, true); text(36, "data"); view.setUint32(40, 2 * samples.length, true);
  samples.forEach((s, i) => view.setInt16(44 + 2 * i, Math.round(s * 32767), true));
  return new Uint8Array(view.buffer);
}
const b64 = (bytes) => Buffer.from(bytes).toString("base64");

function fakePlayer() {
  return {
    played: [],
    enqueue(audio, rate, onStart) {
      this.played.push([audio, rate]);
      onStart?.();
    },
    drained: () => Promise.resolve(),
    stopped: 0,
    stop() {
      this.stopped += 1;
    },
  };
}

const VOICES = [
  { name: "Thomas", lang: "fr-FR", voiceURI: "thomas", localService: true, default: false },
  { name: "Audrey (Premium)", lang: "fr-FR", voiceURI: "audrey-premium", localService: true, default: false },
  { name: "Ava (Enhanced)", lang: "en-US", voiceURI: "ava-enhanced", localService: true, default: false },
];

test("manifest: only keys Buzz accepts, the voice server declared", () => {
  const m = JSON.parse(readFileSync(new URL("./plugin/manifest.json", import.meta.url)));
  assert.deepEqual(Object.keys(m).sort(), ["apiVersion", "description", "host", "id", "name"]);
  assert.deepEqual(m.host, { networkOrigins: ["https://voice.decaylab.com"] });
});

test("text: clean, language, chunks, Mac voice choice", () => {
  assert.equal(
    cleanText("## Done\n\n**Pushed** [the fix](https://x.y/z) to `main`.\n```sh\nrm -rf /\n```\nSee https://a.b nostr:npub1abc0"),
    "Done\nPushed the fix to main.\n(code)\nSee link",
  );
  assert.equal(detectLang("Le déploiement est terminé, je vérifie les logs."), "fr");
  assert.equal(detectLang("The deploy is done and I will check the logs."), "en");
  const parts = chunks(`First. Second! ${"word ".repeat(100)}`, 50);
  assert.ok(parts.every((p) => p.length <= 50));
  assert.equal(pickVoice(VOICES, "fr", undefined).voiceURI, "audrey-premium");
  assert.equal(pickVoice(VOICES, "fr", "thomas").voiceURI, "thomas");
});

test("decodeWav reads 16-bit PCM", () => {
  const { audio, rate } = decodeWav(wavBytes([0, 0.5, -0.5, 0.25]));
  assert.equal(rate, 24000);
  assert.deepEqual([...audio].map((x) => Math.round(x * 100) / 100), [0, 0.5, -0.5, 0.25]);
  assert.throws(() => decodeWav(new Uint8Array(44)), /not a WAV/);
});

test("server engine posts each piece and plays what comes back", async () => {
  const calls = [];
  const request = async (o) => {
    calls.push(o);
    const { text } = JSON.parse(o.body);
    if (text.startsWith("Rien")) return { status: 422, body: '{"error":"nothing to pronounce"}' };
    return { status: 200, body: JSON.stringify({ format: "wav", audio: b64(wavBytes([0.1, 0.2])) }) };
  };
  const played = [];
  const fr = serverEngine(request, "https://voice.test");
  await fr.read("Bonjour à tous. Rien. Au revoir.", { voice: "M1", speed: 1.1 }, {
    play: (a, r) => played.push([a.length, r]),
    signal: new AbortController().signal,
  });
  assert.equal(calls[0].url, "https://voice.test/v1/speak");
  assert.equal(calls[0].method, "POST");
  assert.deepEqual(JSON.parse(calls[0].body), { text: "Bonjour à tous. Rien. Au revoir.", voice: "M1", speed: 1.1 });
  assert.deepEqual(played, [[2, 24000]]);

  calls.length = 0;
  const long = "Voici le point de la semaine sur le relais. " + "Les agents ont répondu à toutes les demandes. ".repeat(6);
  await fr.read(long, { voice: "ff_siwis", speed: 1 }, { play() {}, signal: new AbortController().signal });
  const sent = calls.map((c) => JSON.parse(c.body).text);
  assert.ok(sent[0].length <= 90, "a short first piece, so reading starts sooner");
  assert.ok(sent.length >= 3);
  assert.equal(sent.join(" "), long.trim());

  const down = serverEngine(async () => ({ status: 503, body: '{"error":"busy, try again"}' }));
  await assert.rejects(down.read("Salut.", {}, { play() {}, signal: new AbortController().signal }), /busy/);
});

test("speaker: French through Tiny Voca, replay from memory, fallback to Mac voices", async () => {
  let reads = 0;
  const engines = {
    fr: {
      async read(text, opts, { play }) {
        reads += 1;
        assert.equal(opts.voice, "GF2");
        play(new Float32Array(4), 24000);
      },
    },
    en: { async read() { throw new Error("model missing"); } },
    mac: { macCalls: [], async read(text, opts) { this.macCalls.push(opts.lang); } },
  };
  const player = fakePlayer();
  const s = normalizeSettings({ fr: { voice: "GF2" } });
  const sp = createSpeaker({ engines, player, settings: () => s });
  const ended = [];
  await sp.speak("m1", "Bonjour, le serveur est prêt et ça marche.", () => ended.push("m1"));
  await sp.speak("m1", "Bonjour, le serveur est prêt et ça marche.", () => ended.push("m1 again"));
  assert.equal(reads, 1, "the replay comes from memory");
  assert.equal(player.played.length, 2);
  assert.deepEqual(ended, ["m1", "m1 again"]);

  await sp.speak("m2", "The build is green and the deploy is live.", () => ended.push("m2"));
  assert.deepEqual(engines.mac.macCalls, ["en"]);
  assert.equal(sp.lastError(), "model missing");
  assert.equal(sp.state(), undefined);
});

test("speaker: Stop ends the reading at once and a late engine changes nothing", async () => {
  let release;
  const engines = {
    fr: { read: (t, o, { signal }) => new Promise((r) => { release = r; signal.addEventListener("abort", r); }) },
    en: { read: async () => {} },
    mac: { read: async () => {} },
  };
  const player = fakePlayer();
  const sp = createSpeaker({ engines, player, settings: () => DEFAULTS });
  const ended = [];
  const running = sp.speak("m1", "Une longue réponse de l'agent, très détaillée.", () => ended.push("m1"));
  await tick();
  assert.deepEqual(sp.state()?.messageId, "m1");
  assert.equal(sp.state().phase, "preparing");
  sp.stop();
  assert.deepEqual(ended, ["m1"]);
  release?.();
  await running;
  assert.deepEqual(ended, ["m1"]);
  assert.ok(player.stopped >= 1);
});

test("speaker: Best quality reads both languages through the server's Kokoro voices", async () => {
  const calls = [];
  const engines = {
    fr: { async read() { throw new Error("Fastest French used"); } },
    en: { async read() { throw new Error("Fastest English used"); } },
    best: { async read(text, opts, { play }) { calls.push(opts.voice); play(new Float32Array(4), 24000); } },
    mac: { async read() { throw new Error("Mac used"); } },
  };
  const s = normalizeSettings({ quality: "best", en: { best: "bf_emma" } });
  const sp = createSpeaker({ engines, player: fakePlayer(), settings: () => s });
  await sp.speak("m1", "Bonjour, le serveur est prêt et ça marche.");
  await sp.speak("m2", "The build is green and the deploy is live.");
  assert.deepEqual(calls, ["ff_siwis", "bf_emma"]);
  assert.equal(sp.lastError(), "");
});

test("settings: quality is fast unless saved as best; older settings get the best voices", () => {
  assert.equal(normalizeSettings({}).quality, "fast");
  assert.equal(normalizeSettings({ quality: "loud" }).quality, "fast");
  const old = normalizeSettings({ fr: { engine: "tiny", voice: "SW", macVoice: "" } });
  assert.equal(old.fr.voice, "SW");
  assert.equal(old.fr.best, "ff_siwis");
  assert.equal(old.en.best, "af_heart");
});

test("settings from v0.1 keep their Mac voices", () => {
  const s = normalizeSettings({ rate: 1.2, voices: { fr: "thomas" } });
  assert.equal(s.rate, 1.2);
  assert.equal(s.fr.macVoice, "thomas");
  assert.equal(s.fr.engine, "tiny");
  assert.equal(s.en.voice, "F2");
});

test("English model: checked against its hash", async () => {
  const good = new TextEncoder().encode("model");
  const sha = "1c5ae15cbc3b3c7a2ae22db5e3cf3e9b51bcb3d3f2a0d8d5a0d4b0e1b8a2f0a1";
  const loader = englishModelLoader(async () => ({ status: 200, body: good }), { url: "https://v/m", sha256: sha, bytes: 5 });
  await assert.rejects(loader.load(), /corrupt/);
  const failing = englishModelLoader(async () => ({ status: 404, body: new Uint8Array() }), { url: "https://v/m", sha256: sha });
  await assert.rejects(failing.load(), /404/);
});

const MODEL = new URL("./.models/tiny-voca-js.gguf", import.meta.url);
test("English: the real model speaks through the worker code", { skip: !existsSync(MODEL) && "no .models/tiny-voca-js.gguf" }, async () => {
  const fakeWorker = () => {
    const w = {
      postMessage(data) {
        handle(data, (m) => setTimeout(() => w.onmessage({ data: m }), 0)).catch((e) =>
          w.onmessage({ data: { type: "error", id: data.id, message: e.message } }),
        );
      },
      terminate() {},
    };
    return w;
  };
  const buffer = new Uint8Array(readFileSync(MODEL)).buffer;
  const en = localEngine({ loadModel: async () => buffer, makeWorker: fakeWorker });
  const chunksPlayed = [];
  await en.read("Hello there. The build passed.", { voice: "M2", speed: 1 }, {
    play: (audio, rate) => chunksPlayed.push([audio.length, rate]),
    signal: new AbortController().signal,
  });
  assert.equal(chunksPlayed.length, 2);
  assert.ok(chunksPlayed.every(([n, r]) => n > 10000 && r === 24000));
});

test("built plugin: registers its action and settings card", () => {
  const reg = {};
  apply({
    react: { createElement: (t, p, ...c) => ({ t, p, c }), useEffect() {}, useState: (v) => [typeof v === "function" ? v() : v, () => {}], useSyncExternalStore: (_s, g) => g() },
    effect() {},
    host: { request: async () => ({ status: 200, body: "{}" }) },
    conversation: { registerMessageAction: (a) => (reg.action = a) },
    settingsCards: { register: (c) => (reg.card = c) },
  });
  assert.deepEqual(inject, ["react", "conversation", "settingsCards", "host"]);
  assert.equal(reg.action.id, "read-aloud");
  assert.equal(reg.action.placement, "toolbar");
  assert.equal(reg.action.matches({ content: "Hello" }), true);
  assert.equal(reg.action.matches({ content: " " }), false);
  assert.equal(reg.card.id, "voice");
  assert.equal(reg.action.marker({ message: { id: "x" } }), null);
  const page = reg.card.component({ active: () => true });
  const texts = [];
  const walk = (n) => {
    if (n == null || typeof n === "boolean") return;
    if (typeof n === "string") return texts.push(n);
    if (Array.isArray(n)) return n.forEach(walk);
    if (typeof n.t === "function" && n.t.name === "Icon") return;
    walk(n.c);
  };
  walk(page);
  for (const want of ["Voice", "Quality", "Fastest", "Best quality", "French", "English", "Playback", "Engine", "Speed"])
    assert.ok(texts.includes(want), want);
  assert.equal(page.p["aria-label"], "Voice settings");
});

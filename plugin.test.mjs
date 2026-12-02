import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { apply, chunks, cleanText, createSpeaker, detectLang, inject, pickVoice } from "./plugin/plugin.js";

class Utterance {
  constructor(text) {
    this.text = text;
  }
}
globalThis.SpeechSynthesisUtterance = Utterance;

function fakeSynth(voices) {
  return {
    spoken: [],
    cancelled: 0,
    getVoices: () => voices,
    speak(u) {
      this.spoken.push(u);
    },
    cancel() {
      this.cancelled += 1;
      this.spoken = [];
    },
    end() {
      const last = this.spoken[this.spoken.length - 1];
      last?.onend?.();
    },
  };
}

const VOICES = [
  { name: "Thomas", lang: "fr-FR", voiceURI: "thomas", localService: true, default: false },
  { name: "Audrey (Premium)", lang: "fr-FR", voiceURI: "audrey-premium", localService: true, default: false },
  { name: "Samantha", lang: "en-US", voiceURI: "samantha", localService: true, default: true },
  { name: "Ava (Enhanced)", lang: "en-US", voiceURI: "ava-enhanced", localService: true, default: false },
];

const tick = () => new Promise((r) => setTimeout(r, 0));

test("manifest has only the keys Buzz accepts", () => {
  const m = JSON.parse(readFileSync(new URL("./plugin/manifest.json", import.meta.url)));
  assert.deepEqual(Object.keys(m).sort(), ["apiVersion", "description", "id", "name"]);
  assert.match(m.id, /^[a-z][a-z0-9-]*(\.[a-z0-9-]+)*$/);
  assert.equal(m.apiVersion, 1);
});

test("cleanText drops code, links and Markdown marks", () => {
  const md = "## Done\n\n**Pushed** [the fix](https://x.y/z) to `main`.\n\n```sh\nrm -rf /\n```\nSee https://github.com/a/b nostr:npub1abcdef0123";
  assert.equal(cleanText(md), "Done\nPushed the fix to main.\n(code)\nSee link");
  assert.equal(cleanText("> quoted\n- item one\n1. first"), "quoted\nitem one\nfirst");
  assert.equal(cleanText("```\nonly code\n```").trim(), "(code)");
  assert.equal(cleanText(""), "");
});

test("detectLang tells French from English", () => {
  assert.equal(detectLang("Le déploiement est terminé, je vérifie les logs."), "fr");
  assert.equal(detectLang("The deploy is done and I will check the logs."), "en");
  assert.equal(detectLang("OK 👍", "fr"), "fr");
});

test("chunks cut long text at sentences, then spaces", () => {
  const long = "word ".repeat(100).trim();
  const parts = chunks(`First. Second! ${long}`, 50);
  assert.ok(parts.every((p) => p.length <= 50), parts);
  assert.equal(parts[0], "First. Second!");
  assert.equal(parts.join(" ").replace(/\s+/g, " "), `First. Second! ${long}`);
});

test("pickVoice keeps the chosen voice, else the best for the language", () => {
  assert.equal(pickVoice(VOICES, "fr", "thomas").voiceURI, "thomas");
  assert.equal(pickVoice(VOICES, "fr", undefined).voiceURI, "audrey-premium");
  assert.equal(pickVoice(VOICES, "en", "thomas").voiceURI, "ava-enhanced");
  assert.equal(pickVoice(VOICES, "de", undefined), undefined);
});

test("speaker reads in chunks with the language's voice and reports the end", async () => {
  const synth = fakeSynth(VOICES);
  const sp = createSpeaker(synth, () => ({ rate: 1.2, voices: {} }));
  let ended = 0;
  await sp.speak("m1", "Bonjour, le serveur est prêt. " + "et ça marche ".repeat(40), () => ended++);
  assert.ok(synth.spoken.length > 1);
  assert.ok(synth.spoken.every((u) => u.voice.voiceURI === "audrey-premium" && u.rate === 1.2));
  assert.equal(sp.speaking(), "m1");
  synth.end();
  assert.equal(ended, 1);
  assert.equal(sp.speaking(), undefined);
});

test("a new message or Stop ends the current reading even without an engine event", async () => {
  const synth = fakeSynth(VOICES);
  const sp = createSpeaker(synth, () => ({ rate: 1, voices: {} }));
  const ended = [];
  await sp.speak("m1", "First message here.", () => ended.push("m1"));
  await sp.speak("m2", "Second message here.", () => ended.push("m2"));
  assert.deepEqual(ended, ["m1"]);
  assert.equal(sp.speaking(), "m2");
  sp.stop();
  assert.deepEqual(ended, ["m1", "m2"]);
  assert.equal(sp.speaking(), undefined);
  synth.end(); // a late event changes nothing
  assert.deepEqual(ended, ["m1", "m2"]);
});

test("apply registers a toolbar action and a settings card", async () => {
  const synth = fakeSynth(VOICES);
  globalThis.speechSynthesis = synth;
  const effects = [];
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useEffect: (fn) => effects.push(fn),
    useState: (v) => [typeof v === "function" ? v() : v, () => {}],
    useSyncExternalStore: (_sub, get) => get(),
  };
  const reg = {};
  apply({
    react: React,
    effect: () => {},
    conversation: { registerMessageAction: (a) => (reg.action = a) },
    settingsCards: { register: (c) => (reg.card = c) },
  });
  assert.deepEqual(inject, ["react", "conversation", "settingsCards"]);
  const a = reg.action;
  assert.equal(a.placement, "toolbar");
  assert.match(a.id, /^[a-z0-9][a-z0-9._-]*$/);
  assert.equal(a.matches({ content: "Hello there" }), true);
  assert.equal(a.matches({ content: "  " }), false);
  assert.equal(a.matches({ content: "x", diff: { truncated: false } }), false);
  assert.equal(reg.card.id, "voice");

  let closed = 0;
  const msg = { id: "m9", content: "Hello, the build passed." };
  assert.equal(a.component({ message: msg, close: () => closed++ }), null);
  effects.shift()();
  await tick();
  assert.equal(a.marker({ message: msg }).children[0], "■ Stop");
  assert.equal(a.marker({ message: { id: "other" } }), null);
  synth.end();
  assert.equal(closed, 1);
  assert.equal(a.marker({ message: msg }), null);
});

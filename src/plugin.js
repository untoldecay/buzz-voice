// Voice: a Buzz 1.0 plugin that reads messages aloud.
//
// A speaker button on each message (hover toolbar and menu). Fastest: French is
// read by Tiny Voca on the voice server (voice.decaylab.com, audio made on
// request, never stored), English by Tiny Voca on this computer, in a Web
// Worker. Best quality: Kokoro on the voice server, for both. The Mac's own
// voices are the fallback. Settings → Voice picks quality, engines, voices and
// speed. Built into plugin/plugin.js by build.mjs.

import { createPlayer } from "./audio.js";
import { englishModelLoader, localEngine, macEngine, serverEngine } from "./engines.js";
import { createSpeaker, loadSettings, saveSettings } from "./speaker.js";
import { cleanText } from "./text.js";
import { icons, settingsCard, stopMarker } from "./ui.js";

export const inject = ["react", "conversation", "settingsCards", "host"];

/* global __ENGLISH_WORKER__ */
const WORKER_SOURCE = typeof __ENGLISH_WORKER__ === "string" ? __ENGLISH_WORKER__ : "";

export function apply(ctx) {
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
  const model = englishModelLoader(ctx.host.requestBytes ? (options) => ctx.host.requestBytes(options) : undefined);
  const server = serverEngine(request);
  const engines = {
    fr: server,
    best: server,
    en: localEngine({ workerSource: WORKER_SOURCE, loadModel: () => model.load() }),
    mac: macEngine(synth),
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
      return undefined;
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
    marker: stopMarker(React, speaker, Stop),
  });

  ctx.settingsCards.register({
    id: "voice",
    title: "Voice",
    component: settingsCard(React, { ui, speaker, getSettings, setSettings, engines, model, synth }),
  });
}

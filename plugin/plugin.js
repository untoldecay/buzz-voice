// Voice: a Buzz 1.0 plugin that reads messages aloud.
//
// It adds a play button to each message's hover toolbar (and its menu). The
// text is spoken with the voices already on this computer (the Web Speech
// API), so nothing is downloaded and nothing leaves the computer. While a
// message is read, a Stop button sits beside its time. Settings → Voice picks
// the French and English voices and the speed.

export const inject = ["react", "conversation", "settingsCards"];

const STORE_KEY = "untoldecay.voice:settings";
const CHUNK = 220;
const DEFAULTS = { rate: 1, voices: {} };

// ── text ──

/** Speakable text from a message's Markdown: no code, links read by their text. */
export function cleanText(markdown) {
  return String(markdown ?? "")
    .replace(/```[\s\S]*?(```|$)/g, " (code) ")
    .replace(/<[^>]+>/g, " ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/nostr:(npub|nprofile|note|nevent|naddr)1[0-9a-z]+/gi, "")
    .replace(/https?:\/\/\S+/g, "link")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, "")
    .replace(/^\s*\|?\s*:?-{3,}.*$/gm, "")
    .replace(/[*_~|#]+/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
}

const FR = new Set(
  "le la les des une est et pas pour que qui avec dans sur ce je tu il elle nous vous du au aux ne mais ou donc ça c'est j'ai sont être fait plus très".split(" "),
);
const EN = new Set(
  "the and is are to of in that it you for with this not be on was have i we they but or so what can will an at from".split(" "),
);

/** "fr" or "en", from common words and accents; `fallback` when neither shows. */
export function detectLang(text, fallback = "en") {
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

/** Pieces short enough for every engine, cut at sentence ends, then at spaces. */
export function chunks(text, size = CHUNK) {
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

const quality = (v) =>
  /premium/i.test(v.name + v.voiceURI) ? 3 : /enhanced|siri/i.test(v.name + v.voiceURI) ? 2 : v.localService ? 1 : 0;

/** The chosen voice for `lang` if it is installed, else its best voice. */
export function pickVoice(voices, lang, chosenURI) {
  const forLang = voices.filter((v) => v.lang?.toLowerCase().startsWith(lang));
  const chosen = forLang.find((v) => v.voiceURI === chosenURI);
  if (chosen) return chosen;
  return forLang.slice().sort((a, b) => quality(b) - quality(a) || Number(b.default) - Number(a.default))[0];
}

// ── settings ──

function loadSettings() {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(STORE_KEY) ?? "{}") };
  } catch {
    return { ...DEFAULTS };
  }
}

function saveSettings(settings) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(settings));
  } catch {
    // Settings then last for this session only.
  }
}

// ── speaker ──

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

/** One message read at a time; `messageId` says which, for the Stop marker. */
export function createSpeaker(synth, settings) {
  let current; // { messageId, token, finish }
  let token = 0;
  const listeners = new Set();
  const emit = () => listeners.forEach((l) => l());

  // An engine may not report the end of a cancelled utterance, so stopping
  // ends the reading itself.
  function stop() {
    const was = current;
    token += 1;
    synth?.cancel();
    was?.finish();
  }

  async function speak(messageId, markdown, onEnd) {
    stop();
    const mine = token;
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
    current = { messageId, token: mine, finish };
    emit();
    const text = cleanText(markdown);
    if (!synth || !text) return finish();
    const voices = await voicesReady(synth);
    if (token !== mine) return finish();
    const fallback = (globalThis.navigator?.language ?? "en").slice(0, 2);
    const lang = detectLang(text, fallback === "fr" ? "fr" : "en");
    const s = settings();
    const voice = pickVoice(voices, lang, s.voices?.[lang]);
    const parts = chunks(text);
    parts.forEach((part, i) => {
      const u = new SpeechSynthesisUtterance(part);
      if (voice) u.voice = voice;
      u.lang = voice?.lang ?? lang;
      u.rate = s.rate;
      if (i === parts.length - 1) {
        u.onend = finish;
        u.onerror = finish;
      }
      synth.speak(u);
    });
  }

  return {
    speak,
    stop,
    speaking: () => current?.messageId,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

// ── plugin ──

export function apply(ctx) {
  const React = ctx.react;
  const h = React.createElement;
  const synth = globalThis.speechSynthesis;
  let settings = loadSettings();
  const speaker = createSpeaker(synth, () => settings);
  ctx.effect?.(() => () => speaker.stop());

  const svg = (d) =>
    function Icon() {
      return h(
        "svg",
        { width: 16, height: 16, viewBox: "0 0 256 256", fill: "currentColor", "aria-hidden": true },
        h("path", { d }),
      );
    };
  const SpeakerIcon = svg(
    "M155.5 24.8a8 8 0 0 0-8.4.9L77.3 80H32a16 16 0 0 0-16 16v64a16 16 0 0 0 16 16h45.3l69.8 54.3A8 8 0 0 0 160 224V32a8 8 0 0 0-4.5-7.2ZM144 207.6l-61.1-47.5A8 8 0 0 0 78 158H32V98h46a8 8 0 0 0 4.9-1.7L144 48.4ZM200 104v48a8 8 0 0 1-16 0v-48a8 8 0 0 1 16 0Zm32-16v80a8 8 0 0 1-16 0V88a8 8 0 0 1 16 0Z",
  );

  function Read({ message, close }) {
    React.useEffect(() => {
      if (!synth) {
        close();
        ctx.reflect?.get?.("notices")?.show({
          title: "This Buzz can't read aloud",
          description: "Its web view has no speech voices.",
        });
        return undefined;
      }
      speaker.speak(message.id, message.content, close);
      return undefined;
    }, []);
    return null;
  }

  function StopMark({ message }) {
    const speaking = React.useSyncExternalStore(speaker.subscribe, speaker.speaking);
    if (speaking !== message.id) return null;
    return h(
      "button",
      {
        type: "button",
        title: "Stop reading",
        "aria-label": "Stop reading",
        onClick: () => speaker.stop(),
        style: { border: 0, background: "none", cursor: "pointer", padding: "0 4px", color: "inherit", font: "inherit" },
      },
      "■ Stop",
    );
  }

  ctx.conversation.registerMessageAction({
    id: "read-aloud",
    title: "Read aloud",
    icon: SpeakerIcon,
    placement: "toolbar",
    matches: (message) => !message.diff && cleanText(message.content).length > 0,
    component: Read,
    marker: StopMark,
  });

  function Settings() {
    const [s, setS] = React.useState(settings);
    const [voices, setVoices] = React.useState(() => synth?.getVoices() ?? []);
    React.useEffect(() => {
      if (!synth) return undefined;
      voicesReady(synth).then(setVoices);
      const update = () => setVoices(synth.getVoices());
      synth.addEventListener?.("voiceschanged", update);
      return () => synth.removeEventListener?.("voiceschanged", update);
    }, []);
    const change = (next) => {
      settings = next;
      saveSettings(next);
      setS(next);
    };
    if (!synth) return h("p", null, "This Buzz has no speech voices, so it can't read aloud.");
    const picker = (lang, label, sample) => {
      const list = voices.filter((v) => v.lang?.toLowerCase().startsWith(lang));
      const current = pickVoice(voices, lang, s.voices?.[lang]);
      return h(
        "div",
        { style: { display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 12 } },
        h("label", { style: { minWidth: 80 } }, label),
        h(
          "select",
          {
            value: current?.voiceURI ?? "",
            onChange: (e) => change({ ...s, voices: { ...s.voices, [lang]: e.target.value } }),
          },
          list.length ? null : h("option", { value: "" }, "No voice installed"),
          ...list.map((v) => h("option", { key: v.voiceURI, value: v.voiceURI }, `${v.name} (${v.lang})`)),
        ),
        h("button", { type: "button", onClick: () => speaker.speak("settings-test", sample) }, "Test"),
      );
    };
    return h(
      "div",
      { style: { padding: 4 } },
      h(
        "p",
        { style: { marginTop: 0, opacity: 0.75 } },
        "Messages are read with the voices on this Mac, picked by the message's language. Better voices: System Settings → Accessibility → Spoken Content → System voice → Manage Voices.",
      ),
      picker("fr", "French", "Bonjour, je lis les messages à voix haute."),
      picker("en", "English", "Hello, I read messages aloud."),
      h(
        "div",
        { style: { display: "flex", gap: 8, alignItems: "center" } },
        h("label", { style: { minWidth: 80 } }, "Speed"),
        h("input", {
          type: "range",
          min: 0.7,
          max: 1.8,
          step: 0.1,
          value: s.rate,
          onChange: (e) => change({ ...s, rate: Number(e.target.value) }),
        }),
        h("span", null, `${s.rate.toFixed(1)}×`),
      ),
    );
  }

  ctx.settingsCards.register({ id: "voice", title: "Voice", component: Settings });
}

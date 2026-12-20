// The plugin's interface, drawn with Buzz's own controls (the optional `ui`
// service) and its settings classes, so it looks like the rest of Settings.

import { BEST_VOICES, ENGLISH_MODEL, ENGLISH_VOICES, FRENCH_VOICES, voicesReady } from "./engines.js";

const SPEEDS = [0.8, 0.9, 1, 1.1, 1.25, 1.5];
const speedLabel = (rate) => (rate === 1 ? "Normal" : `${rate}×`);
const mb = (bytes) => `${Math.round(bytes / 1e6)} MB`;

export function icons(h) {
  const svg = (d) =>
    function Icon() {
      return h(
        "svg",
        { width: 16, height: 16, viewBox: "0 0 256 256", fill: "currentColor", "aria-hidden": true },
        h("path", { d }),
      );
    };
  return {
    Speaker: svg(
      "M155.5 24.8a8 8 0 0 0-8.4.9L77.3 80H32a16 16 0 0 0-16 16v64a16 16 0 0 0 16 16h45.3l69.8 54.3A8 8 0 0 0 160 224V32a8 8 0 0 0-4.5-7.2ZM144 207.6l-61.1-47.5A8 8 0 0 0 78 158H32V98h46a8 8 0 0 0 4.9-1.7L144 48.4ZM200 104v48a8 8 0 0 1-16 0v-48a8 8 0 0 1 16 0Zm32-16v80a8 8 0 0 1-16 0V88a8 8 0 0 1 16 0Z",
    ),
    Stop: svg("M200 40H56a16 16 0 0 0-16 16v144a16 16 0 0 0 16 16h144a16 16 0 0 0 16-16V56a16 16 0 0 0-16-16Z"),
  };
}

/** Beside a message's time while it is read: "Preparing…" then a Stop button. */
export function stopMarker(React, speaker, Stop) {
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
          opacity: preparing ? 0.7 : 1,
        },
      },
      h(Stop),
      preparing ? "Preparing…" : "Stop",
    );
  };
}

export function settingsCard(React, { ui, speaker, getSettings, setSettings, engines, model, synth }) {
  const h = React.createElement;
  const css = {
    select: {
      font: "inherit",
      color: "inherit",
      background: "var(--surface-inset, transparent)",
      border: "1px solid var(--border-standard, currentColor)",
      borderRadius: "var(--radius-control, 6px)",
      padding: "var(--space-1, 4px) var(--space-2, 8px)",
      maxWidth: 240,
    },
  };

  const header = (title, subtitle) =>
    h(
      "div",
      { "data-buzz-ui": "", className: "buzz-content-header" },
      h(
        "div",
        { className: "buzz-content-header-copy" },
        h("h2", { className: "buzz-content-header-title" }, title),
        subtitle ? h("p", { className: "buzz-content-header-subtitle" }, subtitle) : null,
      ),
    );

  const group = (title, ...rows) =>
    h(
      "div",
      { className: "grid", style: { gap: "var(--space-2, 8px)" } },
      h("h3", { "data-buzz-ui": "", className: "text-label text-subtle m-0" }, title),
      h("div", { "data-buzz-ui": "", className: "buzz-settings-group", "data-layout": "rows" }, ...rows.filter(Boolean)),
    );

  const row = (label, description, trailing, key) =>
    h(
      "div",
      { "data-buzz-ui": "", className: "buzz-preference-row", key },
      h(
        "div",
        { className: "buzz-preference-row-content" },
        h("div", { className: "buzz-preference-row-label" }, label),
        description ? h("span", { className: "buzz-preference-row-description" }, description) : null,
      ),
      h("div", { className: "buzz-preference-row-trailing" }, trailing),
    );

  const button = (label, onClick, extra = {}) =>
    ui?.Button
      ? h(ui.Button, { size: "sm", variant: "subtle", onClick, ...extra }, label)
      : h("button", { type: "button", "data-buzz-ui": "", onClick, disabled: extra.disabled }, label);

  /** A choice: the host's Menu when it has one, else a styled native select. */
  const choice = (label, value, options, onChange) => {
    const current = options.find((o) => o.id === value) ?? options[0];
    if (ui?.Menu)
      return h(ui.Menu, {
        label: current?.label ?? "Choose",
        "aria-label": label,
        align: "end",
        items: options.map((o) => ({ label: (o.id === current?.id ? "✓ " : "") + o.label, onSelect: () => onChange(o.id) })),
      });
    return h(
      "select",
      { "aria-label": label, value: current?.id ?? "", onChange: (e) => onChange(e.target.value), style: css.select },
      ...options.map((o) => h("option", { key: o.id, value: o.id }, o.label)),
    );
  };

  /** Two or three exclusive choices, styled as Buzz's segmented tabs (the ui service has no such control). */
  const segmented = (label, value, options, onChange) =>
    h(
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
              "data-selected": on ? "" : undefined,
              onClick: () => onChange(o.id),
              style: on
                ? { background: "var(--surface-control-selected)", boxShadow: "var(--shadow-xs)", whiteSpace: "nowrap" }
                : { whiteSpace: "nowrap" },
            },
            o.label,
          );
        }),
      ),
    );

  const toggle = (label, checked, onChange) =>
    ui?.Switch
      ? h(ui.Switch, { "aria-label": label, checked, onCheckedChange: onChange })
      : h("input", { type: "checkbox", "aria-label": label, checked, onChange: (e) => onChange(e.target.checked) });

  return function VoiceSettings() {
    const [s, setS] = React.useState(getSettings);
    const [macVoices, setMacVoices] = React.useState(() => synth?.getVoices() ?? []);
    const [server, setServer] = React.useState({ state: "checking" });
    const [english, setEnglish] = React.useState({ state: engines.en.loaded() ? "ready" : "checking" });
    const error = React.useSyncExternalStore(speaker.subscribe, speaker.lastError);

    React.useEffect(() => {
      let live = true;
      engines.fr
        .check()
        .then((info) => live && setServer({ state: "ok", voices: info.voices }))
        .catch((e) => live && setServer({ state: "error", message: String(e?.message ?? e) }));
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
      const list = macVoices
        .filter((v) => v.lang?.toLowerCase().startsWith(lang))
        .map((v) => ({ id: v.voiceURI, label: v.name }));
      return [{ id: "", label: "Best available" }, ...list];
    };

    const downloadEnglish = () => {
      setEnglish({ state: "loading" });
      engines.en
        .start()
        .then(() => setEnglish({ state: "ready" }))
        .catch((e) => setEnglish({ state: "error", message: String(e?.message ?? e) }));
    };

    const serverStatus =
      server.state === "ok"
        ? "voice.decaylab.com is reachable. Audio is made on request and never stored."
        : server.state === "error"
          ? `voice.decaylab.com can't be reached: ${server.message}`
          : "Checking voice.decaylab.com…";
    const englishStatus = {
      ready: "Ready on this Mac.",
      cached: "Downloaded. Starts when you play an English message.",
      missing: `Downloads once (${mb(ENGLISH_MODEL.bytes)}) the first time you play an English message.`,
      loading: "Downloading and starting…",
      checking: "Checking…",
      error: `Couldn't start: ${english.message}`,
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
              { id: "tiny", label: best ? "Kokoro · server" : fastLabel },
              { id: "mac", label: "Mac voices" },
            ],
            (engine) => setLang(lang, { engine }),
          ),
          "engine",
        ),
        tiny
          ? row("Voice", null, choice(`${title} voice`, s[lang][voiceKey], voices, (v) => setLang(lang, { [voiceKey]: v })), "voice")
          : row(
              "Voice",
              "Better voices: System Settings → Accessibility → Spoken Content → Manage Voices.",
              choice(`${title} Mac voice`, s[lang].macVoice, macOptions(lang), (macVoice) => setLang(lang, { macVoice })),
              "mac-voice",
            ),
        tiny && !best ? extraRow : null,
        row(
          "Try it",
          null,
          button("Play sample", () => speaker.speak(`voice-test-${lang}`, sample, undefined, { lang })),
          "try",
        ),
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
          best
            ? "Kokoro, made by the voice server for both languages. Clearer, but reading starts a few seconds later."
            : "Tiny Voca. Reading starts at once; English is made on this Mac.",
          segmented("Voice quality", s.quality, [
            { id: "fast", label: "Fastest" },
            { id: "best", label: "Best quality" },
          ], (quality) => change({ ...s, quality })),
          "quality",
        ),
      ),
      language(
        "fr",
        "French",
        "Tiny Voca · server",
        FRENCH_VOICES,
        serverStatus,
        "Bonjour ! Je lis tes messages à voix haute, avec la voix que tu choisis.",
      ),
      language(
        "en",
        "English",
        "Tiny Voca · on this Mac",
        ENGLISH_VOICES,
        englishStatus,
        "Hello! I read your messages aloud, in the voice you pick.",
        english.state === "missing" || english.state === "error"
          ? row("Voice model", null, button("Download now", downloadEnglish), "download")
          : null,
      ),
      group(
        "Playback",
        row(
          "Speed",
          null,
          choice("Speed", String(s.rate), SPEEDS.map((r) => ({ id: String(r), label: speedLabel(r) })), (r) =>
            change({ ...s, rate: Number(r) }),
          ),
          "speed",
        ),
        row(
          "Use Mac voices when the voice can't play",
          "For example when the voice server is out of reach.",
          toggle("Use Mac voices as a fallback", s.fallback, (fallback) => change({ ...s, fallback })),
          "fallback",
        ),
      ),
      error ? h("p", { role: "status", className: "text-body-sm text-danger m-0" }, `Last problem: ${error}`) : null,
      h(
        "p",
        { className: "text-caption text-subtle m-0" },
        "Recent clips stay in memory so a replay starts at once; nothing is written to disk except the Fastest English voice model.",
      ),
    );
  };
}

// Settings → Scribe, drawn with Buzz's own controls (the optional `ui` service)
// and its settings classes, like the Voice plugin's card.

const mb = (bytes) => `${Math.round(bytes / 1e6)} MB`;
const SIZES = { auto: 81, fr: 39, en: 39 };
const LANGS = [
  { id: "auto", label: "Auto" },
  { id: "fr", label: "Français" },
  { id: "en", label: "English" },
];

export function settingsCard(React, { ui, models, getSettings, setSettings, ready, subscribeReady, download }) {
  const h = React.createElement;

  const header = (title, subtitle) =>
    h(
      "div",
      { "data-buzz-ui": "", className: "buzz-content-header" },
      h(
        "div",
        { className: "buzz-content-header-copy" },
        h("h2", { className: "buzz-content-header-title" }, title),
        h("p", { className: "buzz-content-header-subtitle" }, subtitle),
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
      trailing ? h("div", { className: "buzz-preference-row-trailing" }, trailing) : null,
    );

  const button = (label, onClick, extra = {}) =>
    ui?.Button
      ? h(ui.Button, { size: "sm", variant: "subtle", onClick, ...extra }, label)
      : h("button", { type: "button", "data-buzz-ui": "", onClick, disabled: extra.disabled }, label);

  const toggle = (label, checked, onChange) =>
    ui?.Switch
      ? h(ui.Switch, { "aria-label": label, checked, onCheckedChange: onChange })
      : h("input", { type: "checkbox", "aria-label": label, checked, onChange: (e) => onChange(e.target.checked) });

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

  return function ScribeSettings() {
    const [s, setS] = React.useState(getSettings);
    const isReady = React.useSyncExternalStore(subscribeReady, ready);
    const progress = React.useSyncExternalStore(models.subscribe, models.progress);
    const change = (next) => {
      setSettings(next);
      setS(next);
    };

    let modelText;
    let action = null;
    if (progress.state === "downloading")
      modelText = `Downloading… ${mb(progress.done)} of ${mb(progress.total)}`;
    else if (isReady) modelText = "On this computer. Nothing you say leaves it.";
    else if (progress.state === "error") {
      modelText = `Download failed: ${progress.message}`;
      action = button("Try again", () => download().catch(() => {}));
    } else {
      modelText = `Needed before Scribe can join a huddle: about ${SIZES[s.lang]} MB, downloaded once from voice.decaylab.com.`;
      action = button("Download now", () => download().catch(() => {}));
    }

    return h(
      "div",
      { className: "grid", style: { gap: "var(--space-6, 24px)" } },
      header("Scribe", "Writes down what you say in a huddle and posts it in the huddle's channel."),
      group(
        "Listening",
        row(
          "Language",
          s.lang === "auto"
            ? "Guessed from your first seconds of speech, then kept for the whole huddle."
            : "Every sentence is written in this language.",
          segmented("Language", s.lang, LANGS, (lang) => change({ ...s, lang })),
          "lang",
        ),
        row(
          "Times",
          "Starts each line with the time you began the sentence, so lines from several people can be put back in order.",
          toggle("Times", s.times, (times) => change({ ...s, times })),
          "times",
        ),
        row("Speech models", modelText, action, "models"),
      ),
      group(
        "How to use it",
        row("1. Create the agent", "Agents → New agent, choose Custom, then the Scribe harness.", null, "create"),
        row(
          "2. Bring it into a huddle",
          "Start a huddle in its direct messages (Talk with…), or use Huddle options → Add someone.",
          null,
          "join",
        ),
        row(
          "3. Talk",
          "It hears only you. For the whole conversation, each person runs their own Scribe. Wait a few seconds after your last sentence before leaving, or it may be lost.",
          null,
          "talk",
        ),
      ),
    );
  };
}

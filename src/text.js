// Text helpers: what to read, in which language, in pieces every engine takes.

const CHUNK = 220;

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

export const quality = (v) =>
  /premium/i.test(v.name + v.voiceURI) ? 3 : /enhanced|siri/i.test(v.name + v.voiceURI) ? 2 : v.localService ? 1 : 0;

/** The chosen voice for `lang` if it is installed, else its best voice. */
export function pickVoice(voices, lang, chosenURI) {
  const forLang = voices.filter((v) => v.lang?.toLowerCase().startsWith(lang));
  const chosen = forLang.find((v) => v.voiceURI === chosenURI);
  if (chosen) return chosen;
  return forLang.slice().sort((a, b) => quality(b) - quality(a) || Number(b.default) - Number(a.default))[0];
}


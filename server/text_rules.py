"""Text rules, as the plugin's src/text.js (cleanText, detectLang): what to read, in which language."""
import re

FR_WORDS = set("le la les des une est et pas pour que qui avec dans sur ce je tu il elle nous vous du au aux ne "
               "mais ou donc ça c'est j'ai sont être fait plus très".split())
EN_WORDS = set("the and is are to of in that it you for with this not be on was have i we they but or so what "
               "can will an at from".split())
CLEAN = [
    (r"```[\s\S]*?(```|$)", " (code) "), (r"<[^>]+>", " "), (r"!\[([^\]]*)\]\([^)]*\)", r"\1"),
    (r"\[([^\]]+)\]\([^)]*\)", r"\1"), (r"(?i)nostr:(npub|nprofile|note|nevent|naddr)1[0-9a-z]+", ""),
    (r"https?://\S+", "link"), (r"`([^`]*)`", r"\1"), (r"(?m)^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+", ""),
    (r"(?m)^\s*\|?\s*:?-{3,}.*$", ""), (r"[*_~|#]+", " "), (r"[ \t]+", " "), (r"\s*\n\s*", "\n"),
]


def clean_text(markdown):
    text = str(markdown or "")
    for pattern, repl in CLEAN:
        text = re.sub(pattern, repl, text)
    return text.strip()


def detect_lang(text, fallback="fr"):
    words = re.findall(r"[a-zàâçéèêëîïôûùüÿœ']+", text.lower())
    fr = len(re.findall(r"[àâçéèêëîïôûùüœ]", text, re.I)) * 0.5
    en = sum(w in EN_WORDS for w in words)
    fr += sum(w in FR_WORDS for w in words)
    if fr == 0 and en == 0:
        return fallback
    return "fr" if fr > en else "en"

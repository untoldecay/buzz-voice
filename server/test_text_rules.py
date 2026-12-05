"""The server's text rules match the plugin's src/text.js. Run: python3 -I server/test_text_rules.py"""
import json
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from text_rules import clean_text, detect_lang  # noqa: E402

SAMPLES = [
    "Hello! **This** is a message from Buzz, see https://github.com/untoldecay/buzz-voice for `code`.",
    "Salut ! Voici un [lien](https://example.com) et du code :\n```js\nlet a = 1\n```\nÀ plus.",
    "# Titre\n> citation\n- point un\n1. étape\n| a | b |\n|---|---|\nnostr:npub1qqqqqqqq fin",
    "ok", "Le serveur ne garde rien.", "We keep nothing on the server.", "<b>bold</b> ~~strike~~ __under__",
]
JS = """
import { cleanText, detectLang } from "../src/text.js";
const samples = JSON.parse(process.argv[1]);
console.log(JSON.stringify(samples.map((s) => { const t = cleanText(s); return [t, detectLang(t, "fr")]; })));
"""
js = json.loads(subprocess.run(["node", "--input-type=module", "-e", JS, json.dumps(SAMPLES)], cwd=HERE,
                               capture_output=True, text=True, check=True).stdout)
for sample, (text, lang) in zip(SAMPLES, js):
    py = clean_text(sample)
    assert py == text, (sample, py, text)
    assert detect_lang(py) == lang, (sample, detect_lang(py), lang)
print(f"ok: {len(SAMPLES)} samples match src/text.js")

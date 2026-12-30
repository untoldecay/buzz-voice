"""Voice server: French and English text to speech, fast (tiny-voca) or better (Kokoro).

Fast, French: ymelka/tiny-voca-french (PyTorch, eSpeak NG). Fast, English: tiny-voca's plain-JS engine,
the one the plugin runs on the Mac, in a node helper (english.mjs). Better: Kokoro-82M (ONNX, eSpeak NG),
about two times faster than real time on two threads.

POST /v1/speak  {"text": "...", "voice": "F1", "speed": 1.0}  -> {"format": "wav", "audio": base64,
                                                                  "lang": "fr", "voice": "F1"}
                (JSON, as Buzz plugins read POST answers as text; WAV is 16-bit, 24 kHz)
                The text is cleaned of Markdown and links. A voice picks its language (French:
                F1 M1 GF2 NM SW ff_siwis; English: F2 M2 af_heart af_bella bf_emma am_michael
                am_fenrir). With no voice, or "auto", the language is guessed from the text;
                "voice_fr" / "voice_en" then pick each language's voice, and "quality": "best"
                makes Kokoro's voices the defaults.
GET  /v1/voices                                              -> {"voices": [...], "default": "...",
                                                                 "english": {"voices", "default"},
                                                                 "kokoro": {"fr", "en", "default"}}
GET  /v1/models/tiny-voca-js.gguf                            -> the English model the plugin runs itself
GET  /v1/models/tinyasr                                       -> {"part_bytes", "files": {name: {bytes, sha256, parts}}}
GET  /v1/models/tinyasr/<file>/<n>                           -> part n of a TinyASR model (the Scribe plugin's
                                                                speech to text runs on the Mac; 8 MiB parts)
GET  /healthz

Audio is made on request and never stored; texts are not logged. Limits: text
length, requests per minute per address and in all, English model downloads per
hour per address, and a short queue (one synthesis at a time, the model is small).
A text that takes more than 20 s gets its 200 answer at once, then a space every 10 s until
the JSON, so iPhone Shortcuts (which give up after 60 s of silence) keep waiting.
"""
import base64
import hashlib
import io
import json
import os
import re
import subprocess
import sys
import threading
import time
import wave
from collections import defaultdict, deque
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import numpy as np
import onnxruntime
import torch

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))  # text_rules, under python -I

from tiny_voca.infer import load_model, speak_text
from tiny_voca.text import NothingToPronounce
from kokoro_onnx import Kokoro

from text_rules import clean_text, detect_lang

MODEL = os.environ.get("VOICE_MODEL", "/app/code/models/tiny-voca-french.pt")
ENGLISH = os.environ.get("VOICE_ENGLISH_MODEL", "/app/code/models/tiny-voca-js.gguf")
PORT = int(os.environ.get("PORT", "8000"))
MAX_CHARS = int(os.environ.get("VOICE_MAX_CHARS", "20000"))
PER_MINUTE = int(os.environ.get("VOICE_PER_MINUTE", "60"))
ALL_PER_MINUTE = int(os.environ.get("VOICE_ALL_PER_MINUTE", "600"))
MODEL_PER_HOUR = int(os.environ.get("VOICE_MODEL_PER_HOUR", "6"))
MAX_WAITING = int(os.environ.get("VOICE_MAX_WAITING", "6"))
# A long text takes minutes, and iPhone Shortcuts give up after 60 s without a byte: past
# KEEPALIVE_AFTER seconds the answer starts, and a space goes out every KEEPALIVE_EVERY seconds.
KEEPALIVE_AFTER = float(os.environ.get("VOICE_KEEPALIVE_AFTER", "20"))
KEEPALIVE_EVERY = float(os.environ.get("VOICE_KEEPALIVE_EVERY", "10"))
DEFAULT_VOICE = os.environ.get("VOICE_DEFAULT", "F1")
DEFAULT_ENGLISH = os.environ.get("VOICE_DEFAULT_ENGLISH", "F2")
NODE = os.environ.get("VOICE_NODE", "node")
KOKORO_MODEL = os.environ.get("VOICE_KOKORO_MODEL", "/app/code/models/kokoro-v1.0.onnx")
KOKORO_VOICES = os.environ.get("VOICE_KOKORO_VOICES", "/app/code/models/voices-v1.0.bin")
# Kokoro's voices we offer, with the eSpeak language each speaks: its best graded ones.
KOKORO = {"ff_siwis": "fr-fr", "af_heart": "en-us", "af_bella": "en-us", "bf_emma": "en-gb",
          "am_michael": "en-us", "am_fenrir": "en-us"}
KOKORO_DEFAULT = {"fr": "ff_siwis", "en": "af_heart"}
TINYASR = os.environ.get("VOICE_TINYASR_DIR", "/app/code/models/tinyasr")
TINYASR_FILES = ("fr-de.tzf", "en-es-it-pt.tzf", "silero_vad.onnx", "tinylid.bin")
PART_BYTES = 8 * 1024 * 1024  # Buzz plugins download at most 16 MiB in 30 s per request
PARTS_PER_HOUR = int(os.environ.get("VOICE_PARTS_PER_HOUR", "120"))
HELPER = os.path.join(os.path.dirname(os.path.abspath(__file__)), "english.mjs")

THREADS = int(os.environ.get("VOICE_THREADS", "2"))
torch.set_num_threads(THREADS)
model = load_model(MODEL)
VOICES = list(model.config.speakers)
RATE = int(model.config.sample_rate)
synth_lock = threading.Lock()
waiting = threading.BoundedSemaphore(MAX_WAITING)
hits = defaultdict(deque)
hits_lock = threading.Lock()


def allowed(key, limit, window):
    """At most `limit` hits per `window` seconds for `key`."""
    now = time.monotonic()
    with hits_lock:
        q = hits[key]
        while q and now - q[0] > window:
            q.popleft()
        if len(q) >= limit:
            return False
        q.append(now)
        if len(hits) > 10000:
            for k in [k for k, v in hits.items() if not v]:
                del hits[k]
        return True


def wav_bytes(samples):
    pcm = (samples.clamp(-1, 1) * 32767).round().to(torch.int16).numpy().tobytes()
    out = io.BytesIO()
    with wave.open(out, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes(pcm)
    return out.getvalue()


def synthesize(text, voice, speed):
    with synth_lock, torch.inference_mode():
        audio, _ = speak_text(model, text, voice, speed=speed)
    return wav_bytes(audio)


class English:
    """The node helper, started once and again if it dies. One request at a time."""

    def __init__(self):
        self.lock = threading.Lock()
        self.proc = None
        self.voices = []
        self.start()

    def start(self):
        self.proc = subprocess.Popen([NODE, HELPER, ENGLISH], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                     stderr=subprocess.DEVNULL, text=True, bufsize=1)
        hello = json.loads(self.proc.stdout.readline() or "{}")
        if not hello.get("ready"):
            raise RuntimeError("the English helper did not start")
        self.voices = hello["voices"]

    def synthesize(self, text, voice, speed):
        with self.lock:
            if self.proc.poll() is not None:
                self.start()
            self.proc.stdin.write(json.dumps({"text": text, "voice": voice, "speed": speed}) + "\n")
            line = self.proc.stdout.readline()
        if not line:
            raise RuntimeError("the English helper stopped")
        answer = json.loads(line)
        if "error" in answer:
            raise RuntimeError(answer["error"])
        pcm = base64.b64decode(answer["pcm"])
        if not pcm:
            raise NothingToPronounce("nothing to pronounce")
        out = io.BytesIO()
        with wave.open(out, "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(int(answer["rate"]))
            w.writeframes(pcm)
        return out.getvalue()


english = English()
ENGLISH_VOICES = english.voices


class Better:
    """Kokoro, for the voices in KOKORO. One request at a time."""

    def __init__(self):
        options = onnxruntime.SessionOptions()
        options.intra_op_num_threads = THREADS
        options.enable_cpu_mem_arena = False  # the arena kept every batch shape's memory: 1.7 GB after a long text
        session = onnxruntime.InferenceSession(KOKORO_MODEL, options, providers=["CPUExecutionProvider"])
        self.kokoro = Kokoro.from_session(session, KOKORO_VOICES)
        self.lock = threading.Lock()

    def synthesize(self, text, voice, speed):
        with self.lock:
            audio, rate = self.kokoro.create(text, voice=voice, speed=speed, lang=KOKORO[voice])
        if not len(audio):
            raise NothingToPronounce("nothing to pronounce")
        pcm = (np.clip(audio, -1, 1) * 32767).round().astype(np.int16).tobytes()
        out = io.BytesIO()
        with wave.open(out, "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(int(rate))
            w.writeframes(pcm)
        return out.getvalue()


better = Better()
LANG_VOICES = {
    "fr": VOICES + [v for v, l in KOKORO.items() if l.startswith("fr")],
    "en": ENGLISH_VOICES + [v for v, l in KOKORO.items() if l.startswith("en")],
}


def choose(body, text):
    """(lang, voice, error) from the request: a voice picks its language, else the text does."""
    voice = str(body.get("voice") or "auto")
    for lang, voices in LANG_VOICES.items():
        if voice in voices:
            return lang, voice, None
    if voice != "auto":
        return None, None, f"voice must be auto or one of {LANG_VOICES['fr'] + LANG_VOICES['en']}"
    lang = body.get("lang") if body.get("lang") in ("fr", "en") else detect_lang(text)
    if body.get("quality") == "best":
        default = KOKORO_DEFAULT[lang]
    else:
        default = DEFAULT_VOICE if lang == "fr" else DEFAULT_ENGLISH
    picked = str(body.get(f"voice_{lang}") or default)
    if picked not in LANG_VOICES[lang]:
        return None, None, f"voice_{lang} must be one of {LANG_VOICES[lang]}"
    return lang, picked, None


def tinyasr_index():
    """The Scribe plugin's speech-to-text models: size and sha256 of each file and of each part."""
    files = {}
    for name in TINYASR_FILES:
        path = os.path.join(TINYASR, name)
        if not os.path.exists(path):
            continue
        whole, parts = hashlib.sha256(), []
        with open(path, "rb") as f:
            while chunk := f.read(PART_BYTES):
                whole.update(chunk)
                parts.append(hashlib.sha256(chunk).hexdigest())
        files[name] = {"bytes": os.path.getsize(path), "sha256": whole.hexdigest(), "parts": parts}
    return {"part_bytes": PART_BYTES, "files": files}


TINYASR_INDEX = json.dumps(tinyasr_index()).encode()


def speak(text, lang, voice, speed):
    if voice in KOKORO:
        return better.synthesize(text, voice, speed)
    return synthesize(text, voice, speed) if lang == "fr" else english.synthesize(text, voice, speed)


class Handler(BaseHTTPRequestHandler):
    server_version = "buzz-voice"
    sys_version = ""

    def log_message(self, fmt, *args):  # status lines only, never texts
        pass

    def client(self):
        """The caller's address: the last X-Forwarded-For entry, the one Cloudron's
        proxy wrote. Earlier entries come from the caller and can be anything."""
        forwarded = [a.strip() for a in (self.headers.get("X-Forwarded-For") or "").split(",") if a.strip()]
        return forwarded[-1] if forwarded else self.client_address[0]

    def send(self, status, body=b"", kind="application/json", extra=None):
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store" if kind != "application/octet-stream" else "public, max-age=604800, immutable")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def error(self, status, message):
        self.send(status, json.dumps({"error": message}).encode())

    def do_GET(self):
        if self.path == "/healthz":
            return self.send(HTTPStatus.OK, b'{"ok":true}')
        if self.path == "/v1/voices":
            return self.send(HTTPStatus.OK, json.dumps({"voices": VOICES, "default": DEFAULT_VOICE, "language": "fr",
                                                        "english": {"voices": ENGLISH_VOICES, "default": DEFAULT_ENGLISH},
                                                        "kokoro": {"fr": LANG_VOICES["fr"][len(VOICES):],
                                                                   "en": LANG_VOICES["en"][len(ENGLISH_VOICES):],
                                                                   "default": KOKORO_DEFAULT}}).encode())
        if self.path == "/v1/models/tiny-voca-js.gguf" and os.path.exists(ENGLISH):
            if not allowed(("model", self.client()), MODEL_PER_HOUR, 3600):
                return self.error(HTTPStatus.TOO_MANY_REQUESTS, "the English model was just downloaded, try later")
            with open(ENGLISH, "rb") as f:
                return self.send(HTTPStatus.OK, f.read(), "application/octet-stream")
        if self.path == "/v1/models/tinyasr":
            return self.send(HTTPStatus.OK, TINYASR_INDEX)
        part = re.fullmatch(r"/v1/models/tinyasr/([a-z0-9_.-]+)/(\d{1,3})", self.path)
        if part and part[1] in TINYASR_FILES and os.path.exists(os.path.join(TINYASR, part[1])):
            path, n = os.path.join(TINYASR, part[1]), int(part[2])
            if n * PART_BYTES < os.path.getsize(path):
                if not allowed(("part", self.client()), PARTS_PER_HOUR, 3600):
                    return self.error(HTTPStatus.TOO_MANY_REQUESTS, "too many model downloads, try in an hour")
                with open(path, "rb") as f:
                    f.seek(n * PART_BYTES)
                    return self.send(HTTPStatus.OK, f.read(PART_BYTES), "application/octet-stream")
        self.error(HTTPStatus.NOT_FOUND, "not found")

    do_HEAD = do_GET

    def do_POST(self):
        if self.path != "/v1/speak":
            return self.error(HTTPStatus.NOT_FOUND, "not found")
        if not allowed(("speak", self.client()), PER_MINUTE, 60) or not allowed("speak-all", ALL_PER_MINUTE, 60):
            return self.error(HTTPStatus.TOO_MANY_REQUESTS, "too many requests, wait a minute")
        try:
            size = int(self.headers.get("Content-Length") or 0)
            if size <= 0 or size > MAX_CHARS * 6 + 200:
                return self.error(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, f"send at most {MAX_CHARS} characters")
            body = json.loads(self.rfile.read(size))
            raw = str(body.get("text", "")).strip()
            speed = float(body.get("speed", 1.0))
        except (ValueError, TypeError, AttributeError):
            return self.error(HTTPStatus.BAD_REQUEST, "expected JSON {text, voice, speed, quality}")
        if not raw or len(raw) > MAX_CHARS:
            return self.error(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, f"send 1 to {MAX_CHARS} characters")
        text = clean_text(raw)
        lang, voice, problem = choose(body, text)
        if problem:
            return self.error(HTTPStatus.BAD_REQUEST, problem)
        if lang == "fr":
            text = re.sub(r"\blink\b", "lien", text)
        if not re.search(r"\w", text):  # emoji or punctuation only: Kokoro would make a noise of it
            return self.error(HTTPStatus.UNPROCESSABLE_ENTITY, "nothing to pronounce")
        speed = min(max(speed, 0.5), 2.0)
        if not waiting.acquire(blocking=False):
            return self.error(HTTPStatus.SERVICE_UNAVAILABLE, "busy, try again")
        result = {}

        def work():
            try:
                result["body"] = json.dumps({"format": "wav", "audio": base64.b64encode(speak(text, lang, voice, speed)).decode(),
                                             "lang": lang, "voice": voice}).encode()
            except NothingToPronounce:
                result["error"] = (HTTPStatus.UNPROCESSABLE_ENTITY, "nothing to pronounce")
            except Exception as e:  # noqa: BLE001 - one bad text must not stop the server
                result["error"] = (HTTPStatus.INTERNAL_SERVER_ERROR, type(e).__name__)
            finally:
                waiting.release()

        worker = threading.Thread(target=work, daemon=True)
        worker.start()
        worker.join(KEEPALIVE_AFTER)
        if not worker.is_alive():
            if "error" in result:
                return self.error(*result["error"])
            return self.send(HTTPStatus.OK, result["body"])
        # Still working: answer 200 now and keep the line busy with spaces (JSON allows them before
        # the object). An error found later can only go in the body: {"error": ..., "status": ...}.
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Accel-Buffering", "no")  # nginx must pass the spaces on at once
        self.end_headers()
        try:
            while worker.is_alive():
                self.wfile.write(b" ")
                self.wfile.flush()
                worker.join(KEEPALIVE_EVERY)
            if "error" in result:
                status, message = result["error"]
                self.wfile.write(json.dumps({"error": message, "status": int(status)}).encode())
            else:
                self.wfile.write(result["body"])
        except OSError:  # the caller left
            pass

if __name__ == "__main__":
    synthesize("Prêt.", DEFAULT_VOICE if DEFAULT_VOICE in VOICES else VOICES[0], 1.0)  # warm up
    english.synthesize("Ready.", DEFAULT_ENGLISH, 1.0)
    better.synthesize("Ready.", KOKORO_DEFAULT["en"], 1.0)
    print(f"voice server on :{PORT}, voices {LANG_VOICES['fr']} and {LANG_VOICES['en']}", flush=True)
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()

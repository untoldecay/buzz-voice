"""Voice server: French text to speech with tiny-voca (ymelka/tiny-voca-french).

POST /v1/speak  {"text": "...", "voice": "F1", "speed": 1.0}  -> {"format": "wav", "audio": base64}
                (JSON, as Buzz plugins read POST answers as text; WAV is 16-bit, 24 kHz)
GET  /v1/voices                                              -> {"voices": [...], "default": "..."}
GET  /v1/models/tiny-voca-js.gguf                            -> the English model the plugin runs itself
GET  /healthz

Audio is made on request and never stored; texts are not logged. Limits: text
length, requests per minute per address and in all, English model downloads per
hour per address, and a short queue (one synthesis at a time, the model is small).
"""
import base64
import io
import json
import os
import threading
import time
import wave
from collections import defaultdict, deque
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import torch

from tiny_voca.infer import load_model, speak_text
from tiny_voca.text import NothingToPronounce

MODEL = os.environ.get("VOICE_MODEL", "/app/code/models/tiny-voca-french.pt")
ENGLISH = os.environ.get("VOICE_ENGLISH_MODEL", "/app/code/models/tiny-voca-js.gguf")
PORT = int(os.environ.get("PORT", "8000"))
MAX_CHARS = int(os.environ.get("VOICE_MAX_CHARS", "1500"))
PER_MINUTE = int(os.environ.get("VOICE_PER_MINUTE", "60"))
ALL_PER_MINUTE = int(os.environ.get("VOICE_ALL_PER_MINUTE", "600"))
MODEL_PER_HOUR = int(os.environ.get("VOICE_MODEL_PER_HOUR", "6"))
MAX_WAITING = int(os.environ.get("VOICE_MAX_WAITING", "6"))
DEFAULT_VOICE = os.environ.get("VOICE_DEFAULT", "F1")

torch.set_num_threads(int(os.environ.get("VOICE_THREADS", "2")))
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
            return self.send(HTTPStatus.OK, json.dumps({"voices": VOICES, "default": DEFAULT_VOICE, "language": "fr"}).encode())
        if self.path == "/v1/models/tiny-voca-js.gguf" and os.path.exists(ENGLISH):
            if not allowed(("model", self.client()), MODEL_PER_HOUR, 3600):
                return self.error(HTTPStatus.TOO_MANY_REQUESTS, "the English model was just downloaded, try later")
            with open(ENGLISH, "rb") as f:
                return self.send(HTTPStatus.OK, f.read(), "application/octet-stream")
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
            text = str(body.get("text", "")).strip()
            voice = str(body.get("voice") or DEFAULT_VOICE)
            speed = float(body.get("speed", 1.0))
        except (ValueError, TypeError, AttributeError):
            return self.error(HTTPStatus.BAD_REQUEST, "expected JSON {text, voice, speed}")
        if not text or len(text) > MAX_CHARS:
            return self.error(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, f"send 1 to {MAX_CHARS} characters")
        if voice not in VOICES:
            return self.error(HTTPStatus.BAD_REQUEST, f"voice must be one of {VOICES}")
        speed = min(max(speed, 0.5), 2.0)
        if not waiting.acquire(blocking=False):
            return self.error(HTTPStatus.SERVICE_UNAVAILABLE, "busy, try again")
        try:
            audio = synthesize(text, voice, speed)
        except NothingToPronounce:
            return self.error(HTTPStatus.UNPROCESSABLE_ENTITY, "nothing to pronounce")
        except Exception as e:  # noqa: BLE001 - one bad text must not stop the server
            return self.error(HTTPStatus.INTERNAL_SERVER_ERROR, type(e).__name__)
        finally:
            waiting.release()
        self.send(HTTPStatus.OK, json.dumps({"format": "wav", "audio": base64.b64encode(audio).decode()}).encode())


if __name__ == "__main__":
    synthesize("Prêt.", DEFAULT_VOICE if DEFAULT_VOICE in VOICES else VOICES[0], 1.0)  # warm up
    print(f"voice server on :{PORT}, voices {VOICES}", flush=True)
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()

# Voice server for the Buzz Voice plugin, packaged for Cloudron. Build from the repository root:
#   docker build -f server/Dockerfile -t <image> .
# French: tiny-voca French branch (yoch/tiny-voca, Apache-2.0) with eSpeak NG as its phonemizer.
# English: the plugin's engine (vendor/tiny-voca-js, Apache-2.0) run by the base image's node.
# Everything is pinned: base image digest, torch, the code commit and the model files' sha256.
FROM cloudron/base:5.0.0@sha256:04fd70dbd8ad6149c19de39e35718e024417c3e01dc9c6637eaf4a41ec4e596c

RUN apt-get update \
 && apt-get install -y --no-install-recommends espeak-ng python3-venv \
 && rm -rf /var/lib/apt/lists/*

RUN python3 -m venv /app/code/venv \
 && /app/code/venv/bin/pip install --no-cache-dir torch==2.5.1 --index-url https://download.pytorch.org/whl/cpu \
 && /app/code/venv/bin/pip install --no-cache-dir numpy==2.1.3 \
 && /app/code/venv/bin/pip install --no-cache-dir --no-deps \
      "tiny-voca @ git+https://github.com/yoch/tiny-voca@9662a249d8ced6957d9f85665468f93df84fbea8"

ARG FR_REV=502ebbc0b9d442d056da1ef60926646394a2dbc8
ARG EN_REV=5fe06641d0afecb3c04bc9faca2cf64d9b2b1600
RUN mkdir -p /app/code/models && cd /app/code/models \
 && curl -fsSL -o tiny-voca-french.pt "https://huggingface.co/ymelka/tiny-voca-french/resolve/${FR_REV}/tiny-voca-french.pt" \
 && curl -fsSL -o tiny-voca-js.gguf "https://huggingface.co/n4ze3m/tiny-voca/resolve/${EN_REV}/gguf/tiny-voca-js.gguf" \
 && echo "2b6a78c4226211f6ac5c78d69f1aacfcb4f07bf6ad6b3508f501acc01450a0d4  tiny-voca-french.pt" | sha256sum -c - \
 && echo "8436ad1c9b57c3533c925588a1b3563f906079a89c081ac0bec9f31ad6e28653  tiny-voca-js.gguf" | sha256sum -c -

COPY package.json /app/code/package.json
COPY vendor/tiny-voca-js /app/code/vendor/tiny-voca-js
COPY server/voice_server.py server/text_rules.py server/english.mjs /app/code/server/
ENV PORT=8000 PYTHONDONTWRITEBYTECODE=1 HOME=/tmp
EXPOSE 8000
USER cloudron
ENV VOICE_ENGLISH_MODEL=/app/code/models/tiny-voca-js.gguf
CMD ["/app/code/venv/bin/python", "-I", "/app/code/server/voice_server.py"]

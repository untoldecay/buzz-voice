# Voice server for the Buzz Voice plugin, packaged for Cloudron. Build from the repository root:
#   docker build -f server/Dockerfile -t <image> .
# French: tiny-voca French branch (yoch/tiny-voca, Apache-2.0) with eSpeak NG as its phonemizer.
# English: the plugin's engine (vendor/tiny-voca-js, Apache-2.0) run by the base image's node.
# Better voices: Kokoro-82M v1.0 (hexgrad, Apache-2.0) through kokoro-onnx (MIT); model files from
# kokoro-onnx's model-files-v1.0 release, checked by the sha256 taken on 2026-12-20.
# Everything is pinned: base image digest, torch, the code commit and the model files' sha256.
FROM cloudron/base:5.0.0@sha256:04fd70dbd8ad6149c19de39e35718e024417c3e01dc9c6637eaf4a41ec4e596c

# The base image's Redis apt source has an expired key, and Redis isn't used here.
RUN rm -f /etc/apt/sources.list.d/redis.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends espeak-ng python3-venv \
 && rm -rf /var/lib/apt/lists/*

RUN python3 -m venv /app/code/venv \
 && /app/code/venv/bin/pip install --no-cache-dir torch==2.5.1 --index-url https://download.pytorch.org/whl/cpu \
 && /app/code/venv/bin/pip install --no-cache-dir numpy==2.1.3 \
 && /app/code/venv/bin/pip install --no-cache-dir --no-deps \
      "tiny-voca @ git+https://github.com/yoch/tiny-voca@9662a249d8ced6957d9f85665468f93df84fbea8" \
 && /app/code/venv/bin/pip install --no-cache-dir kokoro-onnx==0.6.1 onnxruntime==1.32.0 phonemizer==3.6.0 \
      espeakng-loader==0.2.4 joblib==1.6.0 attrs==26.1.0 dlinfo==2.0.0 typing-extensions==4.16.0 \
      flatbuffers==25.12.19 packaging==26.4 protobuf==7.36.2 numpy==2.1.3

ARG FR_REV=502ebbc0b9d442d056da1ef60926646394a2dbc8
ARG EN_REV=5fe06641d0afecb3c04bc9faca2cf64d9b2b1600
ARG KOKORO=https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0
RUN mkdir -p /app/code/models && cd /app/code/models \
 && curl -fsSL -o tiny-voca-french.pt "https://huggingface.co/ymelka/tiny-voca-french/resolve/${FR_REV}/tiny-voca-french.pt" \
 && curl -fsSL -o tiny-voca-js.gguf "https://huggingface.co/n4ze3m/tiny-voca/resolve/${EN_REV}/gguf/tiny-voca-js.gguf" \
 && echo "2b6a78c4226211f6ac5c78d69f1aacfcb4f07bf6ad6b3508f501acc01450a0d4  tiny-voca-french.pt" | sha256sum -c - \
 && curl -fsSL -o kokoro-v1.0.onnx "${KOKORO}/kokoro-v1.0.onnx" \
 && curl -fsSL -o voices-v1.0.bin "${KOKORO}/voices-v1.0.bin" \
 && echo "8436ad1c9b57c3533c925588a1b3563f906079a89c081ac0bec9f31ad6e28653  tiny-voca-js.gguf" | sha256sum -c - \
 && echo "7d5df8ecf7d4b1878015a32686053fd0eebe2bc377234608764cc0ef3636a6c5  kokoro-v1.0.onnx" | sha256sum -c - \
 && echo "bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d  voices-v1.0.bin" | sha256sum -c -

COPY package.json /app/code/package.json
COPY vendor/tiny-voca-js /app/code/vendor/tiny-voca-js
COPY server/voice_server.py server/text_rules.py server/english.mjs /app/code/server/
ENV PORT=8000 PYTHONDONTWRITEBYTECODE=1 HOME=/tmp
EXPOSE 8000
USER cloudron
ENV VOICE_ENGLISH_MODEL=/app/code/models/tiny-voca-js.gguf
CMD ["/app/code/venv/bin/python", "-I", "/app/code/server/voice_server.py"]

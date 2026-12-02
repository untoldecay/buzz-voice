// Audio: WAV decoding and a player that plays chunks back to back.

/** 16-bit mono PCM WAV bytes -> { audio: Float32Array, rate }. */
export function decodeWav(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (tag(0) !== "RIFF" || tag(8) !== "WAVE") throw new Error("not a WAV file");
  let rate = 24000;
  let bits = 16;
  for (let at = 12; at + 8 <= bytes.length; ) {
    const id = tag(at);
    const size = view.getUint32(at + 4, true);
    if (id === "fmt ") {
      rate = view.getUint32(at + 12, true);
      bits = view.getUint16(at + 22, true);
    } else if (id === "data") {
      if (bits !== 16) throw new Error("expected 16-bit audio");
      const count = Math.min(size, bytes.length - at - 8) >> 1;
      const audio = new Float32Array(count);
      for (let i = 0; i < count; i++) audio[i] = view.getInt16(at + 8 + 2 * i, true) / 32768;
      return { audio, rate };
    }
    at += 8 + size + (size & 1);
  }
  throw new Error("WAV file has no audio");
}

export function base64Bytes(text) {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Plays chunks without gaps. `drained()` resolves once all queued audio has played. */
export function createPlayer(makeContext = () => new AudioContext()) {
  let context;
  let sources = new Set();
  let nextAt = 0;
  let waiters = [];

  const settle = () => {
    if (sources.size) return;
    const list = waiters;
    waiters = [];
    list.forEach((resolve) => resolve());
  };

  return {
    /** Queue one chunk; `onStart` runs when its sound begins. */
    enqueue(audio, rate, onStart) {
      if (!audio.length) return;
      context ??= makeContext();
      if (context.state === "suspended") context.resume?.();
      const buffer = context.createBuffer(1, audio.length, rate);
      buffer.getChannelData(0).set(audio);
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(context.destination);
      const at = Math.max(nextAt, context.currentTime + 0.03);
      nextAt = at + buffer.duration;
      sources.add(source);
      source.onended = () => {
        sources.delete(source);
        settle();
      };
      source.start(at);
      if (onStart) setTimeout(onStart, Math.max(0, (at - context.currentTime) * 1000));
    },
    drained() {
      return sources.size ? new Promise((resolve) => waiters.push(resolve)) : Promise.resolve();
    },
    stop() {
      const playing = sources;
      sources = new Set();
      nextAt = 0;
      playing.forEach((source) => {
        source.onended = null;
        try {
          source.stop();
        } catch {
          // Not started yet.
        }
      });
      settle();
    },
  };
}

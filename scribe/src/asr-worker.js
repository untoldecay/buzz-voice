// asr-worker.js (Scribe) — live speech recognition with our own wasm32 build of TinyASR (scribe-asr.wasm). Plain JS, no deps.
//
// Runs two ways:
//  - as a Worker body (classic worker, e.g. from a Blob URL): it answers the messages below;
//  - in node (require): exports { AsrEngine, createDownsampler, downsample48to16 } for tests.
//
// Protocol (worker <- page):
//   {type:"load", wasm: ArrayBuffer|WebAssembly.Module, models: {"fr-de.tzf": ArrayBuffer, "silero_vad.onnx": ...,
//          "tinylid.bin"?: ...}}           every *.tzf is a recognizer; silero_vad.onnx is required; tinylid.bin is
//                                          needed only for lang "auto" / "detect". Buffers are copied into wasm memory
//                                          and can be transferred (they are not kept).
//   {type:"start", lang: "fr"|"auto", beam?: 1, lowCpu?: false, resetOnFinal?: false, maxOpenS?: 25, autoSeconds?: 3}
//   {type:"audio", samples: Float32Array}  16 kHz mono in [-1, 1], any length (e.g. 320 = 20 ms)
//   {type:"audio48", samples: Float32Array} the same at 48 kHz (Buzz's huddle audio), downsampled here
//   {type:"stop"}                          end of audio: the rest becomes final, then {type:"stopped"}
//   {type:"detect", samples: Float32Array} language of a 16 kHz clip -> {type:"lang", lang, p}
//   {type:"stats"}                         -> {type:"stats", wasmBytes, restarts}
// Worker -> page:
//   {type:"ready", langs: {"fr": "fr-de.tzf", ...}, ms}   after load
//   {type:"partial", text}                  the words not final yet (replaces the previous partial; "" = none)
//   {type:"final", text, lang, start, end}  a finished sentence (start/end: s since "start"); clears the partial
//   {type:"lang", lang, p}                  language picked by tinylid (lang "auto", or a "detect" request)
//   {type:"stopped"}
//   {type:"error", message, fatal}          fatal: the wasm instance trapped; send "load" again
"use strict";

const SCRIBE_SR = 16000;

class AsrEngine {
  constructor(post) {
    this.post = post;
    this.x = null;          // wasm exports
    this.models = [];       // [{file, ptr, langs: []}]
    this.langMap = {};      // lang -> model
    this.lid = 0;
    this.s = 0;             // session pointer
    this.lang = null;
    this.buf = 0; this.bufLen = 0; // reusable sample buffer (floats)
    this.lastPartial = "";
    this.auto = null;       // {need, chunks: [], n, opts} while waiting for enough audio to pick a language
  }

  // ---- wasm helpers
  mem() { return new Uint8Array(this.x.memory.buffer); }
  str(p) {
    if (!p) return null;
    const m = this.mem(); let e = p; while (m[e]) e++;
    return new TextDecoder().decode(m.subarray(p, e));
  }
  put(bytes) {
    const p = this.x.scribe_alloc(bytes.length);
    if (!p) throw new Error("out of memory (" + bytes.length + " bytes)");
    this.mem().set(bytes, p);
    return p;
  }
  cstr(s) { const b = new TextEncoder().encode(s + "\0"); return [this.put(b), b.length]; }
  err(what) { return new Error(what + ": " + (this.str(this.x.scribe_last_error()) || "failed")); }
  samples(a) {
    if (a.length > this.bufLen) {
      if (this.buf) this.x.scribe_free(this.buf, this.bufLen * 4);
      this.bufLen = Math.max(a.length, 4096);
      this.buf = this.x.scribe_alloc(this.bufLen * 4);
    }
    new Float32Array(this.x.memory.buffer, this.buf, a.length).set(a);
    return this.buf;
  }

  // ---- messages
  handle(m) {
    try {
      switch (m.type) {
        case "load": return this.load(m);
        case "start": return this.start(m);
        case "audio": return this.audio(m.samples);
        case "audio48": return this.audio((this.ds ??= createDownsampler())(m.samples));
        case "stop": return this.stop();
        case "detect": { const r = this.detect(m.samples); return this.post({ type: "lang", lang: r.lang, p: r.p }); }
        case "stats": return this.post({ type: "stats", wasmBytes: this.x ? this.x.memory.buffer.byteLength : 0, restarts: this.s ? this.x.scribe_session_restarts(this.s) : 0 });
        default: throw new Error("unknown message type " + m.type);
      }
    } catch (e) {
      const fatal = typeof WebAssembly !== "undefined" && e instanceof WebAssembly.RuntimeError;
      if (fatal) { this.x = null; this.s = 0; this.models = []; this.langMap = {}; this.lid = 0; this.buf = 0; this.bufLen = 0; }
      this.post({ type: "error", message: String(e && e.message || e), fatal });
    }
  }

  load(m) {
    const t = now();
    if (this.x) this.unload();
    const mod = m.wasm instanceof WebAssembly.Module ? m.wasm : new WebAssembly.Module(m.wasm);
    this.x = new WebAssembly.Instance(mod, { env: { now: () => now() / 1000 } }).exports;
    const files = m.models || {};
    const vadBuf = files["silero_vad.onnx"];
    if (!vadBuf) throw new Error("load: silero_vad.onnx is required");
    const vad = new Uint8Array(vadBuf);
    const vp = this.put(vad);
    try {
      for (const [file, buf] of Object.entries(files)) {
        if (!file.endsWith(".tzf")) continue;
        const b = new Uint8Array(buf);
        const ap = this.put(b);
        const ptr = this.x.scribe_models_load(ap, b.length, vp, vad.length);
        this.x.scribe_free(ap, b.length);
        if (!ptr) throw this.err("load " + file);
        const langs = this.str(this.x.scribe_models_langs(ptr)).split(",").filter(Boolean);
        const model = { file, ptr, langs };
        this.models.push(model);
        for (const l of langs) if (!this.langMap[l]) this.langMap[l] = model;
      }
      if (!this.models.length) throw new Error("load: no .tzf recognizer given");
      const lidBuf = files["tinylid.bin"];
      if (lidBuf) {
        const b = new Uint8Array(lidBuf);
        const lp = this.put(b);
        this.lid = this.x.scribe_lid_load(lp, b.length, vp, vad.length);
        this.x.scribe_free(lp, b.length);
        if (!this.lid) throw this.err("load tinylid.bin");
      }
    } finally {
      this.x.scribe_free(vp, vad.length);
    }
    const langs = {};
    for (const [l, mo] of Object.entries(this.langMap)) langs[l] = mo.file;
    this.post({ type: "ready", langs, ms: Math.round(now() - t) });
  }

  unload() {
    this.endSession();
    for (const mo of this.models) this.x.scribe_models_free(mo.ptr);
    if (this.lid) this.x.scribe_lid_free(this.lid);
    if (this.buf) this.x.scribe_free(this.buf, this.bufLen * 4);
    this.models = []; this.langMap = {}; this.lid = 0; this.buf = 0; this.bufLen = 0;
  }

  endSession() {
    if (this.s) this.x.scribe_session_free(this.s);
    this.s = 0; this.auto = null; this.lastPartial = "";
  }

  start(m) {
    if (!this.x) throw new Error("start: load first");
    this.endSession();
    this.ds = createDownsampler();
    this.received = 0;  // 16 kHz samples since "start"
    this.offset = 0;    // seconds of audio before the session opened (finals' start/end count from "start")
    const opts = {
      beam: m.beam ?? 1,                       // greedy: upstream's web demo default (beam 4 ~20% slower in wasm)
      lowCpu: m.lowCpu ? 1 : 0,
      // off by default: tinyasr already trims its buffers (flat memory over 200 s either way) and the replay costs ~30% CPU
      resetOnFinal: m.resetOnFinal ? 1 : 0,
      maxOpenS: m.maxOpenS ?? 25,
    };
    if (m.lang === "auto") {
      if (!this.lid) throw new Error("start: lang \"auto\" needs tinylid.bin");
      this.auto = { need: Math.round((m.autoSeconds ?? 3) * SCRIBE_SR), chunks: [], n: 0, voiced: 0, opts };
      return;
    }
    this.open(m.lang, opts);
  }

  open(lang, o) {
    const model = this.langMap[lang] || this.langMap[String(lang).split(/[-_]/)[0]];
    if (!model) throw new Error("no loaded model has language " + lang + " (have: " + Object.keys(this.langMap).join(", ") + ")");
    const [lp, ln] = this.cstr(lang);
    this.s = this.x.scribe_session_new(model.ptr, lp, o.beam, o.lowCpu, o.resetOnFinal, o.maxOpenS);
    this.x.scribe_free(lp, ln);
    if (!this.s) throw this.err("start " + lang);
    this.lang = lang;
  }

  audio(a) {
    if (!(a instanceof Float32Array)) a = new Float32Array(a);
    this.received = (this.received || 0) + a.length;
    if (this.auto) {
      const au = this.auto;
      au.chunks.push(a.slice()); au.n += a.length;
      // Only speech counts toward the seconds language id needs (a call starts with silence), and at most
      // the last 30 s are kept.
      if (rms(a) > 0.005) au.voiced += a.length;
      while (au.n > 30 * SCRIBE_SR && au.chunks.length > 1) au.n -= au.chunks.shift().length;
      if (au.voiced < au.need) return;
      const all = concat(au.chunks, au.n);
      const r = this.detect(all, Object.keys(this.langMap).join(","));
      const lang = r.lang || Object.keys(this.langMap)[0];
      this.post({ type: "lang", lang, p: r.p });
      this.auto = null;
      this.open(lang, au.opts);
      this.offset = (this.received - all.length) / SCRIBE_SR;
      a = all; // replay what was buffered
    }
    if (!this.s) return;
    this.emit(this.x.scribe_session_push(this.s, this.samples(a), a.length));
  }

  stop() {
    if (this.auto && this.auto.n) {  // stopped before enough audio for language id: decide on what there is
      const au = this.auto; au.need = 0; this.audio(new Float32Array(0));
    }
    if (this.s) this.emit(this.x.scribe_session_finish(this.s));
    this.endSession();
    this.post({ type: "stopped" });
  }

  detect(a, candidates) {
    if (!this.lid) throw new Error("detect: load tinylid.bin first");
    if (!(a instanceof Float32Array)) a = new Float32Array(a);
    const [cp, cn] = this.cstr(candidates ?? Object.keys(this.langMap).join(","));
    const r = JSON.parse(this.str(this.x.scribe_lid_detect(this.lid, this.samples(a), a.length, cp)));
    this.x.scribe_free(cp, cn);
    return r;
  }

  emit(p) {
    const ev = JSON.parse(this.str(p) || "[]");
    let partial = null;
    for (const e of ev) {
      if (e.type === "final") {
        partial = null; this.lastPartial = ""; // a final ends the partial it came from
        this.post({ type: "final", text: e.text, lang: this.lang, start: e.start + (this.offset || 0), end: e.end + (this.offset || 0) });
      } else if (e.type === "partial") {
        partial = e.text;
      }
    }
    if (partial !== null && partial !== this.lastPartial) {
      this.lastPartial = partial;
      this.post({ type: "partial", text: partial });
    }
  }
}

function rms(a) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * a[i];
  return a.length ? Math.sqrt(sum / a.length) : 0;
}

function concat(chunks, n) {
  const out = new Float32Array(n); let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

function now() { return (typeof performance !== "undefined" ? performance : Date).now(); }

// ---- 48 kHz -> 16 kHz: windowed-sinc low-pass (cut-off 7 kHz, 63 taps, Blackman) and keep every 3rd sample.
// createDownsampler() keeps state across chunks (any chunk length); downsample48to16 is for one whole buffer.
function makeTaps() {
  const N = 63, fc = 7000 / 48000, h = new Float32Array(N); let sum = 0;
  for (let i = 0; i < N; i++) {
    const k = i - (N - 1) / 2;
    const sinc = k === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * k) / (Math.PI * k);
    const w = 0.42 - 0.5 * Math.cos(2 * Math.PI * i / (N - 1)) + 0.08 * Math.cos(4 * Math.PI * i / (N - 1));
    h[i] = sinc * w; sum += h[i];
  }
  for (let i = 0; i < N; i++) h[i] /= sum;
  return h;
}

function createDownsampler() {
  const h = makeTaps(), N = h.length;
  let hist = new Float32Array(N - 1); // the last N-1 input samples
  let phase = 0;                       // input samples to skip before the next output
  return function (x) {
    const buf = new Float32Array(hist.length + x.length);
    buf.set(hist); buf.set(x, hist.length);
    const out = [];
    let i = phase;
    for (; i + N <= buf.length; i += 3) {
      let acc = 0;
      for (let k = 0; k < N; k++) acc += buf[i + k] * h[k];
      out.push(acc);
    }
    phase = i - (buf.length - (N - 1));
    hist = buf.slice(buf.length - (N - 1));
    return Float32Array.from(out);
  };
}

function downsample48to16(x) { return createDownsampler()(x); }

// ---- wiring
if (typeof module !== "undefined" && module.exports) {
  module.exports = { AsrEngine, createDownsampler, downsample48to16 };
} else if (typeof self !== "undefined" && typeof self.postMessage === "function" && typeof window === "undefined") {
  const engine = new AsrEngine(m => self.postMessage(m));
  self.onmessage = ev => engine.handle(ev.data);
}

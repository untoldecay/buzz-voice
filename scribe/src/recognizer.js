// The recognizer: one Web Worker running our wasm build of TinyASR, kept for
// the plugin's life once a huddle has used it. One listening session at a time.

const READY_MS = 60000;

export function createRecognizer({ workerSource, wasm, models }) {
  let worker;
  let loaded; // the language setting the worker's models were loaded for
  let loading;
  let session;

  function spawn() {
    const url = URL.createObjectURL(new Blob([workerSource], { type: "text/javascript" }));
    try {
      worker = new Worker(url);
    } finally {
      URL.revokeObjectURL(url);
    }
    worker.onmessage = (event) => session?.handle(event.data);
    worker.onerror = (event) => session?.handle({ type: "error", message: event.message || "the recognizer stopped", fatal: true });
  }

  function dispose() {
    worker?.terminate();
    worker = undefined;
    loaded = undefined;
  }

  /** Loads the models for `lang` into the worker (once). */
  function prepare(lang) {
    if (worker && loaded === lang) return Promise.resolve();
    loading ??= (async () => {
      try {
        dispose();
        const files = await models.load(lang);
        spawn();
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("the recognizer took too long to start")), READY_MS);
          worker.onmessage = ({ data }) => {
            if (data.type === "ready") resolve();
            else if (data.type === "error") reject(new Error(data.message));
            else return;
            clearTimeout(timer);
            worker.onmessage = (event) => session?.handle(event.data);
          };
          worker.postMessage({ type: "load", wasm: wasm(), models: files }, Object.values(files));
        });
        loaded = lang;
      } catch (e) {
        dispose();
        throw e;
      } finally {
        loading = undefined;
      }
    })();
    return loading;
  }

  /**
   * Starts listening. `onFinal({text, lang, start, end})` gets each finished
   * sentence (start/end in seconds of audio since this call), `onPartial(text)`
 * the words not final yet (they may still change), `onError(message)`
   * a failure. Returns {push(Float32Array at 48 kHz), stop(waitMs)}.
   */
  function start(lang, { onFinal, onPartial, onError }) {
    if (!worker) throw new Error("the recognizer is not ready");
    let stopped;
    const current = {
      handle(data) {
        if (data.type === "final" && data.text?.trim()) onFinal(data);
        else if (data.type === "partial") onPartial?.(data.text);
        else if (data.type === "stopped") stopped?.();
        else if (data.type === "error") {
          if (data.fatal) dispose();
          onError(data.message);
        }
      },
    };
    session = current;
    worker.postMessage({ type: "start", lang, beam: 1 });
    return {
      push(samples) {
        if (session === current && worker) worker.postMessage({ type: "audio48", samples }, [samples.buffer]);
      },
      /** Ends the session; finals still in the recognizer arrive through onFinal first. */
      stop(waitMs = 3000) {
        if (session !== current || !worker) return Promise.resolve();
        return new Promise((resolve) => {
          const timer = setTimeout(done, waitMs);
          function done() {
            clearTimeout(timer);
            if (session === current) session = undefined;
            resolve();
          }
          stopped = done;
          worker.postMessage({ type: "stop" });
        });
      },
    };
  }

  return { prepare, start, dispose, loaded: () => loaded };
}

/** Wall-clock time of a point in a session's audio, from checkpoints taken as audio arrives. */
export function createClock(rate = 48000) {
  const marks = []; // [sample, ms]
  let samples = 0;
  return {
    add(n, now = Date.now()) {
      if (!marks.length || samples - marks[marks.length - 1][0] >= rate / 2) marks.push([samples, now]);
      samples += n;
    },
    at(seconds) {
      const target = seconds * rate;
      let lo = 0;
      let hi = marks.length - 1;
      if (hi < 0) return Date.now();
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (marks[mid][0] <= target) lo = mid;
        else hi = mid - 1;
      }
      const [s, ms] = marks[lo];
      return ms + ((target - s) / rate) * 1000;
    },
  };
}

export function formatLine(text, ms, withTime) {
  if (!withTime) return text.trim();
  const d = new Date(ms);
  const two = (n) => String(n).padStart(2, "0");
  return `[${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}] ${text.trim()}`;
}

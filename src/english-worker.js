// The English voice, run in a Web Worker so the app never freezes while it
// speaks. tiny-voca's plain-JS engine (vendor/tiny-voca-js, Apache-2.0): one
// 8 MB GGUF holds the model and its phonemizer. Bundled into the plugin as a
// string by build.mjs.
//
// in:  {type: "load", buffer}  {type: "speak", id, text, voice, speed}  {type: "stop"}
// out: {type: "ready", voices, rate}  {type: "chunk", id, audio, last}  {type: "error", id?, message}
import { readGGUF, TinyVoca } from "../vendor/tiny-voca-js/tiny-voca.js";
import { fromGGUF } from "../vendor/tiny-voca-js/dizione/engine.js";
import { utterancesOf } from "../vendor/tiny-voca-js/text.js";

let voca;
let phonemizer;
let latest = 0;

const yieldToMessages = () => new Promise((resolve) => setTimeout(resolve, 0));

export async function handle(data, post) {
  if (data.type === "load") {
    const file = readGGUF(data.buffer);
    voca = new TinyVoca(file);
    phonemizer = await fromGGUF(file);
    post({ type: "ready", voices: voca.voices, rate: voca.config.sample_rate });
    return;
  }
  if (data.type === "stop") {
    latest += 1;
    return;
  }
  if (data.type !== "speak") return;
  const mine = ++latest;
  if (!voca) return post({ type: "error", id: data.id, message: "the English voice is not loaded" });
  const parts = utterancesOf(data.text, phonemizer, voca.config.max_tokens - 12);
  if (!parts.length) return post({ type: "chunk", id: data.id, audio: new Float32Array(0), last: true });
  for (let i = 0; i < parts.length; i++) {
    await yieldToMessages();
    if (mine !== latest) return;
    const { audio } = voca.synthesize(parts[i].ids, parts[i].stress, { voice: data.voice, speed: data.speed, seed: i });
    post({ type: "chunk", id: data.id, audio, last: i === parts.length - 1 }, [audio.buffer]);
  }
}

if (typeof self !== "undefined" && typeof self.postMessage === "function" && typeof window === "undefined") {
  self.onmessage = ({ data }) =>
    handle(data, (message, transfer) => self.postMessage(message, transfer ?? [])).catch((error) =>
      self.postMessage({ type: "error", id: data?.id, message: String(error?.message ?? error) }),
    );
}

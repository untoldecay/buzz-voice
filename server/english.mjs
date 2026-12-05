// The voice server's English voice: the plugin's engine, tiny-voca's plain-JS one
// (vendor/tiny-voca-js, Apache-2.0), run by node so both speak alike.
//
// One JSON request per line on stdin, one JSON answer per line on stdout, in order:
//   {"text", "voice", "speed"} -> {"rate", "pcm": base64 16-bit mono}  (empty pcm: nothing to say)
//   a request that fails      -> {"error": message}
// It never writes texts anywhere else.
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { readGGUF, TinyVoca } from "../vendor/tiny-voca-js/tiny-voca.js";
import { fromGGUF } from "../vendor/tiny-voca-js/dizione/engine.js";
import { utterancesOf } from "../vendor/tiny-voca-js/text.js";

const bytes = readFileSync(process.argv[2]);
const file = readGGUF(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
const voca = new TinyVoca(file);
const phonemizer = await fromGGUF(file);
const rate = voca.config.sample_rate;

function speak({ text, voice, speed }) {
  if (!voca.voices.includes(voice)) throw new Error(`voice must be one of ${voca.voices}`);
  const parts = utterancesOf(String(text), phonemizer, voca.config.max_tokens - 12);
  const pieces = parts.map((p, i) => voca.synthesize(p.ids, p.stress, { voice, speed, seed: i }).audio);
  const pcm = new Int16Array(pieces.reduce((n, a) => n + a.length, 0));
  let at = 0;
  for (const audio of pieces) for (const s of audio) pcm[at++] = Math.round(Math.max(-1, Math.min(1, s)) * 32767);
  return { rate, pcm: Buffer.from(pcm.buffer).toString("base64") };
}

function answer(line) {
  try {
    return speak(JSON.parse(line));
  } catch (error) {
    return { error: String(error?.message ?? error) };
  }
}

process.stdout.write(JSON.stringify({ ready: true, voices: voca.voices, rate }) + "\n");
for await (const line of createInterface({ input: process.stdin })) {
  process.stdout.write(JSON.stringify(answer(line)) + "\n");
}

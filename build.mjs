// Builds plugin/plugin.js (Voice) and scribe-plugin/plugin.js (Scribe): Buzz loads one self-contained ES module with no
// imports, so the English worker is bundled first and inlined as a string.
import { build } from "esbuild";
import { readFileSync } from "node:fs";

const license = readFileSync("vendor/tiny-voca-js/SOURCE.md", "utf8").trim();

const worker = await build({
  entryPoints: ["src/english-worker.js"],
  bundle: true,
  format: "iife",
  minify: true,
  write: false,
  target: "es2022",
  legalComments: "none",
});

await build({
  entryPoints: ["src/plugin.js"],
  bundle: true,
  format: "esm",
  outfile: "plugin/plugin.js",
  target: "es2022",
  define: { __ENGLISH_WORKER__: JSON.stringify(worker.outputFiles[0].text) },
  banner: {
    js: [
      "// Voice for Buzz: https://github.com/untoldecay/buzz-voice. Built from src/ by build.mjs; edit there.",
      "// The English worker bundles tiny-voca's JS engine: " + license.split("\n")[0],
    ].join("\n"),
  },
});
console.log("built plugin/plugin.js");

// Scribe: the TinyASR worker (plain JS) and both wasm builds are inlined too.
const wasm = (file) => readFileSync(file).toString("base64");
await build({
  entryPoints: ["scribe/src/plugin.js"],
  bundle: true,
  format: "esm",
  outfile: "scribe-plugin/plugin.js",
  target: "es2022",
  define: {
    __ASR_WORKER__: JSON.stringify(readFileSync("scribe/src/asr-worker.js", "utf8")),
    __ASR_WASM__: JSON.stringify(wasm("scribe/vendor/scribe-asr.wasm")),
    __ASR_WASM_RELAXED__: JSON.stringify(wasm("scribe/vendor/scribe-asr-relaxed.wasm")),
  },
  banner: {
    js: [
      "// Scribe for Buzz: https://github.com/untoldecay/buzz-voice. Built from scribe/src by build.mjs; edit there.",
      "// Speech to text: TinyASR (github.com/dkaraush/tinyasr, Apache-2.0), built to wasm by scribe/asr/build.sh.",
    ].join("\n"),
  },
});
console.log("built scribe-plugin/plugin.js");

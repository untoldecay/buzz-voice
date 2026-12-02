// Builds plugin/plugin.js: Buzz loads one self-contained ES module with no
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

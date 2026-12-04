import { build } from "esbuild";
import { appendFile, copyFile, mkdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { brotliCompressSync, constants } from "node:zlib";

const require = createRequire(import.meta.url);
const dist = resolve("dist");
const ort = dirname(require.resolve("onnxruntime-web"));
await mkdir(dist, { recursive: true });

const common = {
  bundle: true,
  format: "cjs",
  platform: "node",
  target: "node22",
  external: ["obsidian", "@huggingface/transformers"],
  legalComments: "eof",
  metafile: true,
  minifyWhitespace: true,
  minifySyntax: true,
};

const worker = await build({
  ...common,
  entryPoints: ["src/bootstrap.worker.ts"],
  outfile: join(dist, "worker.cjs"),
  plugins: [{
    name: "contextforge-local-wasm",
    setup(builder) {
      builder.onResolve({ filter: /^onnxruntime-web\/wasm$/ }, () =>
        ({ path: join(ort, "ort.wasm.bundle.min.mjs") }));
      builder.onResolve({ filter: /^contextforge:wasm$/ }, () => ({ path: "runtime", namespace: "contextforge" }));
      builder.onLoad({ filter: /^runtime$/, namespace: "contextforge" }, async () => {
        const wasm = await readFile(join(ort, "ort-wasm-simd-threaded.wasm"));
        const compressed = brotliCompressSync(wasm, { params: { [constants.BROTLI_PARAM_QUALITY]: 6 } });
        return { contents: "export default " + JSON.stringify(compressed.toString("base64")) };
      });
    },
  }],
});

const built = await build({
  ...common,
  entryPoints: ["src/plugin.ts"],
  outfile: join(dist, "main.js"),
  footer: { js: "module.exports = module.exports.default;" },
  plugins: [{
    name: "contextforge-worker",
    setup(builder) {
      builder.onResolve({ filter: /^contextforge:worker$/ }, () => ({ path: "worker", namespace: "contextforge" }));
      builder.onLoad({ filter: /^worker$/, namespace: "contextforge" }, async () =>
        ({ contents: await readFile(join(dist, "worker.cjs"), "utf8"), loader: "text" }));
    },
  }],
});

const licenses = new Map();
for (const filename of new Set([...Object.keys(built.metafile.inputs), ...Object.keys(worker.metafile.inputs)])) {
  const packageDir = filename.replace(/\\/g, "/").match(/^(.*\/node_modules\/((?:@[^/]+\/)?[^/]+))\//);
  if (!packageDir || licenses.has(packageDir[1])) continue;
  const texts = [];
  for (const name of ["LICENSE", "LICENSE.md", "LICENSE.txt", "NOTICE", "ThirdPartyNotices.txt"]) {
    try { texts.push(await readFile(join(packageDir[1], name), "utf8")); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  licenses.set(packageDir[1], texts.length ? packageDir[2] + "\n" + texts.join("\n") : "");
}
const ortNotices = await Promise.all(["LICENSE", "ThirdPartyNotices"].map((name) =>
  readFile(new URL("./notices/onnxruntime-" + name + ".txt", import.meta.url), "utf8")));
const projectLicense = await readFile(new URL("../../LICENSE", import.meta.url), "utf8");
const notices = ["ContextForge", projectLicense, "ONNX Runtime Web 1.31.1 and its WebAssembly dependencies", ...ortNotices,
  ...[...licenses.values()].filter(Boolean)].join("\n\n");
await appendFile(join(dist, "main.js"), "\n/*! Bundled third-party notices\n" + notices.replace(/\*\//g, "* /") + "\n*/\n");

await Promise.all([
  copyFile("../../manifest.json", join(dist, "manifest.json")),
  copyFile("styles.css", join(dist, "styles.css")),
]);

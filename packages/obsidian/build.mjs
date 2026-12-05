import { build } from "esbuild";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { brotliCompressSync, constants } from "node:zlib";
import { packWasm } from "./src/wasm-payload.ts";

const require = createRequire(import.meta.url);
const dist = resolve("dist");
const ort = dirname(require.resolve("onnxruntime-web"));
const normalize = (text) => text.replace(/\r\n/g, "\n");
const readText = async (path) => normalize(await readFile(path, "utf8"));
const compress = (contents) => brotliCompressSync(contents, {
  params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_LGWIN]: 24 },
});
const normalizeSources = {
  name: "contextforge-lf",
  setup(builder) {
    builder.onLoad({ filter: /\.[cm]?[jt]s$/, namespace: "file" }, async ({ path }) => ({
      contents: await readText(path),
      loader: extname(path).endsWith("ts") ? "ts" : "js",
    }));
  },
};
await mkdir(dist, { recursive: true });

const common = {
  bundle: true,
  format: "cjs",
  platform: "node",
  target: "node22",
  external: ["obsidian", "@huggingface/transformers"],
  legalComments: "eof",
  metafile: true,
  minifyIdentifiers: true,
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
        return { contents: "export default " + JSON.stringify(packWasm(compress(wasm))) };
      });
      builder.onResolve({ filter: /^\.\.\/bpeRanks\/o200k_base\.js$/ }, ({ importer, path }) => {
        if (importer.replace(/\\/g, "/").includes("/gpt-tokenizer/")) {
          return { path: resolve(dirname(importer), path), namespace: "contextforge-ranks" };
        }
      });
      builder.onLoad({ filter: /./, namespace: "contextforge-ranks" }, async ({ path }) => {
        const { default: ranks } = await import(pathToFileURL(path).href);
        if (!Array.isArray(ranks) || ranks.length !== 199998 || ranks.some((rank) =>
          typeof rank !== "string" && !(Array.isArray(rank) && rank.every((byte) =>
            Number.isInteger(byte) && byte >= 0 && byte <= 255)))) {
          throw new Error("Unexpected o200k_base vocabulary format.");
        }
        return { contents: [
          'import { brotliDecompressSync } from "node:zlib";',
          'export default JSON.parse(brotliDecompressSync(Buffer.from(' +
            JSON.stringify(compress(Buffer.from(JSON.stringify(ranks))).toString("base64")) + ', "base64")).toString("utf8"));',
        ].join("\n") };
      });
    },
  }, normalizeSources],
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
        ({ contents: await readText(join(dist, "worker.cjs")), loader: "text" }));
    },
  }, normalizeSources],
});

const licenses = new Map();
const noticeNames = ["license", "license.md", "license.txt", "notice", "thirdpartynotices.txt"];
for (const filename of [...new Set([...Object.keys(built.metafile.inputs), ...Object.keys(worker.metafile.inputs)])].sort()) {
  const packageDir = filename.replace(/\\/g, "/").match(/^(.*\/node_modules\/((?:@[^/]+\/)?[^/]+))\//);
  if (filename.startsWith("contextforge-ranks:")) continue;
  if (!packageDir || licenses.has(packageDir[1])) continue;
  // npm packages use both uppercase and lowercase license filenames.
  const entries = (await readdir(packageDir[1], { withFileTypes: true }))
    .filter((entry) => entry.isFile()).map((entry) => entry.name).sort();
  const notices = noticeNames.flatMap((name) => entries.filter((entry) => entry.toLowerCase() === name));
  const texts = await Promise.all(notices.map((name) => readText(join(packageDir[1], name))));
  licenses.set(packageDir[1], texts.length ? packageDir[2] + "\n" + texts.join("\n") : "");
}
const ortNotices = await Promise.all(["LICENSE", "ThirdPartyNotices"].map((name) =>
  readText(new URL("./notices/onnxruntime-" + name + ".txt", import.meta.url))));
const projectLicense = await readText(new URL("../../LICENSE", import.meta.url));
const notices = ["Token Saver", projectLicense, "ONNX Runtime Web 1.31.1 and its WebAssembly dependencies", ...ortNotices,
  ...[...licenses.values()].filter(Boolean)].join("\n\n");
const main = join(dist, "main.js");
await writeFile(main, await readText(main) + "\n/*! Bundled third-party notices\n" + notices.replace(/\*\//g, "* /") + "\n*/\n");

function inputsBySize(metafile) {
  return Object.values(metafile.outputs).flatMap(({ inputs }) =>
    Object.entries(inputs).map(([input, { bytesInOutput }]) => ({
      input: input.replace(/\\/g, "/").replace(/^.*\/node_modules\//, "node_modules/"),
      bytesInOutput,
    })))
    .sort((a, b) => b.bytesInOutput - a.bytesInOutput);
}

await Promise.all([
  readText("../../manifest.json").then((text) => writeFile(join(dist, "manifest.json"), text)),
  readText("styles.css").then((text) => writeFile(join(dist, "styles.css"), "/*!\n" + projectLicense + "*/\n" + text)),
  writeFile(join(dist, "bundle-report.json"), JSON.stringify({
    mainBytes: Buffer.byteLength(await readText(main)),
    ui: inputsBySize(built.metafile), worker: inputsBySize(worker.metafile),
  }, null, 2) + "\n"),
]);

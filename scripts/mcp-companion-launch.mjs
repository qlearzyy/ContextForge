import { lstat, readFile } from "node:fs/promises";

const entries = { setup: "setup.js", server: "main.js" };
const command = process.argv[2];
try {
  const { protocol, runtime } = JSON.parse(await readFile(new URL("./install.json", import.meta.url), "utf8"));
  if (protocol !== 1 || typeof runtime !== "string" || !/^runtime-[a-f0-9-]{36}$/.test(runtime) ||
      !Object.hasOwn(entries, command)) throw new Error("Invalid installation");
  if (!(await lstat(new URL(runtime, import.meta.url))).isDirectory()) throw new Error("Redirected installation");
  process.argv.splice(2, 1);
  await import(new URL(runtime + "/packages/mcp/dist/" + entries[command], import.meta.url).href);
} catch {
  process.stderr.write("Token Saver companion is unavailable. Reinstall it from the official source archive.\n");
  process.exitCode = 1;
}

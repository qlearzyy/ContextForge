import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, copyFile, cp, lstat, mkdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(new URL("../", import.meta.url));
const home = await realpath(homedir());
const parent = join(home, ".contextforge");
const companion = join(parent, "mcp-companion");
const runtimeName = "runtime-" + randomUUID();
const stage = join(companion, runtimeName);
const windows = process.platform === "win32";
const npmScript = join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
let staged = false;
let activated = false;

async function safeDirectory(path) {
  await mkdir(path, { mode: 0o700 }).catch((error) => { if (error.code !== "EEXIST") throw error; });
  if (!(await lstat(path)).isDirectory()) throw new Error("Token Saver's installation directory is redirected.");
}

function run(executable, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { stdio: "inherit", cwd, windowsHide: true });
    child.once("error", reject);
    child.once("exit", (code) => code === 0 ? resolve() : reject(new Error("An installation step failed.")));
  });
}

async function publish(name, contents) {
  const scratch = join(companion, name + "." + randomUUID() + ".tmp");
  const target = join(companion, name);
  const info = await lstat(target).catch((error) => { if (error.code !== "ENOENT") throw error; });
  if (info && (!info.isFile() || info.nlink !== 1)) throw new Error("The existing installation is redirected.");
  await writeFile(scratch, contents, { flag: "wx", mode: 0o600 });
  await rename(scratch, target);
}

try {
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 22 || major === 22 && minor < 20) throw new Error("Install Node.js 22.20 or newer from https://nodejs.org/.");
  const npmWithNode = await access(npmScript).then(() => true, () => false);
  if (windows && !npmWithNode) throw new Error("Install Node.js with npm from https://nodejs.org/.");
  const npm = (args) => run(npmWithNode ? process.execPath : "npm", npmWithNode ? [npmScript, ...args] : args, stage);
  await safeDirectory(parent);
  await safeDirectory(companion);
  await mkdir(stage, { mode: 0o700 });
  staged = true;
  for (const name of ["package.json", "package-lock.json", "tsconfig.workspaces.json", "LICENSE"]) {
    await copyFile(join(source, name), join(stage, name));
  }
  for (const name of ["engine", "mcp", "cli", "obsidian"]) {
    const from = join(source, "packages", name);
    const to = join(stage, "packages", name);
    const build = name === "engine" || name === "mcp";
    await mkdir(to, { recursive: true, mode: 0o700 });
    await copyFile(join(from, "package.json"), join(to, "package.json"));
    if (build) {
      await copyFile(join(from, "tsconfig.json"), join(to, "tsconfig.json"));
      await cp(join(from, "src"), join(to, "src"), { recursive: true });
    }
    if (name === "mcp" || name === "cli") await cp(join(from, "bin"), join(to, "bin"), { recursive: true });
  }
  await npm(["ci", "--ignore-scripts", "--no-audit", "--no-fund", "--include-workspace-root",
    "--workspace", "@contextforge/engine", "--workspace", "@contextforge/mcp"]);
  for (const workspace of ["engine", "mcp"]) await npm(["run", "build", "--workspace", "@contextforge/" + workspace]);
  await run(process.execPath, [join(stage, "packages", "mcp", "bin", "token-saver-mcp.js"), "--help"], stage);
  await publish("launch.mjs", await readFile(new URL("./mcp-companion-launch.mjs", import.meta.url)));
  await publish("install.json", JSON.stringify({ protocol: 1, node: await realpath(process.execPath), runtime: runtimeName }) + "\n");
  activated = true;
  process.stdout.write("\nToken Saver companion is ready. Open Obsidian → Token Saver → MCP Connections → Refresh clients.\n");
} catch (error) {
  if (staged && !activated && await realpath(stage).catch(() => undefined) === stage) {
    await rm(stage, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
  }
  process.stderr.write("\nCould not install the Token Saver companion. " + (error?.message || "") + "\n");
  process.exitCode = 1;
}

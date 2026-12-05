import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import { FileSystemAdapter } from "obsidian";
import type TokenSaverPlugin from "./plugin.js";
import { loadSettings } from "./settings.js";

export const clientLabels = {
  codex: "Codex", "claude-code": "Claude Code", "claude-desktop": "Claude Desktop", cursor: "Cursor",
} as const;
export type ClientId = keyof typeof clientLabels;
export type Operation = "connect" | "repair" | "disconnect";
type Request = { action: "status" | "preview" | "apply" | "test"; client?: ClientId; operation?: Operation; approval?: string };
export type DetectedClient = { id: ClientId; status: string; legacy: boolean };
export type Preview = {
  approval: string; name: string; operation: Operation; vault: string; key: string; managed: string;
  file: string; changeClient: boolean; method: string; legacy: boolean; mode: string; rules: string[];
  entry: { command: string; args: string[] };
  folders: string[]; files: string[];
};
type Reply = { clients?: DetectedClient[]; desktopDetection?: boolean; preview?: Preview; message?: string; backup?: string; error?: string };

export const installMessage = "Install the separate Token Saver companion, then refresh. It needs Node.js 22.20 or newer with npm.";
const missing = (error: unknown) => error instanceof Error && "code" in error && error.code === "ENOENT";

async function regularFile(path: string) {
  const info = await lstat(path);
  if (!info.isFile() || info.nlink !== 1 || info.size > 2_000_000) throw new Error("A Token Saver setup file is redirected or invalid.");
  return readFile(path);
}

async function installedCompanion() {
  const home = await realpath(homedir());
  const base = join(home, ".contextforge");
  const directory = join(base, "mcp-companion");
  try {
    for (const path of [base, directory]) {
      if (!(await lstat(path)).isDirectory()) throw new Error("The companion folder is redirected.");
    }
    const marker = await regularFile(join(directory, "install.json"));
    const metadata = JSON.parse(marker.toString("utf8")) as { protocol?: unknown; node?: unknown };
    const launcher = join(directory, "launch.mjs");
    const node = metadata.node;
    if (metadata.protocol !== 1 || typeof node !== "string" || !isAbsolute(node) ||
      !/^node(?:\.exe)?$/i.test(basename(node)) || !(await lstat(node)).isFile()) {
      throw new Error("Missing Node.js");
    }
    await regularFile(launcher);
    return { home, directory, launcher, node };
  } catch (error) {
    throw new Error(missing(error) ? installMessage : "The Token Saver companion or its Node.js installation is unavailable. Reinstall the companion, then refresh.");
  }
}

export async function companionRequest(plugin: TokenSaverPlugin, request: Request): Promise<Reply> {
  const installation = await installedCompanion();
  const vault = plugin.app.vault;
  const adapter = vault.adapter;
  if (!(adapter instanceof FileSystemAdapter)) throw new Error("Open a local desktop vault.");
  const root = await realpath(adapter.getBasePath());
  for (const path of [installation.directory, installation.node]) {
    const fromVault = relative(root, path);
    if (fromVault === "" || !isAbsolute(fromVault) && fromVault !== ".." && !fromVault.startsWith(".." + sep)) {
      throw new Error("Choose a vault outside the Token Saver and Node.js installation folders.");
    }
  }
  const configDir = vault.configDir;
  if (configDir.split("/").some((part) => !part || part === "." || part === ".." ||
    /[\\:*?"<>|]/.test(part) || [...part].some((char) => char.charCodeAt(0) < 32))) {
    throw new Error("The vault configuration directory is unsupported.");
  }
  const path = join(root, configDir, "plugins", "contextforge", "data.json");
  if ((await realpath(join(root, configDir))) !== join(root, configDir)) {
    throw new Error("The vault configuration directory is redirected.");
  }
  const settings = await regularFile(path).catch((error: unknown) => {
    if (missing(error)) return null;
    throw error;
  });
  if (settings && await realpath(path) !== path) throw new Error("The vault settings file is redirected.");
  const saved = loadSettings(settings ? JSON.parse(settings.toString("utf8")) as unknown : undefined);
  const state = JSON.stringify(saved);
  if (state !== JSON.stringify(plugin.settings)) throw new Error("Wait for Obsidian to save your settings, then retry.");
  const config = await plugin.run("mcpConfig", undefined);
  if (state !== JSON.stringify(plugin.settings)) throw new Error("Vault settings changed. Refresh and review the changes again.");
  const input = {
    ...request, config: {
      ...JSON.parse(config) as Record<string, unknown>, obsidianPolicy: {
        configDir, digest: settings && createHash("sha256").update(settings).digest("hex"),
      },
    },
  };
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  delete env.NODE_PATH;
  delete env.ELECTRON_RUN_AS_NODE;
  const buffer = JSON.stringify(input);
  if (Buffer.byteLength(buffer) > 8 * 1024 * 1024) throw new Error("The vault settings are too large.");
  return new Promise((resolve, reject) => {
    const child = execFile(installation.node, [installation.launcher, "setup"], {
      cwd: installation.home, env, windowsHide: true, timeout: 55_000, maxBuffer: 1024 * 1024,
    }, (error, stdout) => {
      if (error) { reject(new Error("The companion did not respond. Reinstall it or check the client, then retry.")); return; }
      try {
        const reply = JSON.parse(stdout) as Reply;
        if (typeof reply.error === "string") reject(new Error(reply.error));
        else resolve(reply);
      } catch {
        reject(new Error("The companion response was invalid. Reinstall the companion, then refresh."));
      }
    });
    child.stdin?.on("error", () => { /* An early child exit is reported by execFile. */ });
    child.stdin?.end(buffer);
  });
}

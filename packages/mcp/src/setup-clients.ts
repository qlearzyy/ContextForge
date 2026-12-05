import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, realpath } from "node:fs/promises";
import { delimiter, dirname, isAbsolute, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import type { snapshot } from "./setup-files.js";

type Snapshot = Awaited<ReturnType<typeof snapshot>>;
export type ClientId = "codex" | "claude-code" | "claude-desktop" | "cursor";
export type Target = { id: ClientId; file: string; binary?: string; script?: string; installed: boolean; needsLaunch?: boolean };
export type Entry = { command: string; args: string[] };
export type Servers = Record<string, unknown>;
export const clientNames: Record<ClientId, string> = {
  codex: "Codex", "claude-code": "Claude Code", "claude-desktop": "Claude Desktop", cursor: "Cursor",
};

const execute = promisify(execFile);
const exists = (path: string) => access(path).then(() => true, () => false);
export function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function inVault(path: string, vault: string) {
  const child = relative(vault, path);
  return child === "" || !isAbsolute(child) && child !== ".." && !child.startsWith(".." + sep);
}

async function windowsApps() {
  const found = new Map<string, string>();
  const windows = process.env.SystemRoot;
  if (!windows || !isAbsolute(windows)) return found;
  try {
    const shell = join(windows, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const command = "$apps = @(Get-AppxPackage | Where-Object { $_.Name -in 'OpenAI.Codex','Claude','AnthropicPBC.Claude' } " +
      "| Sort-Object Version -Descending | Select-Object Name,InstallLocation); ConvertTo-Json -InputObject $apps -Compress";
    const { stdout } = await execute(shell, ["-NoProfile", "-NonInteractive", "-Command", command], {
      windowsHide: true, timeout: 5000, maxBuffer: 64 * 1024,
    });
    const apps: unknown = JSON.parse(stdout);
    if (Array.isArray(apps)) for (const app of apps as unknown[]) {
      if (record(app) && typeof app.Name === "string" && typeof app.InstallLocation === "string" &&
        isAbsolute(app.InstallLocation) && !found.has(app.Name)) found.set(app.Name, app.InstallLocation);
    }
  } catch { /* Continue with application paths if the package inventory is unavailable. */ }
  return found;
}

export async function targets(home: string, vault: string): Promise<Target[]> {
  const win = process.platform === "win32", mac = process.platform === "darwin";
  const local = process.env.LOCALAPPDATA || join(home, "AppData", "Local");
  const roaming = process.env.APPDATA || join(home, "AppData", "Roaming");
  const config = process.env.XDG_CONFIG_HOME || join(home, ".config");
  const applications = [join(home, ".local", "share", "applications"), "/usr/local/share/applications", "/usr/share/applications"];
  if (process.env.XDG_DATA_HOME && isAbsolute(process.env.XDG_DATA_HOME)) {
    applications.unshift(join(process.env.XDG_DATA_HOME, "applications"));
  }
  const packaged = win ? await windowsApps() : new Map<string, string>();
  const base = win ? roaming : mac ? join(home, "Library", "Application Support") : config;
  const desktopName = "claude_desktop_config.json";
  const packageNames = ["Claude_pzs8sxrjxfjjc", "AnthropicPBC.Claude_fnn82j28hfe8t"];
  const desktopDirs = win ? [
    ...(process.env.CLAUDE_USER_DATA_DIR && isAbsolute(process.env.CLAUDE_USER_DATA_DIR) ? [process.env.CLAUDE_USER_DATA_DIR] : []),
    ...packageNames.map((name) => join(local, "Claude-Data", name)),
    join(local, "Claude-3p"),
    ...packageNames.map((name) => join(local, "Packages", name, "LocalCache", "Roaming", "Claude")),
    join(base, "Claude"),
  ] : [join(base, "Claude")];
  const desktopCandidates = await Promise.all(desktopDirs.map(async (dir) => ({
    dir, config: await exists(join(dir, desktopName)), preferences: await exists(join(dir, "Preferences")),
  })));
  const desktopOverride = win && process.env.CLAUDE_USER_DATA_DIR && isAbsolute(process.env.CLAUDE_USER_DATA_DIR)
    ? process.env.CLAUDE_USER_DATA_DIR : undefined;
  const activeDesktop = desktopCandidates.find(({ dir, config, preferences }) => dir === desktopOverride || config || preferences);
  const desktop = join(activeDesktop?.dir ?? join(base, "Claude"), desktopName);
  const cursor = join(home, ".cursor", "mcp.json");
  const customCodex = process.env.CODEX_HOME;
  const customClaude = process.env.CLAUDE_CONFIG_DIR;
  const codex = join(customCodex && isAbsolute(customCodex) ? customCodex : join(home, ".codex"), "config.toml");
  const claude = join(customClaude && isAbsolute(customClaude) ? customClaude : home, ".claude.json");
  const codexApp = packaged.get("OpenAI.Codex");
  const codexBundles = mac ? ["/Applications/Codex.app", join(home, "Applications", "Codex.app")] : [];
  const cliDirs = [...(process.env.PATH || "").split(delimiter), join(home, ".local", "bin"),
    join(home, "bin"),
    ...(mac ? ["/opt/homebrew/bin", "/usr/local/bin"] : []),
    ...(win ? [join(local, "Programs", "ClaudeCode"), join(local, "Programs", "Cursor", "resources", "app", "bin")] : [])];
  async function executable(name: string) {
    const dirs = name === "codex" ? [...cliDirs, ...codexBundles.map((app) => join(app, "Contents", "Resources")),
      ...(codexApp ? [join(codexApp, "app", "resources")] : [])] : cliDirs;
    for (const dir of dirs.filter(isAbsolute)) {
      const path = join(dir, win ? name + ".exe" : name);
      if (!await access(path, constants.X_OK).then(() => true, () => false)) continue;
      const executable = await realpath(path).catch(() => undefined);
      if (executable && !inVault(executable, vault)) return executable;
    }
    return undefined;
  }
  const [codexBin, claudeBin, cursorBin] = await Promise.all(["codex", "claude", "cursor"].map(executable));
  const codexNpm = join(roaming, "npm", "node_modules", "@openai", "codex", "bin", "codex.js");
  const codexScript = win && !codexBin && await exists(codexNpm) ? await realpath(codexNpm) : undefined;
  const safeCodexScript = codexScript && !inVault(codexScript, vault) ? codexScript : undefined;
  const desktopLocations = win ? [join(local, "AnthropicClaude", "Claude.exe"), join(local, "Programs", "Claude", "Claude.exe")] :
    mac ? ["/Applications/Claude.app", join(home, "Applications", "Claude.app")] :
      ["/usr/bin/claude-desktop", "/opt/Claude/claude", ...applications.flatMap((dir) =>
        [join(dir, "claude.desktop"), join(dir, "claude-desktop.desktop")])];
  const cursorLocations = win ? [join(local, "Programs", "cursor", "Cursor.exe"), join(process.env.ProgramFiles || "C:/Program Files", "Cursor", "Cursor.exe")] :
    mac ? ["/Applications/Cursor.app", join(home, "Applications", "Cursor.app")] :
      ["/usr/bin/cursor", "/opt/Cursor/cursor", ...applications.flatMap((dir) =>
        [join(dir, "cursor.desktop"), join(dir, "appimagekit-cursor.desktop")])];
  const any = async (paths: string[]) => (await Promise.all(paths.map(exists))).some(Boolean);
  const packagedClaude = packaged.has("Claude") || packaged.has("AnthropicPBC.Claude");
  return [
    { id: "codex", binary: codexBin ?? (safeCodexScript && process.execPath), script: safeCodexScript, file: codex,
      installed: Boolean(codexBin || safeCodexScript || codexApp) || await any([codex, ...codexBundles,
        ...(win ? [join(local, "Packages", "OpenAI.Codex_2p2nqsd0c76g0")] : [])]) },
    { id: "claude-code", binary: claudeBin, file: claude, installed: Boolean(claudeBin) || await exists(claude) },
    { id: "claude-desktop", file: desktop, installed: Boolean(activeDesktop) || packagedClaude || await any(desktopLocations),
      needsLaunch: packagedClaude && !activeDesktop },
    { id: "cursor", file: cursor, installed: Boolean(cursorBin) || await any([cursor, join(base, "Cursor", "User"), ...cursorLocations]) },
  ];
}

async function cli(target: Target, home: string, args: string[]) {
  if (!target.binary) throw new Error("Install or update the client’s command-line tool, then refresh.");
  const env: NodeJS.ProcessEnv = { ...process.env, DISABLE_TELEMETRY: "1", DISABLE_AUTOUPDATER: "1" };
  if (target.id === "codex") env.CODEX_HOME = dirname(target.file);
  if (env.CLAUDE_CONFIG_DIR && !isAbsolute(env.CLAUDE_CONFIG_DIR)) delete env.CLAUDE_CONFIG_DIR;
  try {
    return (await execute(target.binary, [...(target.script ? [target.script] : []), "mcp", ...args], {
      cwd: home, env, timeout: 12_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true,
    })).stdout;
  } catch {
    throw new Error("The client’s MCP command failed. Check its installation or configuration and try again.");
  }
}

export function jsonConfig(current: Snapshot) {
  const data: unknown = current ? JSON.parse(current.bytes.toString("utf8").replace(/^\uFEFF/, "")) : {};
  if (!record(data) || (data.mcpServers !== undefined && !record(data.mcpServers))) {
    throw new Error("The client settings are invalid. Fix the file in the client before trying again.");
  }
  return { data, servers: record(data.mcpServers) ? data.mcpServers : {} };
}

export async function serverEntries(target: Target, home: string, current: Snapshot): Promise<Servers> {
  if (target.id !== "codex") return jsonConfig(current).servers;
  const parsed: unknown = JSON.parse(await cli(target, home, ["list", "--json"]));
  if (!Array.isArray(parsed)) throw new Error("Update Codex to a version that supports MCP configuration.");
  const entries = new Map<string, unknown>();
  for (const server of parsed as unknown[]) {
    if (!record(server) || typeof server.name !== "string" || !record(server.transport)) {
      throw new Error("Codex returned an unknown MCP configuration format. Update Codex and try again.");
    }
    entries.set(server.name, { ...server.transport, enabled: server.enabled });
  }
  return Object.fromEntries(entries);
}

export async function changeRegistration(target: Target, home: string, key: string, entry: Entry | undefined) {
  if (target.id === "codex") {
    await cli(target, home, entry ? ["add", key, "--", entry.command, ...entry.args] : ["remove", key]);
  } else if (target.id === "claude-code") {
    await cli(target, home, entry
      ? ["add", "--scope", "user", "--transport", "stdio", key, "--", entry.command, ...entry.args]
      : ["remove", "--scope", "user", key]);
  }
}

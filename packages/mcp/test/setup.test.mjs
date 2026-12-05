import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const execute = promisify(execFile);
const digest = (text) => createHash("sha256").update(text).digest("hex");
const setupPath = fileURLToPath(new URL("../dist/setup.js", import.meta.url));
const initial = { preferences: { theme: "example" }, mcpServers: {
  unrelated: { command: "unused", args: ["--keep"] },
  contextforge: { command: "legacy", args: ["--unchanged"] },
} };

async function fixture(t) {
  const home = await mkdtemp(join(await realpath(tmpdir()), "token saver MCP é "));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }));
  const env = {
    ...process.env, HOME: home, USERPROFILE: home, APPDATA: join(home, "roaming"), LOCALAPPDATA: join(home, "local"),
    XDG_CONFIG_HOME: join(home, "config"), XDG_DATA_HOME: join(home, "data"), XDG_CACHE_HOME: join(home, "cache"),
    CODEX_HOME: join(home, "codex"), CLAUDE_CONFIG_DIR: join(home, "claude-code"),
    CLAUDE_USER_DATA_DIR: join(home, "claude-desktop"), DISABLE_TELEMETRY: "1", DISABLE_AUTOUPDATER: "1",
  };
  const vault = join(home, "Vault de test");
  const data = join(vault, ".custom-config", "plugins", "contextforge", "data.json");
  const launcher = join(home, ".contextforge", "mcp-companion", "launch.mjs");
  await Promise.all([dirname(data), dirname(launcher), env.CODEX_HOME, env.CLAUDE_CONFIG_DIR].map((path) => mkdir(path, { recursive: true })));
  const settings = { excludeFiles: ["hidden.md"] };
  const config = {
    toolProfile: "task",
    vaults: [{ id: "project", path: await realpath(vault), excludeFolders: [".custom-config", ".obsidian", ".git"],
      excludeFiles: settings.excludeFiles, projectRules: ["rules.md"] }],
    obsidianPolicy: { configDir: ".custom-config", digest: digest(JSON.stringify(settings)) },
  };
  await writeFile(data, JSON.stringify(settings));
  await writeFile(join(vault, "visible.md"), "# ALPACA-ID\n\nEligible context.\n");
  await writeFile(join(vault, "hidden.md"), "# ALPACA-ID\n\nHIDDEN-PASSAGE\n");
  await writeFile(launcher, 'process.argv.splice(2, 1); await import(' + JSON.stringify(new URL("../dist/main.js", import.meta.url).href) + ');');
  return { home, env, data, config, async call(action, client, operation, approval) {
    const process = execute(globalThis.process.execPath, [setupPath], { cwd: home, env, windowsHide: true });
    process.child.stdin.end(JSON.stringify({ action, client, operation, approval, config }));
    return JSON.parse((await process).stdout);
  } };
}

for (const client of ["cursor", "claude-desktop"]) {
  test(client + " preview, approval, backup, stdio and disconnect in an isolated profile", async (t) => {
    const { call, home, env, data, config } = await fixture(t);
    const file = client === "cursor" ? join(home, ".cursor", "mcp.json") :
      process.platform === "win32" ? join(env.CLAUDE_USER_DATA_DIR, "claude_desktop_config.json") :
      join(process.platform === "darwin" ? join(home, "Library", "Application Support") : env.XDG_CONFIG_HOME,
        "Claude", "claude_desktop_config.json");
    await mkdir(dirname(file), { recursive: true });
    const original = JSON.stringify(initial);
    await writeFile(file, original);
    const { clients } = await call("status");
    assert.equal(clients.find(({ id }) => id === client).status, "ready");
    const { preview } = await call("preview", client, "connect");
    assert.equal(preview.file, file);
    assert.deepEqual(preview.rules, ["rules.md"]);
    assert.equal(await readFile(file, "utf8"), original);
    assert.match((await call("apply", client, "connect", "0".repeat(64))).error, /since the preview/);
    await writeFile(file, original + "\n");
    assert.match((await call("apply", client, "connect", preview.approval)).error, /since the preview/);
    const latest = (await call("preview", client, "connect")).preview;
    const connected = await call("apply", client, "connect", latest.approval);
    assert.match(connected.message, /^Connected/);
    assert.equal(await readFile(join(connected.backup, "client-config.bak"), "utf8"), original + "\n");
    const installed = JSON.parse(await readFile(file, "utf8"));
    assert.deepEqual(installed.preferences, initial.preferences);
    for (const [key, value] of Object.entries(initial.mcpServers)) assert.deepEqual(installed.mcpServers[key], value);
    assert.match((await call("test", client)).message, /responded to the MCP handshake/);
    const mcp = new Client({ name: "test", version: "1.0.0" });
    const transport = new StdioClientTransport({ ...installed.mcpServers[latest.key], cwd: home, env });
    try {
      await mcp.connect(transport);
      const request = { name: "search_context", arguments: { query: "ALPACA-ID" } };
      const result = await mcp.callTool(request);
      assert.match(JSON.stringify(result), /visible\.md/);
      assert.doesNotMatch(JSON.stringify(result), /HIDDEN-PASSAGE/);
      const changed = JSON.stringify({ excludeFiles: ["hidden.md", "visible.md"] });
      await writeFile(data, changed);
      const refused = await mcp.callTool(request);
      assert.equal(refused.isError, true);
      assert.match(JSON.stringify(refused), /obsidian_settings_changed/);
      assert.doesNotMatch(JSON.stringify(refused), /Eligible context/);
      config.obsidianPolicy.digest = digest(changed);
      config.vaults[0].excludeFiles.push("visible.md");
      const repair = (await call("preview", client, "repair")).preview;
      assert.equal(repair.changeClient, false);
      assert.match((await call("apply", client, "repair", repair.approval)).message, /^Connected/);
      assert.deepEqual(JSON.parse(await readFile(file, "utf8")), installed);
      assert.match(JSON.stringify(await mcp.callTool(request)), /connection_changed/);
    } finally { await mcp.close(); }
    const off = (await call("preview", client, "disconnect")).preview;
    assert.match((await call("apply", client, "disconnect", off.approval)).message, /^Disconnected/);
    assert.deepEqual(JSON.parse(await readFile(file, "utf8")), initial);
  });
}

for (const [id, command] of [["codex", "codex"], ["claude-code", "claude"]]) {
  test(id + " registers and removes using the real client CLI in an isolated profile", {
    skip: process.env.TOKEN_SAVER_TEST_REAL_CLIENTS !== "1" && "Optional native client smoke",
  }, async (t) => {
    const { call, home, env } = await fixture(t);
    const executable = command + (process.platform === "win32" ? ".exe" : "");
    const cli = (args) => execute(executable, ["mcp", ...args], { cwd: home, env, windowsHide: true });
    const seed = id === "codex" ? ["add", "other", "--", process.execPath] :
      ["add", "--scope", "user", "--transport", "stdio", "other", "--", process.execPath];
    await cli(seed);
    const { preview } = await call("preview", id, "connect");
    assert.ok(preview);
    const original = await readFile(preview.file, "utf8");
    const applied = await call("apply", id, "connect", preview.approval);
    assert.match(applied.message, /^Connected/, applied.error);
    assert.equal(await readFile(join(applied.backup, "client-config.bak"), "utf8"), original);
    assert.match((await call("test", id)).message, /responded/);
    const off = (await call("preview", id, "disconnect")).preview;
    assert.match((await call("apply", id, "disconnect", off.approval)).message, /^Disconnected/);
    const content = await readFile(preview.file, "utf8");
    assert.match(content, /other/);
    assert.ok(!content.includes(preview.key));
  });
}

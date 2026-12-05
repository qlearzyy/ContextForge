import { createHash, randomUUID } from "node:crypto";
import { open, realpath, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { z } from "zod";
import { configSchema } from "./config.js";
import { assertObsidianPolicy } from "./obsidian-policy.js";
import { changeRegistration, clientNames, jsonConfig, record, serverEntries, targets } from "./setup-clients.js";
import type { ClientId, Entry, Target } from "./setup-clients.js";
import { privateDirectory, replaceFile, sameSnapshot, snapshot } from "./setup-files.js";

const clientId = z.enum(["codex", "claude-code", "claude-desktop", "cursor"]);
const operation = z.enum(["connect", "repair", "disconnect"]);
const requestSchema = z.strictObject({
  action: z.enum(["status", "preview", "apply", "test"]),
  client: clientId.optional(),
  operation: operation.optional(),
  approval: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  config: configSchema,
});
type Request = z.infer<typeof requestSchema>;
type Snapshot = Awaited<ReturnType<typeof snapshot>>;
const hash = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const fingerprint = (file: Snapshot) => file && [file.mode, hash(file.bytes)];

function isOwned(value: unknown, entry: Entry) {
  return record(value) && typeof value.command === "string" &&
    JSON.stringify(value.args) === JSON.stringify(entry.args);
}

function matches(value: unknown, entry: Entry) {
  return isOwned(value, entry) && record(value) && value.command === entry.command && value.enabled !== false &&
    (value.type === undefined || value.type === "stdio");
}

async function examine(target: Target, home: string, key: string, entry: Entry, managed: string, desired: Buffer) {
  if (!target.installed) {
    return { status: "missing", message: "Install the client and its command-line tool if required, then refresh." } as const;
  }
  if ((target.id === "codex" || target.id === "claude-code") && !target.binary) {
    return { status: "needs-cli", message: "The client was detected. Install its command-line tool, then refresh." } as const;
  }
  if (target.needsLaunch) {
    return { status: "needs-launch", message: "Open Claude Desktop once to set up its profile, then refresh." } as const;
  }
  const before = await snapshot(target.file);
  const settings = await snapshot(managed);
  const servers = await serverEntries(target, home, before);
  const existing = Object.hasOwn(servers, key) ? servers[key] : undefined;
  const owned = isOwned(existing, entry);
  const exact = matches(existing, entry);
  const registered = exact || owned && settings !== null;
  const status = existing !== undefined && !registered ? "external" :
    exact && settings?.bytes.equals(desired) ? "connected" : registered || settings ? "repair" : "ready";
  return {
    status, before, settings, servers, existing, owned, exact,
    legacy: Object.keys(servers).some((name) => name === "contextforge" || name === "token-saver"),
  } as const;
}

async function testConnection(entry: Entry, home: string) {
  const transport = new StdioClientTransport({ ...entry, cwd: home, stderr: "ignore" });
  const client = new Client({ name: "token-saver-setup", version: "1.0.0" });
  try {
    await client.connect(transport, { timeout: 12_000 });
    const tools = await client.listTools(undefined, { timeout: 12_000 });
    if (client.getServerVersion()?.name !== "contextforge" || !tools.tools.some(({ name }) => name === "search_context")) {
      throw new Error("Unexpected server");
    }
  } catch {
    throw new Error("The local server could not start. Reinstall the companion or repair the connection. For semantic mode, verify the local model.");
  } finally { await client.close(); }
}

async function setup(request: Request) {
  if (request.config.vaults.length !== 1 || !request.config.obsidianPolicy || request.config.cacheDirectory ||
    !isAbsolute(request.config.vaults[0].path)) throw new Error("Open a single local Obsidian vault.");
  const home = await realpath(homedir());
  const root = await realpath(request.config.vaults[0].path);
  const policy = request.config.obsidianPolicy;
  await assertObsidianPolicy(root, policy);
  const key = "token-saver-" + hash(process.platform === "win32" ? root.toLowerCase() : root).slice(0, 12);
  const state = join(home, ".contextforge", "mcp-connections");
  const launcher = join(home, ".contextforge", "mcp-companion", "launch.mjs");
  const available = await targets(home, root);
  function paths(id: ClientId) {
    const name = key + "-" + id;
    const managed = join(state, name + ".json");
    const desired = Buffer.from(JSON.stringify({ ...request.config, cacheDirectory: join(state, "cache", name),
      vaults: [{ ...request.config.vaults[0], path: root }] }, null, 2) + "\n");
    return { managed, desired, entry: { command: process.execPath, args: [launcher, "server", "--config", managed] } };
  }
  if (request.action === "status") {
    return { desktopDetection: true, clients: await Promise.all(available.map(async (target) => {
      try {
        const { entry, managed, desired } = paths(target.id);
        const current = await examine(target, home, key, entry, managed, desired);
        return { id: target.id, status: current.status, legacy: "legacy" in current && current.legacy };
      } catch {
        return { id: target.id, status: "blocked", legacy: false };
      }
    })) };
  }
  const target = available.find(({ id }) => id === request.client);
  if (!target) throw new Error("Choose a supported AI client.");
  const { entry, managed, desired } = paths(target.id);
  const current = await examine(target, home, key, entry, managed, desired);
  if ("message" in current) throw new Error(current.message);
  if (current.status === "external") throw new Error("This registration was edited outside Token Saver. Review it in the AI client before trying again.");
  if (request.action === "test") {
    if (current.status !== "connected") throw new Error("Connect or repair this vault before testing.");
    await testConnection(entry, home);
    return { message: "Token Saver started and responded to the MCP handshake. Restart the client if the server is not listed there yet." };
  }
  const operation = request.operation;
  if (!operation || operation === "disconnect" && !current.owned && !current.settings ||
    operation === "connect" && current.status !== "ready") {
    throw new Error("Refresh the connection status and choose the available action.");
  }
  const remove = operation === "disconnect";
  const changeClient = remove ? current.owned : !current.exact;
  const approval = hash(JSON.stringify([target.id, target.file, target.binary, target.script, operation, entry, fingerprint(current.before),
    fingerprint(current.settings), current.existing, hash(desired)]));
  if (request.action === "preview") {
    const method = target.id === "codex" || target.id === "claude-code" ? "using its official MCP command" : "using its JSON settings";
    return { preview: {
      approval, name: clientNames[target.id], operation, vault: root, key, managed,
      file: target.file, changeClient, method, legacy: current.legacy, entry,
      mode: request.config.vaults[0].mode, rules: request.config.vaults[0].projectRules,
      folders: request.config.vaults[0].excludeFolders, files: request.config.vaults[0].excludeFiles,
    } };
  }
  if (approval !== request.approval) throw new Error("Settings changed since the preview. Review the changes again.");
  await privateDirectory(state);
  const lockPath = join(state, hash(target.file) + ".lock");
  const lock = await open(lockPath, "wx", 0o600).catch(() => {
    throw new Error("Another Token Saver setup is in progress. If setup was interrupted, close Obsidian and remove the stale lock " + lockPath + ".");
  });
  let backup: string | undefined;
  try {
    if (!sameSnapshot(current.before, await snapshot(target.file)) || !sameSnapshot(current.settings, await snapshot(managed))) {
      throw new Error("Settings changed after approval. Review the changes again.");
    }
    await assertObsidianPolicy(root, policy);
    if (current.before || current.settings) {
      backup = join(state, "backups", new Date().toISOString().replaceAll(":", "-") + "-" + randomUUID());
      await privateDirectory(backup);
      if (current.before) await writeFile(join(backup, "client-config.bak"), current.before.bytes, { flag: "wx", mode: 0o600 });
      if (current.settings) await writeFile(join(backup, "vault-config.bak"), current.settings.bytes, { flag: "wx", mode: 0o600 });
    }
    if (changeClient) {
      if (target.id === "codex" || target.id === "claude-code") {
        if (!sameSnapshot(current.before, await snapshot(target.file))) throw new Error("The client settings changed. Review them again.");
        if (!remove && current.owned && target.id === "claude-code") await changeRegistration(target, home, key, undefined);
        await changeRegistration(target, home, key, remove ? undefined : entry);
      } else {
        const { data, servers } = jsonConfig(current.before);
        if (remove) delete servers[key];
        else servers[key] = entry;
        await replaceFile(target.file, Buffer.from(JSON.stringify({ ...data, mcpServers: servers }, null, 2) + "\n"), current.before);
      }
      const after = await serverEntries(target, home, await snapshot(target.file));
      if (remove ? Object.hasOwn(after, key) : !matches(after[key], entry)) {
        throw new Error("The client did not report the expected registration.");
      }
    }
    if (!remove && !current.settings?.bytes.equals(desired)) {
      await assertObsidianPolicy(root, policy);
      await replaceFile(managed, desired, current.settings);
    }
    if (remove && current.settings) {
      if (!sameSnapshot(current.settings, await snapshot(managed))) throw new Error("The vault settings changed. Review them again.");
      await rm(managed);
    }
    return { message: remove ? "Disconnected. Restart the client to unload the server." :
      "Connected. Restart the client, then approve Token Saver there if prompted.", backup };
  } catch (error) {
    const message = error instanceof Error ? error.message : "The connection could not be updated.";
    throw new Error(backup ? message + " Backup: " + backup : message);
  } finally {
    await lock.close();
    await rm(lockPath, { force: true });
  }
}

async function main() {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > 8 * 1024 * 1024) throw new Error("The vault settings are too large.");
    chunks.push(chunk);
  }
  const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const parsed = requestSchema.safeParse(value);
  if (!parsed.success) throw new Error("The setup request is invalid. Check the vault’s MCP settings.");
  return setup(parsed.data);
}

void main().then((result) => {
  process.stdout.write(JSON.stringify(result));
}, (error: unknown) => {
  process.stdout.write(JSON.stringify({ error: error instanceof SyntaxError ? "A settings file contains invalid JSON." :
    error instanceof Error ? error.message : "Setup failed. Check local disk access." }));
});

import { createHash } from "node:crypto";
import { join } from "node:path";
import { ServiceError } from "./config.js";
import type { Configuration } from "./config.js";
import { inspectPath, snapshot } from "./setup-files.js";

export async function assertObsidianPolicy(root: string, policy: NonNullable<Configuration["obsidianPolicy"]>) {
  try {
    const directory = join(root, policy.configDir);
    if (await inspectPath(directory, true)) {
      const settings = await snapshot(join(directory, "plugins", "contextforge", "data.json"));
      const digest = settings && createHash("sha256").update(settings.bytes).digest("hex");
      if (digest === policy.digest) return;
    }
  } catch { /* Treat unavailable and redirected settings as a change. */ }
  throw new ServiceError("obsidian_settings_changed", "Vault settings changed. Open Token Saver → MCP Connections and choose Repair, then restart the client.");
}

import workerSource from "contextforge:worker";
import type { Command, CommandMap, Response } from "./protocol.js";
import type { Settings } from "./settings.js";
import { storageRoot } from "./storage.js";

export class WorkerClient {
  private readonly worker: Worker;
  private readonly url: string;
  private readonly pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  private sequence = 0;
  alive = true;

  constructor(vaultRoot: string, configDir: string) {
    // The worker is bundled with the plugin. Desktop Chromium workers have Node integration.
    this.url = URL.createObjectURL(new Blob([
      "(function(module, exports, require) {\n", workerSource, "\n})({exports:{}}, {}, require);",
    ], { type: "text/javascript" }));
    try { this.worker = new Worker(this.url); }
    catch (error) { URL.revokeObjectURL(this.url); throw error; }
    this.worker.addEventListener("message", ({ data: reply }: MessageEvent<Response>) => {
      const job = this.pending.get(reply.id);
      if (!job) return;
      this.pending.delete(reply.id);
      if ("error" in reply) job.reject(new Error(reply.error));
      else job.resolve(reply.result);
    });
    this.worker.addEventListener("error", () => {
      this.fail("The ContextForge worker stopped. Try again or check the desktop app version.");
    });
    try { this.worker.postMessage({ vaultRoot, configDir, storageRoot }); }
    catch (error) { this.close(); throw error; }
  }

  request<K extends Command>(command: K, settings: Settings, payload: CommandMap[K]["payload"]): Promise<CommandMap[K]["result"]> {
    if (!this.alive) return Promise.reject(new Error("ContextForge is closed."));
    return new Promise((resolve, reject) => {
      const id = ++this.sequence;
      this.pending.set(id, { resolve: (value) => resolve(value as CommandMap[K]["result"]), reject });
      try { this.worker.postMessage({ id, command, settings, payload }); }
      catch (error) {
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error("Could not send request to ContextForge."));
      }
    });
  }

  close() {
    this.fail("ContextForge is closed.");
  }

  private fail(message: string) {
    this.alive = false;
    this.worker.terminate();
    URL.revokeObjectURL(this.url);
    for (const job of this.pending.values()) job.reject(new Error(message));
    this.pending.clear();
  }
}

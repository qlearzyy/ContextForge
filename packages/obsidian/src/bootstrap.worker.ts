/// <reference lib="webworker" />

import { startWorker } from "./worker.js";
import type { WorkerOptions } from "./worker.js";
import type { Request, Response } from "./protocol.js";

declare const self: DedicatedWorkerGlobalScope;

if (typeof self !== "undefined") {
  const channel = self;
  channel.addEventListener("message", (event: MessageEvent<WorkerOptions>) => {
    startWorker(event.data, {
      subscribe: (listener) =>
        channel.addEventListener("message", (incoming: MessageEvent<Request>) => listener(incoming.data)),
      send: (reply) => channel.postMessage(reply),
    });
  }, { once: true });
} else {
  // The Node adapter exercises the same bundle in the headless regression suite.
  void import("node:worker_threads").then(({ parentPort, workerData }) => {
    const options: unknown = workerData;
    if (!parentPort || !options || typeof options !== "object" ||
      !("vaultRoot" in options) || typeof options.vaultRoot !== "string" ||
      !("configDir" in options) || typeof options.configDir !== "string" ||
      !("storageRoot" in options) || typeof options.storageRoot !== "string") {
      throw new Error("Missing ContextForge worker configuration.");
    }
    startWorker({ vaultRoot: options.vaultRoot, configDir: options.configDir, storageRoot: options.storageRoot }, {
      subscribe: (listener) => parentPort.on("message", listener),
      send: (reply: Response) => parentPort.postMessage(reply),
    });
  });
}

import type { Request, Response } from "./protocol.js";
import type { WorkerOptions } from "./worker.js";

type DesktopWorker = {
  postMessage(reply: Response): void;
  addEventListener(type: "message", listener: (event: MessageEvent) => void, options?: { once: boolean }): void;
};
const desktopWorker = (globalThis as typeof globalThis & { __contextforgeDesktopWorker?: DesktopWorker }).__contextforgeDesktopWorker;
if (desktopWorker) {
  desktopWorker.addEventListener("message", (event: MessageEvent<WorkerOptions>) => {
    require("./worker.js").startWorker(event.data, {
      subscribe: (listener: (request: Request) => void) =>
        desktopWorker.addEventListener("message", (incoming: MessageEvent<Request>) => listener(incoming.data)),
      send: (reply: Response) => desktopWorker.postMessage(reply),
    });
  }, { once: true });
} else if (typeof document !== "undefined") {
  module.exports = require("./plugin.js").default;
} else {
  const { parentPort, workerData } = require("node:worker_threads") as typeof import("node:worker_threads");
  if (parentPort && workerData?.kind === "contextforge-obsidian") {
    require("./worker.js").startWorker(workerData, {
      subscribe: (listener: (request: Request) => void) => parentPort.on("message", listener),
      send: (reply: Response) => parentPort.postMessage(reply),
    });
  }
}

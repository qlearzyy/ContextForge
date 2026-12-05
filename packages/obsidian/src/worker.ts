import { createHash } from "node:crypto";
import { lstat, realpath, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  buildSemanticIndex, countContextTokens, createRetrievalIndex, hasVerifiedBgeModel,
  indexMarkdown, readSourceNote,
} from "@contextforge/engine";
import type { IndexResult, SemanticRanking } from "@contextforge/engine";
import type { Request, Response, SearchResult, WorkspaceStatus } from "./protocol.js";
import { exclusions, loadSettings } from "./settings.js";
import type { Settings } from "./settings.js";
import { createWasmEncoder } from "./wasm-encoder.js";
import { cacheFiles, checkedModelDirectory, checkStorage } from "./storage.js";

export interface WorkerOptions {
  vaultRoot: string;
  configDir: string;
  storageRoot: string;
}

interface Channel {
  subscribe(listener: (request: Request) => void): void;
  send(reply: Response): void;
}

export function startWorker({ vaultRoot, configDir, storageRoot: base }: WorkerOptions, channel: Channel) {
  const rootReady = realpath(vaultRoot).then(async (root) => {
    const info = await lstat(root, { bigint: true });
    if (!info.isDirectory()) throw new Error("Vault must be a local directory.");
    const key = createHash("sha256").update(root).digest("hex");
    return { root, dev: info.dev, ino: info.ino, cache: join(base, "indexes", key) };
  });
  void rootReady.catch(() => undefined);

  let cached: {
    snapshot: IndexResult;
    ranker: ReturnType<typeof createRetrievalIndex>;
    semantic?: Awaited<ReturnType<typeof buildSemanticIndex>>;
    baseline?: number;
  } | undefined;
  let encoder: ReturnType<typeof createWasmEncoder> | undefined;
  let policy = "";

  async function checkRoot() {
    const known = await rootReady;
    const [canonical, info] = await Promise.all([realpath(known.root), lstat(known.root, { bigint: true })]);
    if (canonical !== known.root || !info.isDirectory() || known.dev !== info.dev || known.ino !== info.ino) {
      throw new Error("Vault location changed. Reopen the vault before indexing.");
    }
    return known;
  }

  async function current(settings: Settings) {
    const { root, cache } = await checkRoot();
    const filters = exclusions(settings, configDir);
    const nextPolicy = JSON.stringify(filters);
    try {
      await checkStorage(base, cache, cacheFiles);
      const snapshot = await indexMarkdown(root, { ...filters, cacheDirectory: cache, expectedSourceRoot: root });
      await checkRoot();
      const previous = cached;
      if (previous && policy === nextPolicy && previous.snapshot.files.length === snapshot.files.length &&
        snapshot.files.every((file, i) => file.sourcePath === previous.snapshot.files[i].sourcePath &&
          file.hash === previous.snapshot.files[i].hash)) {
        cached = { ...previous, snapshot: { ...snapshot, files: previous.snapshot.files } };
      } else {
        cached = { snapshot, ranker: createRetrievalIndex(snapshot.files) };
      }
      policy = nextPolicy;
      return cached;
    } catch {
      cached = undefined;
      throw new Error("Index refresh failed. Check vault access and make sure Markdown files use UTF-8.");
    }
  }

  async function status(snapshot: IndexResult): Promise<WorkspaceStatus> {
    const { cache } = await rootReady;
    await checkStorage(base, cache, cacheFiles);
    const sizes = await Promise.all(cacheFiles.map(async (name) => {
      try { return (await stat(join(cache, name))).size; } catch { return 0; }
    }));
    return {
      notes: snapshot.files.length, chunks: snapshot.files.reduce((sum, file) => sum + file.sections.length, 0),
      parsed: snapshot.stats.parsed, reused: snapshot.stats.reused, cacheBytes: sizes[0] + sizes[1],
    };
  }

  async function verify(snapshot: IndexResult, paths: Iterable<string>, settings: Settings): Promise<boolean> {
    const { root } = await checkRoot();
    const byPath = new Map(snapshot.files.map((file) => [file.sourcePath, file.hash]));
    const filters = exclusions(settings, configDir);
    for (const path of new Set(paths)) {
      const expected = byPath.get(path);
      if (!expected) return false;
      try {
        const current = await readSourceNote(root, path, filters, root);
        if (createHash("sha256").update(current).digest("hex") !== expected) return false;
      } catch { return false; }
    }
    return true;
  }

  async function search(plan: Extract<Request, { command: "search" }>["payload"], settings: Settings): Promise<SearchResult> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const state = await current(settings);
      let ranking: SemanticRanking | undefined;
      if (plan.mode !== "keyword") {
        const { cache } = await rootReady;
        try {
          const modelDir = await checkedModelDirectory(base);
          await checkStorage(base, cache, cacheFiles);
          encoder ??= createWasmEncoder(modelDir);
          state.semantic ??= await buildSemanticIndex(state.snapshot, encoder, { cacheDirectory: cache, batchSize: 4 });
          ranking = { mode: plan.mode, similarities: await state.semantic.similarities(plan.query) };
        } catch {
          await encoder?.dispose();
          encoder = undefined;
          state.semantic = undefined;
          throw new Error("Semantic search is unavailable. Verify or install the model in ContextForge settings, or use Keyword.");
        }
      }
      const result = state.ranker.search(plan.query, {
        contextMode: plan.preset, tokenBudget: plan.budget, mandatoryNotes: settings.mandatoryNotes, projectRules: settings.projectRules,
      }, ranking);
      if (!await verify(state.snapshot, [
        ...result.selected.map(({ section }) => section.sourcePath),
        ...result.warnings.flatMap(({ sources }) => sources.map(({ sourcePath }) => sourcePath)),
      ], settings)) continue;
      state.baseline ??= state.snapshot.files.reduce((sum, file) =>
        sum + countContextTokens(file.sections.map(({ text }) => text).join("")), 0);
      return {
        status: await status(state.snapshot), selected: result.selected, warnings: result.warnings, budget: result.budget,
        context: result.context, originalTokens: state.baseline, missingRequired: result.missingMandatoryNotes.length,
        signals: result.expansion.signals, omitted: result.excluded.filter(({ reason }) => reason !== "no-match").length,
        warningLimitReached: result.expansion.warningLimitReached,
      };
    }
    cached = undefined;
    throw new Error("Notes changed during retrieval. Run the search again.");
  }

  async function handle(request: Request) {
    const settings = loadSettings(request.settings);
    switch (request.command) {
      case "refresh": return status((await current(settings)).snapshot);
      case "search": return search(request.payload, settings);
      case "citation": {
        const state = await current(settings);
        return verify(state.snapshot, [request.payload.sourcePath], settings);
      }
      case "modelStatus": return hasVerifiedBgeModel(await checkedModelDirectory(base));
      case "clearCache": {
        const { cache } = await checkRoot();
        await checkStorage(base, cache, cacheFiles);
        await rm(join(cache, "contextforge-embeddings.bin"), { force: true });
        if (request.payload === "all") {
          await rm(join(cache, "contextforge-index.json"), { force: true });
          cached = undefined;
          return null;
        }
        if (!cached) return null;
        cached.semantic = undefined;
        return status(cached.snapshot);
      }
      case "mcpConfig": {
        const { root } = await checkRoot();
        const filters = exclusions(settings, configDir);
        const lists = [filters.excludeFiles, filters.excludeFolders, settings.projectRules, settings.mandatoryNotes];
        if (lists.some((paths) => paths.length > 256 || paths.some((path) => path.length > 4096))) {
          throw new Error("MCP configuration exceeds the server's path-list limits. Review the settings before connecting.");
        }
        const modelDir = await checkedModelDirectory(base);
        const embeddings = await hasVerifiedBgeModel(modelDir) ? { modelDirectory: modelDir } : undefined;
          return JSON.stringify({ toolProfile: "task", vaults: [{
          id: "project", path: root, ...filters, projectRules: settings.projectRules,
          mandatoryNotes: settings.mandatoryNotes, mode: embeddings ? settings.mode : "keyword",
          context: settings.context, tokenBudget: settings.tokenBudget,
          maxTokenBudget: Math.max(8192, settings.tokenBudget), ...(embeddings ? { embeddings } : {}),
        }] }, null, 2);
      }
    }
  }

  let queue = Promise.resolve();
  channel.subscribe((request) => {
    queue = queue.then(async () => {
      let reply: Response;
      try { reply = { id: request.id, result: await handle(request) }; }
      catch (error) {
        // Only fixed, operator-facing errors cross the boundary.
        const message = error instanceof Error ? error.message : "";
        const safe = /^(?:Vault (?:must|location)|Index refresh|Semantic search|Model verification|Notes changed|MCP configuration|ContextForge storage)/.test(message);
        reply = { id: request.id, error: safe ? message : "ContextForge could not finish this action. Check local disk access and try again." };
      }
      channel.send(reply);
    });
  });
}

import { createHash } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import { join } from "node:path";
import {
  buildSemanticIndex, createBgeEncoder, createRetrievalIndex, discoverMarkdown, indexMarkdown, readSourceNote,
} from "@contextforge/engine";
import type { IndexedFile, IndexResult, SemanticRanking } from "@contextforge/engine";
import { identity, ServiceError } from "./config.js";
import type { RetrievalMode, VaultConfig } from "./config.js";

type State = {
  stamp: string;
  index: IndexResult;
  files: ReadonlyMap<string, IndexedFile>;
  ranker: ReturnType<typeof createRetrievalIndex>;
  semantic?: Awaited<ReturnType<typeof buildSemanticIndex>>;
};

export class Vault {
  private state?: State;
  private encoder?: ReturnType<typeof createBgeEncoder>;
  private generation = 0;
  private refreshes = 0;

  constructor(readonly config: VaultConfig) {}

  private async stamp(signal: AbortSignal): Promise<string> {
    signal.throwIfAborted();
    const root = this.config.sourceRoot;
    const canonical = await realpath(root);
    const rootStats = await lstat(root, { bigint: true });
    if (canonical !== root || !rootStats.isDirectory() || identity(rootStats) !== this.config.rootIdentity) {
      throw new ServiceError("vault_unavailable", "Configured vault identity changed. Restart after verifying the vault.");
    }
    const paths = await discoverMarkdown(root, this.config, signal);
    const hash = createHash("sha256");
    for (let i = 0; i < paths.length; i += 32) {
      signal.throwIfAborted();
      const chunk = paths.slice(i, i + 32);
      const stats = await Promise.all(chunk.map((path) => lstat(join(root, path), { bigint: true })));
      for (const [j, s] of stats.entries()) {
        hash.update(chunk[j] + "\0" + [s.dev, s.ino, s.mode, s.size, s.nlink, s.mtimeNs, s.ctimeNs].join(":") + "\n");
      }
    }
    return hash.digest("hex");
  }

  async current(signal: AbortSignal, force = false): Promise<State> {
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const before = await this.stamp(signal);
        if (!force && this.state?.stamp === before) return this.state;
        const index = await indexMarkdown(this.config.sourceRoot, {
          ...this.config, expectedSourceRoot: this.config.sourceRoot, signal,
        });
        if (before !== await this.stamp(signal)) continue;
        signal.throwIfAborted();
        this.refreshes++;
        const old = this.state;
        const unchanged = old && old.index.files.length === index.files.length &&
          index.files.every((file, i) => file.sourcePath === old.index.files[i].sourcePath && file.hash === old.index.files[i].hash);
        if (unchanged) {
          this.state = { ...old, stamp: before, index: { ...index, files: old.index.files } };
        } else {
          this.state = {
            stamp: before, index, files: new Map(index.files.map((file) => [file.sourcePath, file])),
            ranker: createRetrievalIndex(index.files),
          };
          this.generation++;
        }
        return this.state;
      }
    } catch (error) {
      this.state = undefined;
      signal.throwIfAborted();
      if (error instanceof ServiceError) throw error;
      throw new ServiceError("index_unavailable", "Vault refresh failed. Check source encoding and vault access, then retry.");
    }
    this.state = undefined;
    throw new ServiceError("vault_busy", "Vault changed during refresh. Retry.");
  }

  async semantic(state: State, mode: RetrievalMode, query: string, signal: AbortSignal): Promise<SemanticRanking | undefined> {
    if (mode === "keyword" || !query) return undefined;
    return { mode, similarities: await (await this.prepareSemantic(state, signal)).similarities(query, signal) };
  }

  async prepareSemantic(state: State, signal: AbortSignal) {
    const settings = this.config.embeddings;
    if (!settings) throw new ServiceError("mode_unavailable", "Semantic mode requires a configured local model.");
    try {
      this.encoder ??= createBgeEncoder(settings.modelDirectory, settings.threads);
      state.semantic ??= await buildSemanticIndex(state.index, this.encoder, {
        ...settings, cacheDirectory: this.config.cacheDirectory, signal,
      });
      return state.semantic;
    } catch {
      await this.encoder?.dispose();
      this.encoder = undefined;
      signal.throwIfAborted();
      throw new ServiceError("model_unavailable", "Local model unavailable. Verify model files or select keyword mode.");
    }
  }

  async read(state: State, path: string, signal: AbortSignal): Promise<string | undefined> {
    const entry = state.files.get(path);
    if (!entry) return undefined;
    signal.throwIfAborted();
    let text: string;
    try {
      text = await readSourceNote(this.config.sourceRoot, path, this.config, this.config.sourceRoot);
    } catch {
      throw new ServiceError("snapshot_changed", "Source changed while serving the request.");
    }
    signal.throwIfAborted();
    if (createHash("sha256").update(text).digest("hex") !== entry.hash) {
      throw new ServiceError("snapshot_changed", "Source changed while serving the request.");
    }
    return text;
  }

  // Recheck every cited file using the protected source reader before sending content.
  async verify(state: State, paths: Iterable<string>, signal: AbortSignal) {
    const unique = [...new Set(paths)];
    for (let i = 0; i < unique.length; i += 16) {
      await Promise.all(unique.slice(i, i + 16).map((path) => this.read(state, path, signal)));
    }
  }

  stats(state: State) {
    return {
      vault: this.config.id, mode: this.config.mode, context: this.config.context, tokenBudget: this.config.tokenBudget,
      maxTokenBudget: this.config.maxTokenBudget, semanticAvailable: !!this.config.embeddings,
      files: state.files.size, sections: state.index.files.reduce((sum, file) => sum + file.sections.length, 0),
      generation: this.generation, refreshes: this.refreshes, ...state.index.stats,
      ...(state.semantic ? { embeddings: state.semantic.stats } : {}),
    };
  }

  async close() { await this.encoder?.dispose(); }
}

import { createHmac, randomBytes } from "node:crypto";
import { contextModes, countContextTokens, lexicalTerms } from "@contextforge/engine";
import type { ContextMode, RankedSection, SectionLocation } from "@contextforge/engine";
import { ServiceError } from "./config.js";
import type { Configuration, RetrievalMode } from "./config.js";
import { Vault } from "./vault.js";

type State = Awaited<ReturnType<Vault["current"]>>;
export type Selection = { vault?: string; query?: string; tokenBudget?: number; context?: ContextMode;
  mode?: RetrievalMode; includeWeak?: boolean };
type Plan = Required<Omit<Selection, "vault">>;
type Receipt = { vault: Vault; plan: Plan; ids: string[]; expanded: boolean; expires: number };
type TaskSelection = Selection & { contextId?: string; retained?: string[] };

const filler = new Set("a am an are as at be been by can could did do does for from had has have how i in into is it me of on or our please should that the their there these this to us was we were what when where which who why will with would you your".split(" "));

export function meaningfulTerms(query: string): string {
  const tokens = lexicalTerms(query);
  return tokens.filter((term) => !filler.has(term)).join(" ") || tokens.join(" ");
}

function cite(section: SectionLocation) {
  const { sourcePath: path, startLine, endLine, startColumn, endColumn } = section;
  return { path, lines: [startLine, endLine], ...(startColumn === undefined ? {} : { columns: [startColumn, endColumn] }) };
}

function excerpt(entry: RankedSection, secret: Buffer, vault: string, task: boolean) {
  const citation = cite(entry.section);
  const data = {
    ...citation, trust: entry.trust === "authorized-project-rule" ? "project_rule" : "untrusted",
    text: entry.section.text, ...(entry.status ? { status: entry.status } : {}),
  };
  const required = entry.reason === "mandatory" || entry.reason === "conflict" ? { required: entry.reason } : {};
  const id = createHmac("sha256", secret).update(vault + "\0").update(JSON.stringify(task ? { ...data, ...required } : data))
    .digest().subarray(0, 8).toString("base64url");
  return { id, ...data, ...required };
}

function coverage(state: State, excerpts: ReadonlyArray<{ id: string; path: string }>) {
  const byPath = new Map<string, Set<string>>();
  for (const { id, path } of excerpts) {
    let seen = byPath.get(path);
    if (!seen) byPath.set(path, seen = new Set());
    seen.add(id);
  }
  // The engine indexes contiguous, lossless chunks. All unique chunks must be present.
  return Object.fromEntries([...byPath].map(([path, seen]) =>
    [path, seen.size === state.files.get(path)?.sections.length ? "complete" : "partial"]));
}

export class ContextService {
  private readonly blockKey = randomBytes(32);
  private readonly vaults: Map<string, Vault>;
  private readonly receipts = new Map<string, Receipt>();
  private queue = Promise.resolve();
  private pending = 0;

  constructor(private readonly config: Configuration) {
    this.vaults = new Map(config.vaults.map((settings) => [settings.id, new Vault(settings)]));
  }

  enqueue<T>(signal: AbortSignal, task: () => Promise<T>): Promise<T> {
    signal.throwIfAborted();
    if (this.pending >= 32) throw new ServiceError("busy", "Too many pending calls. Retry.");
    this.pending++;
    const next = this.queue.then(() => {
      signal.throwIfAborted();
      return task();
    }).finally(() => { this.pending--; });
    this.queue = next.then(() => undefined, () => undefined);
    return next;
  }

  private lookup(id?: string): Vault {
    if (id === undefined && this.vaults.size === 1) return this.vaults.values().next().value!;
    const vault = id === undefined ? undefined : this.vaults.get(id);
    if (!vault) throw new ServiceError("unknown_vault", "Choose a configured vault ID: " + [...this.vaults.keys()].join(", "));
    return vault;
  }

  private plan(vault: Vault, input: Selection, previous?: Plan): Plan {
    const { config } = vault;
    const context = input.context ?? previous?.context ?? config.context;
    const mode = input.mode ?? previous?.mode ?? config.mode;
    if (mode !== "keyword" && !config.embeddings) {
      throw new ServiceError("mode_unavailable", "Semantic mode requires a configured local model.");
    }
    const tokenBudget = input.tokenBudget ?? previous?.tokenBudget ??
      (input.context ? Math.min(contextModes[context].budget, config.maxTokenBudget) : config.tokenBudget);
    if (tokenBudget > config.maxTokenBudget) {
      throw new ServiceError("budget_exceeded", "Requested token budget exceeds the vault configuration.");
    }
    return { query: input.query?.trim() ?? previous?.query ?? "", tokenBudget, mode, context,
      includeWeak: input.includeWeak ?? previous?.includeWeak ?? false };
  }

  private receipt(id: string | undefined, vault?: string): Receipt | undefined {
    if (!id) return undefined;
    const previous = this.receipts.get(id);
    if (!previous || previous.expires <= Date.now()) {
      this.receipts.delete(id);
      return undefined;
    }
    if (vault !== undefined && vault !== previous.vault.config.id) {
      throw new ServiceError("context_expired", "Context ID is unavailable for this vault. Start a new search.");
    }
    return previous;
  }

  private remember(vault: Vault, plan: Plan, ids: string[], expanded: boolean) {
    if (this.receipts.size >= 64) this.receipts.delete(this.receipts.keys().next().value!);
    const id = randomBytes(12).toString("base64url");
    this.receipts.set(id, { vault, plan, ids, expanded, expires: Date.now() + 30 * 60_000 });
    return id;
  }

  private async withCurrent<T>(vault: Vault, signal: AbortSignal, run: (state: State) => Promise<T>): Promise<T> {
    for (let i = 0; i < 2; i++) {
      const current = await vault.current(signal, i > 0);
      try {
        const response = await run(current);
        signal.throwIfAborted();
        return response;
      } catch (error) {
        signal.throwIfAborted();
        if (!(error instanceof ServiceError) || error.code !== "snapshot_changed") throw error;
      }
    }
    throw new ServiceError("vault_busy", "Vault changed while preparing context. Retry.");
  }

  private async select(vault: Vault, state: State, plan: Plan, signal: AbortSignal,
    options: { expanded?: boolean; seen?: ReadonlySet<string>; rulesOnly?: boolean } = {}) {
    const { config } = vault;
    const meaningful = meaningfulTerms(plan.query);
    const noEvidence = !meaningful || (plan.mode === "keyword" && !plan.includeWeak && !state.ranker.hasKeywordEvidence(meaningful));
    const query = noEvidence ? "" : plan.query;
    const ranking = await vault.semantic(state, plan.mode, query, signal);
    const result = state.ranker.search(query, {
      contextMode: plan.context, sourcePriorities: config.sourcePriorities,
      projectRules: config.projectRules,
      mandatoryNotes: options.rulesOnly ? [] : config.mandatoryNotes,
      maxSections: options.expanded ? 96 : undefined,
    }, ranking);
    const pool = result.selected.map((entry) => excerpt(entry, this.blockKey, config.id, this.config.toolProfile === "task"));
    const shown = pool.filter((entry) => entry.required);
    const warnings = result.warnings.map(({ kind, sources, included }) =>
      ({ kind, sources: sources.map(cite), ...(included ? {} : { deferred: true }) }));
    const missingRequired = result.missingMandatoryNotes.length;
    const evidence = {
      excerpts: shown,
      ...(warnings.length ? { warnings } : {}),
      ...(missingRequired ? { missingRequired } : {}),
    };
    const tokens = () => shown.length || warnings.length || missingRequired
      ? countContextTokens(JSON.stringify(evidence)) : 0;
    let used = tokens();
    let trimmed = false;
    for (const item of pool) {
      if (item.required || options.seen?.has(item.id)) continue;
      if (used > plan.tokenBudget) {
        trimmed = true;
        continue;
      }
      shown.push(item);
      const proposed = tokens();
      if (proposed > plan.tokenBudget) {
        shown.pop();
        trimmed = true;
      } else {
        used = proposed;
      }
    }
    await vault.verify(state, [...shown.map(({ path }) => path), ...warnings.flatMap(({ sources }) => sources.map(({ path }) => path))], signal);
    const optionalEvidence = pool.some((entry) => entry.required !== "mandatory") ||
      result.selected.some(({ explanation }) => explanation.keywordScore > 0 || explanation.semanticScore !== undefined) ||
      result.excluded.some((entry) => entry.score > 0);
    const status = options.rulesOnly ? "ok" : noEvidence || !optionalEvidence ? "no_relevant_context"
      : trimmed && !shown.some(({ required }) => required !== "mandatory") ? "insufficient_budget" : "ok";
    return {
      packet: { status, ...evidence, budget: { limit: plan.tokenBudget, used, overflow: Math.max(0, used - plan.tokenBudget) },
        ...(trimmed || result.excluded.some(({ reason }) => reason === "limit") ? { more: true } : {}),
        ...(result.expansion.signals.length ? { signals: result.expansion.signals } : {}),
        ...(result.expansion.warningLimitReached ? { warningsTruncated: true } : {}),
      },
      pool,
    };
  }

  async search(input: Selection, signal: AbortSignal) {
    const vault = this.lookup(input.vault);
    const plan = this.plan(vault, input);
    return this.withCurrent(vault, signal, async (state) => {
      const { packet } = await this.select(vault, state, plan, signal);
      const contextId = this.remember(vault, plan, packet.excerpts.map(({ id }) => id), false);
      return { contextId, ...packet };
    });
  }

  async taskContext(input: TaskSelection, signal: AbortSignal, expand = false) {
    const previous = this.receipt(input.contextId, input.vault);
    if (!previous && !input.query) {
      return { status: "context_expired", recovery: "Search again with the original query." };
    }
    const vault = previous?.vault ?? this.lookup(input.vault);
    const plan = this.plan(vault, input, previous?.plan);
    const expanded = expand || !!previous?.expanded;
    const claimed = new Set(input.retained);
    const retained = new Set(previous?.ids.filter((id) => claimed.has(id)));
    const append = expand && retained.size > 0;
    return this.withCurrent(vault, signal, async (state) => {
      const { packet, pool } = await this.select(vault, state, plan, signal, {
        expanded, ...(append ? { seen: retained } : {}),
      });
      const { excerpts, ...metadata } = packet;
      const additions = excerpts.filter(({ id }) => !retained.has(id));
      const shown = new Set(excerpts.map(({ id }) => id));
      const working = append ? pool.filter(({ id }) => retained.has(id) || shown.has(id)) : excerpts;
      if (append) {
        await vault.verify(state, working.filter(({ id }) => !shown.has(id)).map(({ path }) => path), signal);
      }
      const order = working.map(({ id }) => id);
      const notes = coverage(state, working);
      const recoveryPlan = previous && append ? { ...plan, tokenBudget: Math.min(vault.config.maxTokenBudget,
        previous.plan.tokenBudget + plan.tokenBudget) } : plan;
      const contextId = this.remember(vault, recoveryPlan, order, expanded);
      if (!input.retained?.length || !previous) {
        return { contextId, ...packet, notes, ...(input.contextId && !previous ? { reset: true } : {}) };
      }
      const current = new Set(order);
      const removed = previous.ids.filter((id) => !current.has(id));
      const status = append && packet.status === "ok" && additions.every(({ required }) => !!required)
        ? "no_additional_context" : packet.status;
      return { contextId, ...metadata, status, excerpts: additions, notes,
        ...(additions.length < working.length ? { order } : {}), ...(removed.length ? { removed } : {}) };
    });
  }

  async expand(input: Selection & { contextId: string }, signal: AbortSignal) {
    const old = this.receipt(input.contextId, input.vault);
    if (!old) return { status: "context_expired", recovery: "Call search_context with the original query." };
    const { vault } = old;
    const plan = this.plan(vault, { ...input, context: input.context ?? "thorough" }, old.plan);
    return this.withCurrent(vault, signal, async (state) => {
      const { packet, pool } = await this.select(vault, state, plan, signal, { expanded: true, seen: new Set(old.ids) });
      const poolIds = new Set(pool.map(({ id }) => id));
      const removed = old.ids.filter((id) => !poolIds.has(id));
      const ids = [...new Set([...old.ids.filter((id) => poolIds.has(id)), ...packet.excerpts.map(({ id }) => id)])];
      const coverage = { ...plan, tokenBudget: Math.min(vault.config.maxTokenBudget, old.plan.tokenBudget + plan.tokenBudget) };
      const status = packet.status === "ok" && packet.excerpts.every(({ required }) => !!required)
        ? "no_additional_context" : packet.status;
      return { contextId: this.remember(vault, coverage, ids, true), ...packet, status, ...(removed.length ? { removed } : {}) };
    });
  }

  async changes(input: Selection & { contextId: string }, signal: AbortSignal) {
    const old = this.receipt(input.contextId, input.vault);
    if (!old) {
      if (input.query?.trim()) return { ...await this.search(input, signal), reset: true };
      return { status: "context_expired", recovery: "Supply the original query for a full result." };
    }
    const { vault } = old;
    const plan = this.plan(vault, input, old.plan);
    return this.withCurrent(vault, signal, async (state) => {
      const { packet } = await this.select(vault, state, plan, signal, { expanded: old.expanded });
      const known = new Set(old.ids);
      const order = packet.excerpts.map(({ id }) => id);
      const next = new Set(order);
      const { excerpts, ...metadata } = packet;
      return { contextId: this.remember(vault, plan, order, old.expanded), ...metadata, order,
        added: excerpts.filter(({ id }) => !known.has(id)), removed: old.ids.filter((id) => !next.has(id)) };
    });
  }

  async note(input: { vault?: string; path: string; startLine?: number; endLine?: number; heading?: string }, signal: AbortSignal) {
    const vault = this.lookup(input.vault);
    if ((input.heading !== undefined && (input.startLine !== undefined || input.endLine !== undefined)) ||
      (input.startLine !== undefined && input.endLine !== undefined && input.endLine < input.startLine)) {
      throw new ServiceError("invalid_range", "Use a heading or an increasing line range.");
    }
    return this.withCurrent(vault, signal, async (state) => {
      const text = await vault.read(state, input.path, signal);
      if (text === undefined) return { status: "note_unavailable" };
      const starts = text.length ? [0] : [];
      for (const match of text.matchAll(/\r\n|\r|\n/g)) {
        const next = match.index + match[0].length;
        if (next < text.length) starts.push(next);
      }
      let first = input.startLine ?? (starts.length ? 1 : 0);
      let last = input.endLine ?? starts.length;
      if (input.heading !== undefined) {
        const matches = state.files.get(input.path)!.sections.filter((section) => section.headingPath.at(-1)?.text === input.heading);
        const distinct = new Set(matches.map((section) => section.headingPath.at(-1)!.line));
        if (distinct.size !== 1) return { status: "section_unavailable" };
        first = matches[0].startLine;
        last = matches.at(-1)!.endLine;
      }
      if (first < 0 || last < first || last > starts.length) return { status: "section_unavailable" };
      const selected = text.slice(starts[first - 1] ?? 0, starts[last] ?? text.length);
      if (Buffer.byteLength(selected) > vault.config.maxNoteBytes) {
        return { status: "range_required", lines: starts.length, maxBytes: vault.config.maxNoteBytes };
      }
      return { status: "ok", path: input.path, lines: [first, last],
        trust: vault.config.projectRules.includes(input.path) ? "project_rule" : "untrusted", text: selected,
        ...(this.config.toolProfile === "task" ? { coverage: selected === text ? "complete" : "partial" } : {}) };
    });
  }

  async rules(input: { vault?: string }, signal: AbortSignal) {
    const vault = this.lookup(input.vault);
    return this.withCurrent(vault, signal, async (state) => {
      const { packet } = await this.select(vault, state, this.plan(vault, { mode: "keyword" }), signal, { rulesOnly: true });
      return packet;
    });
  }

  async stats(input: { vault?: string }, signal: AbortSignal, force = false) {
    const vault = this.lookup(input.vault);
    const current = await vault.current(signal, force);
    if (force && vault.config.mode !== "keyword") await vault.prepareSemantic(current, signal);
    return { status: "ok", ...vault.stats(current) };
  }

  async close() {
    await this.queue;
    await Promise.all([...this.vaults.values()].map((vault) => vault.close()));
    this.receipts.clear();
  }
}

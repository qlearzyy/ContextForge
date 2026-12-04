import { buildKeywordRanker, lexicalTerms } from "./bm25.js";
import type { KeywordMatch, ScoreExplanation } from "./bm25.js";
import { countContextTokens, renderSection } from "./context.js";
import type { IndexedFile } from "./index.js";
import { buildLinkResolver } from "./linked-notes.js";
import type { DocumentStatus, MarkdownSection } from "./types.js";
import { hasSensitivityMarker } from "./privacy.js";
import { matchesExclusion } from "./discovery.js";
import { buildConflictDetector, citation, contextModes, effectiveStatus } from "./reliability.js";
import type { ConflictWarning, ContextMode, SourcePriority } from "./reliability.js";

export interface SectionLocation {
  sourcePath: string;
  startLine: number;
  endLine: number;
  startColumn?: number;
  endColumn?: number;
}

export interface RankedSection {
  section: MarkdownSection;
  score: number;
  reason: "mandatory" | "conflict" | "keyword" | "semantic" | "hybrid" | "linked";
  trust: "authorized-project-rule" | "untrusted-source";
  status?: DocumentStatus;
  statusSource?: "frontmatter" | "archive-marker";
  explanation: ScoreExplanation & {
    keywordScore: number;
    linkBoost: number;
    linkedFrom: SectionLocation | null;
    keywordRank?: number;
    semanticRank?: number;
    semanticScore?: number;
    linkDepth?: number;
  };
}

export interface ExcludedSection extends SectionLocation {
  score: number;
  reason: "no-match" | "duplicate" | "overlap" | "budget" | "limit";
  relatedTo?: SectionLocation;
}

export interface RetrievalOptions {
  tokenBudget?: number;
  maxSections?: number;
  mandatoryNotes?: readonly string[];
  projectRules?: readonly string[];
  sourcePriorities?: readonly SourcePriority[];
  contextMode?: ContextMode;
  maxLinkedSections?: number;
  maxLinkDepth?: number;
  includeLinked?: boolean;
  deduplicate?: boolean;
}

export interface SemanticRanking {
  mode: "semantic" | "hybrid";
  similarities: ReadonlyMap<MarkdownSection, number>;
}

export interface RetrievalResult {
  selected: RankedSection[];
  excluded: ExcludedSection[];
  missingMandatoryNotes: string[];
  context: string;
  blocks: string[];
  warnings: ConflictWarning[];
  expansion: { mode: ContextMode; signals: string[]; expanded: boolean; sectionLimit: number; linkDepth: number; linkedSections: number; warningLimitReached: boolean };
  budget: {
    encoding: "o200k_base";
    limit: number | null;
    used: number;
    mandatory: number;
    protected: number;
    overflow: number;
  };
}

function overlaps(left: SectionLocation, right: SectionLocation): boolean {
  const before = (end: SectionLocation, start: SectionLocation) => end.endLine < start.startLine ||
    (end.endLine === start.startLine && (end.endColumn ?? Infinity) < (start.startColumn ?? 1));
  return !before(left, right) && !before(right, left);
}

function validateLimit(value: number | undefined, name: string): void {
  if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) {
    throw new RangeError(name + " must be a nonnegative safe integer");
  }
}

export function createRetrievalIndex(files: readonly IndexedFile[]) {
  const sections: MarkdownSection[] = [];
  const notes = new Map<string, number[]>();
  for (const { sourcePath, sections: fileSections } of files) {
    if (hasSensitivityMarker(fileSections)) continue;
    // An empty note is still addressable and can be marked mandatory.
    const noteSections = fileSections.length > 0 ? fileSections : [{
      sourcePath, text: "", startLine: 0, endLine: 0, headingPath: [], links: [],
    }];
    const ids = notes.get(sourcePath) ?? [];
    for (const section of noteSections) {
      ids.push(sections.length);
      sections.push(section);
    }
    notes.set(sourcePath, ids);
  }
  const rank = buildKeywordRanker(sections);
  const resolveLink = buildLinkResolver(sections, notes);
  const conflictsFor = buildConflictDetector(sections, notes);
  const statuses = sections.map(effectiveStatus);

  function compareLocation(a: number, b: number): number {
    const left = sections[a];
    const right = sections[b];
    if (left.sourcePath !== right.sourcePath) return left.sourcePath < right.sourcePath ? -1 : 1;
    return left.startLine - right.startLine || (left.startColumn ?? 1) - (right.startColumn ?? 1) ||
      left.endLine - right.endLine || a - b;
  }

  return {
    hasKeywordEvidence: (query: string) => rank(query).size > 0,
    search(query: string, {
      tokenBudget, maxSections, mandatoryNotes = [], projectRules = [], sourcePriorities = [],
      contextMode = "balanced", maxLinkedSections, maxLinkDepth, includeLinked = true, deduplicate = true,
    }: RetrievalOptions = {}, semantic?: SemanticRanking): RetrievalResult {
      validateLimit(tokenBudget, "tokenBudget");
      validateLimit(maxSections, "maxSections");
      validateLimit(maxLinkedSections, "maxLinkedSections");
      validateLimit(maxLinkDepth, "maxLinkDepth");
      const preset = contextModes[contextMode];
      if (!preset || !Object.hasOwn(contextModes, contextMode)) throw new RangeError("Unknown context mode");
      if (sourcePriorities.some(({ weight }) => !Number.isFinite(weight) || Math.abs(weight) > 3)) {
        throw new RangeError("Source priority weights must be between -3 and 3");
      }
      if (semantic?.mode === "hybrid" && semantic.similarities.size === 0) semantic = undefined;
      const keywordMatches = semantic?.mode === "semantic" ? new Map<number, KeywordMatch>() : rank(query);
      const directScores = new Map([...keywordMatches].map(([id, match]) => [id, match.score]));
      const semanticScores = new Map<number, number>();
      const keywordRanks = new Map<number, number>();
      const semanticRanks = new Map<number, number>();
      if (semantic) {
        for (const [id, section] of sections.entries()) {
          const cosine = semantic.similarities.get(section);
          if (cosine !== undefined && Number.isFinite(cosine)) semanticScores.set(id, cosine);
        }
        function rankScores(scores: ReadonlyMap<number, number>, ranks: Map<number, number>) {
          [...scores.keys()]
            .sort((a, b) => scores.get(b)! - scores.get(a)! || compareLocation(a, b))
            .forEach((id, i) => ranks.set(id, i + 1));
        }
        rankScores(directScores, keywordRanks);
        rankScores(semanticScores, semanticRanks);
        for (const id of new Set([...directScores.keys(), ...semanticScores.keys()])) {
          const keywordRank = keywordRanks.get(id);
          const semanticRank = semanticRanks.get(id);
          directScores.set(id, semantic.mode === "semantic" ? semanticScores.get(id)! :
            (keywordRank ? 1 / (60 + keywordRank) : 0) + (semanticRank ? 1 / (60 + semanticRank) : 0));
        }
      }

      for (const [id, score] of directScores) {
        const section = sections[id];
        const priority = sourcePriorities.find(({ pattern }) => matchesExclusion(section.sourcePath, [pattern]))?.weight ?? 0;
        const status = statuses[id];
        const lifecycle = status === "active" ? 1.05 : status ? 0.9 : 1;
        directScores.set(id, score + Math.abs(score) * (lifecycle * (1 + priority * 0.15) - 1));
      }
      const scores = new Map(directScores);
      const compareScore = (a: number, b: number) => scores.get(b)! - scores.get(a)! || compareLocation(a, b);
      const initial = [...scores.keys()].sort(compareScore);
      const stop = new Set(["a", "an", "and", "can", "do", "for", "how", "in", "is", "of", "on", "or", "the", "to", "we", "what", "with"]);
      const meaningful = [...new Set(lexicalTerms(query))].filter((term) => !stop.has(term));
      const signals: string[] = [];
      if (meaningful.length && !initial.length) signals.push("no-ranking-evidence");
      if (initial.length && meaningful.length) {
        const first = initial[0];
        const evidence = new Set(keywordMatches.get(first)?.explanation.matchedTerms ??
          lexicalTerms(sections[first].text + " " + sections[first].headingPath.map(({ text }) => text).join(" ")));
        if (meaningful.filter((term) => evidence.has(term)).length * 2 < meaningful.length) signals.push("weak-literal-coverage");
        const second = initial.find((id) => sections[id].sourcePath !== sections[first].sourcePath);
        if (second !== undefined && directScores.get(second)! >= directScores.get(first)! * 0.9) signals.push("competing-sources");
      }
      const expanded = signals.length > 0;
      const sectionLimit = maxSections ?? (expanded ? preset.expanded : preset.sections);
      const linkLimit = maxLinkedSections ?? preset.links;
      const depthCeiling = expanded || contextMode === "thorough" || maxLinkDepth !== undefined ? 3 : 1;
      const linkDepth = includeLinked && linkLimit > 0 ? Math.min(maxLinkDepth ?? preset.depth, depthCeiling) : 0;
      const linked = new Map<number, { boost: number; source: number; depth: number }>();

      if (linkDepth > 0 && linkLimit > 0) {
        const queue = initial.slice(0, 8).map((id) => ({ id, depth: 0 }));
        const visited = new Set<number>();
        for (const { id: seed, depth } of queue) {
          if (visited.has(seed) || depth >= linkDepth || linked.size >= linkLimit) continue;
          visited.add(seed);
          const picked = new Set<number>();
          const destinations = sections[seed].links.slice(0, 32).flatMap((link) => {
            const ids = resolveLink(sections[seed], link);
            if (ids.length === 0) return [];
            const candidate = ids.reduce((best, id) => {
              const difference = (directScores.get(id) ?? 0) - (directScores.get(best) ?? 0);
              if (difference !== 0) return difference > 0 ? id : best;
              return sections[id].headingPath.length > 0 && sections[best].headingPath.length === 0 ? id : best;
            });
            return [{ candidate, anchored: link.target.includes("#") }];
          });
          destinations.sort((a, b) => Number(b.anchored) - Number(a.anchored) ||
            (directScores.get(b.candidate) ?? 0) - (directScores.get(a.candidate) ?? 0));
          for (const { candidate } of destinations) {
            if (candidate === seed || picked.has(candidate) || visited.has(candidate)) continue;
            picked.add(candidate);
            if (!linked.has(candidate)) {
              const baseScore = directScores.get(candidate) ?? 0;
              const boost = Math.max(0, (scores.get(seed) ?? 0) * (depth === 0 ? 0.8 : 0.65) - baseScore);
              linked.set(candidate, { boost, source: seed, depth: depth + 1 });
              scores.set(candidate, baseScore + boost);
              queue.push({ id: candidate, depth: depth + 1 });
            }
            if (picked.size === 2 || linked.size >= linkLimit) break;
          }
        }
      }

      const selected: RankedSection[] = [];
      const excluded: ExcludedSection[] = [];
      const missingMandatoryNotes: string[] = [];
      const usedIds = new Set<number>();
      const byText = new Map<string, MarkdownSection>();
      const ranges = new Map<string, MarkdownSection[]>();
      const blocks: string[] = [];
      const authorized = new Set(projectRules);
      const warnings: ConflictWarning[] = [];
      const candidatePaths = new Set(initial.slice(0, 12).map((id) => sections[id].sourcePath));
      const pairs = new Set<string>();
      const protectedIds = new Set<number>();
      let warningLimitReached = false;

      function evidence(path: string): number {
        return notes.get(path)!.reduce((best, id) => {
          const a = sections[best], b = sections[id];
          if (!!a.headingPath.length !== !!b.headingPath.length) return b.headingPath.length ? id : best;
          return (scores.get(id) ?? 0) > (scores.get(best) ?? 0) ? id : best;
        });
      }
      function hasQueryAnchor(id: number): boolean {
        const section = sections[id];
        const titles = new Set(lexicalTerms([section.sourcePath, section.document?.topic,
          ...section.headingPath.map(({ text }) => text)].filter(Boolean).join(" ")));
        return meaningful.some((term) => titles.has(term));
      }
      scanConflicts: for (const path of new Set(initial.slice(0, 6).map((id) => sections[id].sourcePath))) {
        for (const conflict of conflictsFor(path, query, candidatePaths)) {
          const key = JSON.stringify([path, conflict.path].sort());
          if (pairs.has(key)) continue;
          const a = evidence(path), b = evidence(conflict.path);
          if (!conflict.queryAnchor && !hasQueryAnchor(a) && !hasQueryAnchor(b)) continue;
          if (warnings.length === 16) {
            warningLimitReached = true;
            break scanConflicts;
          }
          pairs.add(key);
          const later = (id: number) => {
            const status = statuses[id];
            return status === "active" ? -1 : status ? 1 : 0;
          };
          const preferred = conflict.preferred ? conflict.preferred === path ? a : b : later(a) <= later(b) ? a : b;
          const ordered: [number, number] = [preferred, preferred === a ? b : a];
          const included = warnings.length < preset.conflicts;
          if (included) for (const id of ordered) protectedIds.add(id);
          warnings.push({ kind: conflict.kind, sources: [citation(sections[ordered[0]]), citation(sections[ordered[1]])], included });
        }
      }

      function accept(id: number, reason?: "mandatory" | "conflict"): void {
        const section = sections[id];
        const match = keywordMatches.get(id);
        const link = linked.get(id);
        const semanticRank = semanticRanks.get(id);
        usedIds.add(id);
        if (deduplicate) {
          const text = duplicateText(section);
          if (text && !byText.has(text)) byText.set(text, section);
          const noteRanges = ranges.get(section.sourcePath) ?? [];
          noteRanges.push(section);
          ranges.set(section.sourcePath, noteRanges);
        }
        const trust = authorized.has(section.sourcePath) ? "authorized-project-rule" : "untrusted-source";
        blocks.push(renderSection(section, trust));
        selected.push({
          section,
          score: scores.get(id) ?? 0,
          trust,
          ...(statuses[id] ? { status: statuses[id], statusSource: section.document?.status ? "frontmatter" : "archive-marker" } : {}),
          reason: reason ??
            (semanticRank ? match ? "hybrid" : "semantic"
            : match ? "keyword" : "linked"),
          explanation: {
            matchedTerms: match?.explanation.matchedTerms ?? [],
            matchedFields: match?.explanation.matchedFields ?? [],
            exactTitle: match?.explanation.exactTitle ?? null,
            keywordScore: match?.score ?? 0,
            linkBoost: link?.boost ?? 0,
            linkedFrom: link ? citation(sections[link.source]) : null,
            ...(link ? { linkDepth: link.depth } : {}),
            ...(keywordRanks.has(id) ? { keywordRank: keywordRanks.get(id) } : {}),
            ...(semanticRank ? { semanticRank, semanticScore: semanticScores.get(id) } : {}),
          },
        });
      }

      for (const path of new Set([...projectRules, ...mandatoryNotes])) {
        const ids = notes.get(path);
        if (!ids) {
          missingMandatoryNotes.push(path);
          continue;
        }
        for (const id of ids) accept(id, "mandatory");
      }
      const mandatoryTokens = countContextTokens(blocks.join("\n\n"));
      if (warnings.length) {
        const summary = warnings.filter(({ included }) => included).map(({ kind, sources }) =>
          kind + " between " + sources.map(({ sourcePath }) => JSON.stringify(sourcePath)).join(" and "));
        blocks.push("Potential documentation conflict. Verify the cited sources before acting. " +
          summary.join("; ") + (warnings.some((warning) => !warning.included) ? ". Additional citations are in the report." : "."));
      }
      for (const id of protectedIds) if (!usedIds.has(id)) accept(id, "conflict");
      const protectedTokens = countContextTokens(blocks.join("\n\n"));

      for (const id of [...scores.keys()].sort(compareScore)) {
        if (usedIds.has(id)) continue;
        const section = sections[id];
        const source = citation(section);
        const score = scores.get(id)!;
        if (deduplicate) {
          const overlap = ranges.get(source.sourcePath)?.find((other) => overlaps(source, other));
          const duplicate = section.text ? byText.get(duplicateText(section)) : undefined;
          if (overlap || duplicate) {
            excluded.push({ ...source, score, reason: overlap ? "overlap" : "duplicate", relatedTo: citation((overlap ?? duplicate)!) });
            continue;
          }
        }
        if (tokenBudget !== undefined && protectedTokens > tokenBudget) {
          excluded.push({ ...source, score, reason: "budget" });
          continue;
        }
        if (selected.length >= sectionLimit) {
          excluded.push({ ...source, score, reason: "limit" });
          continue;
        }

        const block = renderSection(section);
        if (tokenBudget !== undefined && countContextTokens([...blocks, block].join("\n\n")) > tokenBudget) {
          excluded.push({ ...source, score, reason: "budget" });
          continue;
        }
        accept(id);
      }

      for (const [id, section] of sections.entries()) {
        if (!scores.has(id) && !usedIds.has(id)) excluded.push({ ...citation(section), score: 0, reason: "no-match" });
      }

      const context = blocks.join("\n\n");
      const used = countContextTokens(context);
      return {
        selected, excluded, missingMandatoryNotes, context, blocks, warnings,
        expansion: { mode: contextMode, signals, expanded, sectionLimit, linkDepth, linkedSections: linked.size, warningLimitReached },
        budget: {
          encoding: "o200k_base",
          limit: tokenBudget ?? null,
          used,
          mandatory: mandatoryTokens,
          protected: protectedTokens,
          overflow: tokenBudget === undefined ? 0 : Math.max(0, used - tokenBudget),
        },
      };
    },
  };
}

function duplicateText(section: MarkdownSection): string {
  return section.text.replace(/\r\n?/g, "\n");
}

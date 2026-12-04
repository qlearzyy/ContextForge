import type { MarkdownSection, DocumentStatus } from "./types.js";
import type { SectionLocation } from "./retrieval.js";

export type ContextMode = "efficiency" | "balanced" | "thorough";

export const contextModes = {
  efficiency: { budget: 1024, sections: 5, expanded: 7, links: 2, depth: 1, conflicts: 1 },
  balanced: { budget: 2048, sections: 10, expanded: 15, links: 6, depth: 2, conflicts: 2 },
  thorough: { budget: 4096, sections: 18, expanded: 28, links: 12, depth: 3, conflicts: 4 },
} as const;

export interface SourcePriority { pattern: string; weight: number }

export interface ConflictWarning {
  kind: "supersession" | "different-decisions" | "different-values" | "opposed-directives" | "mixed-lifecycle";
  sources: [SectionLocation, SectionLocation];
  included: boolean;
}

export function citation(section: MarkdownSection): SectionLocation {
  const { sourcePath, startLine, endLine, startColumn, endColumn } = section;
  return { sourcePath, startLine, endLine, ...(startColumn === undefined ? {} : { startColumn, endColumn }) };
}

export function effectiveStatus(section: MarkdownSection): DocumentStatus | undefined {
  const marked = /^\s*(?:\*\*)?(archived|deprecated|superseded)(?=[* ,.:—–-]*(?:[,.:—–-]|\b(?:valid|version|as of)\b))/im
    .exec(section.text)?.[1];
  return section.document?.status ?? marked?.toLowerCase() as DocumentStatus | undefined;
}

function tokens(text: string): string[] {
  return [...new Set(text.match(/\b[A-Z][A-Z0-9]{1,14}-\d+\b/g) ?? [])];
}

function assignments(text: string): Map<string, Set<string>> {
  const results = new Map<string, Set<string>>();
  for (const [, key, value] of text.matchAll(/\b([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)\s*=\s*["']?([a-z0-9_.-]+)(?=["'\x60\s,;)]|$)/gi)) {
    if (key !== key.toUpperCase()) continue;
    const values = results.get(key) ?? new Set<string>();
    values.add(value.toLowerCase().replace(/\.$/, ""));
    results.set(key, values);
  }
  return results;
}

function normalized(value: string | undefined): string {
  return value?.normalize("NFKC").trim().toLowerCase() ?? "";
}

function directives(text: string): Map<string, Set<boolean>> {
  const results = new Map<string, Set<boolean>>();
  const polarity: Record<string, [string, boolean]> = {
    enable: ["enable", true], disable: ["enable", false],
    allow: ["allow", true], deny: ["allow", false],
    require: ["require", true], forbid: ["require", false],
  };
  for (const [, modifier, verb, subject] of text.matchAll(
    /(?:^|[.!?]\s+)(?:[ \t]*[-*][ \t]+|[ \t]*)(?:(do not|never|always)\s+)?(enable|disable|allow|deny|require|forbid)\s+([^.!?\r\n]{3,100})(?=[.!?\r\n]|$)/gim,
  )) {
    const [action, positive] = polarity[verb.toLowerCase()];
    const key = action + ":" + normalized(subject).replace(/[`*"']/g, "").replace(/^the\s+/, "").replace(/\s+/g, " ");
    const values = results.get(key) ?? new Set<boolean>();
    values.add(/^(?:do not|never)$/i.test(modifier ?? "") ? !positive : positive);
    results.set(key, values);
  }
  return results;
}

export function buildConflictDetector(sections: readonly MarkdownSection[], notes: ReadonlyMap<string, number[]>) {
  const groups = new Map<string, Set<string>>();
  const docs = new Map<string, {
    aliases: Set<string>; keys: string[]; topic: string; decision: string; status?: DocumentStatus;
    assignments: Map<string, Set<string>>; directives: Map<string, Set<boolean>>; supersedes: string[]; supersededBy: string[];
  }>();
  const reverseReferences = new Map<string, Set<string>>();
  const ref = (text: string) => text.replace(/^\[\[|\]\]$/g, "").split(/[|#]/, 1)[0].replace(/^\/+/, "");
  function add(map: Map<string, Set<string>>, key: string, value: string) {
    const values = map.get(key) ?? new Set<string>();
    values.add(value);
    map.set(key, values);
  }
  for (const [path, ids] of notes) {
    const chunks = ids.map((id) => sections[id]);
    const metadata = chunks.find((chunk) => chunk.document)?.document;
    const body = chunks.filter(({ headingPath }) => headingPath.length > 0);
    const text = (body.length ? body : chunks).map((chunk) => chunk.text).join("");
    const status = metadata?.status ?? chunks.map(effectiveStatus).find(Boolean);
    const topic = normalized(metadata?.topic);
    const decision = normalized(metadata?.decision);
    const idsFound = tokens(path + "\n" + text);
    const settings = assignments(text);
    const instructions = directives(text);
    const aliases = new Set([path, path.replace(/\.(?:md|markdown)$/i, "")]);
    const supersedes = (metadata?.supersedes ?? []).map(ref);
    const supersededBy = (metadata?.supersededBy ?? []).map(ref);
    const keys = [...idsFound.map((id) => "id:" + id), ...[...settings.keys()].map((key) => "key:" + key),
      ...[...instructions.keys()].map((key) => "directive:" + key)];
    if (topic) keys.push("topic:" + topic);
    for (const key of keys) add(groups, key, path);
    for (const target of [...supersedes, ...supersededBy]) add(reverseReferences, target, path);
    docs.set(path, { aliases, keys, topic, decision, status, assignments: settings, directives: instructions, supersedes, supersededBy });
  }

  return (seed: string, query: string, candidates: ReadonlySet<string>) => {
    const first = docs.get(seed)!;
    const potential = new Set<string>();
    for (const key of first.keys) for (const candidate of groups.get(key) ?? []) potential.add(candidate);
    for (const alias of first.aliases) for (const candidate of reverseReferences.get(alias) ?? []) potential.add(candidate);
    for (const target of [...first.supersedes, ...first.supersededBy]) {
      if (notes.has(target)) potential.add(target);
      else for (const suffix of [".md", ".markdown"]) if (notes.has(target + suffix)) potential.add(target + suffix);
    }
    const upperQuery = query.toUpperCase();
    const queryIds = new Set(tokens(upperQuery));
    const found: { path: string; kind: ConflictWarning["kind"]; preferred?: string; queryAnchor?: boolean }[] = [];
    for (const path of potential) {
      if (path === seed) continue;
      const second = docs.get(path)!;
      const supersedes = first.supersedes.some((target) => second.aliases.has(target)) ||
        second.supersededBy.some((target) => first.aliases.has(target));
      const superseded = first.supersededBy.some((target) => second.aliases.has(target)) ||
        second.supersedes.some((target) => first.aliases.has(target));
      if (supersedes || superseded) {
        found.push({ path, kind: "supersession", preferred: supersedes === superseded ? undefined : supersedes ? seed : path });
      } else if (first.topic && first.topic === second.topic && first.decision && second.decision && first.decision !== second.decision) {
        found.push({ path, kind: "different-decisions" });
      } else if ([...first.assignments].some(([key, values]) => {
        const other = second.assignments.get(key);
        return other && values.size === 1 && other.size === 1 && !other.has([...values][0]) &&
          (candidates.has(path) || upperQuery.includes(key));
      })) {
        found.push({ path, kind: "different-values", queryAnchor: [...first.assignments.keys()].some((key) => upperQuery.includes(key)) });
      } else if ([...first.directives].some(([key, values]) => {
        const other = second.directives.get(key);
        return other && values.size === 1 && other.size === 1 && !other.has([...values][0]);
      })) {
        found.push({ path, kind: "opposed-directives" });
      } else if ([...queryIds].some((id) => first.keys.includes("id:" + id) && second.keys.includes("id:" + id)) &&
        ((first.status && first.status !== "active" && (!second.status || second.status === "active")) ||
          (second.status && second.status !== "active" && (!first.status || first.status === "active")))) {
        found.push({ path, kind: "mixed-lifecycle",
          preferred: first.status && first.status !== "active" ? path : seed, queryAnchor: true });
      }
    }
    return found;
  };
}

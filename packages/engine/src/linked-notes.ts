import { posix } from "node:path";
import { lexicalTerms } from "./bm25.js";
import type { MarkdownSection, NoteLink } from "./types.js";

function decoded(part: string): string | undefined {
  try {
    return decodeURIComponent(part);
  } catch {
    return undefined;
  }
}

export function buildLinkResolver(
  sections: readonly MarkdownSection[],
  notes: ReadonlyMap<string, number[]>,
) {
  const byName = new Map<string, string[]>();
  for (const sourcePath of notes.keys()) {
    const name = posix.basename(sourcePath).replace(/\.(?:md|markdown)$/i, "");
    const paths = byName.get(name) ?? [];
    paths.push(sourcePath);
    byName.set(name, paths);
  }

  return (origin: MarkdownSection, link: NoteLink): readonly number[] => {
    const target = link.target.trim();
    if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(target)) return [];
    const hash = target.indexOf("#");
    const path = decoded((hash === -1 ? target : target.slice(0, hash)).split("?")[0]);
    const fragment = hash === -1 ? "" : decoded(target.slice(hash + 1));
    if (path === undefined || fragment === undefined || /[\\\0]/.test(path) ||
      /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(path) || fragment.startsWith("^")) return [];

    let note: string | undefined;
    if (!path) {
      note = origin.sourcePath;
    } else {
      const rooted = path.startsWith("/");
      const local = posix.normalize(posix.join(posix.dirname(origin.sourcePath), path));
      const root = posix.normalize(path.replace(/^\/+/, ""));
      const paths = rooted ? [root] : link.syntax === "wiki" ? [local, root] : [local];
      for (const candidate of paths) {
        const variants = /\.(?:md|markdown)$/i.test(candidate)
          ? [candidate] : [candidate, candidate + ".md", candidate + ".markdown"];
        const matches = variants.filter((variant) => notes.has(variant));
        if (matches.length > 1) return [];
        if (matches.length === 1) {
          note = matches[0];
          break;
        }
      }
      if (!note && !path.includes("/") && link.syntax === "wiki") {
        const matches = byName.get(path.replace(/\.(?:md|markdown)$/i, ""));
        if (matches?.length === 1 && (!/\.(?:md|markdown)$/i.test(path) || posix.basename(matches[0]) === path)) {
          note = matches[0];
        }
      }
    }
    const ids = note ? notes.get(note) ?? [] : [];
    if (!fragment) return ids;

    const name = lexicalTerms(fragment).join(" ");
    if (!name) return [];
    const matches = ids.filter((id) => {
      const section = sections[id];
      const heading = section.headingPath.at(-1);
      return heading && lexicalTerms(heading.text).join(" ") === name;
    });
    return new Set(matches.map((id) => sections[id].headingPath.at(-1)!.line)).size === 1 ? matches : [];
  };
}

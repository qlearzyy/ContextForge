import type { Heading as MarkdownHeading, RootContent } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { frontmatterFromMarkdown } from "mdast-util-frontmatter";
import { frontmatter } from "micromark-extension-frontmatter";
import { isScalar, isSeq, parseDocument } from "yaml";
import { documentStatuses } from "./types.js";
import type { DocumentMetadata, DocumentStatus } from "./types.js";
import type { Heading, NoteLink, SectionMetadata } from "./types.js";

export interface SectionSpan extends SectionMetadata {
  startOffset: number;
  endOffset: number;
}

interface LocatedLink {
  offset: number;
  link: NoteLink;
}

type MarkdownNode = RootContent | MarkdownHeading["children"][number];

function* walk(nodes: readonly MarkdownNode[]): Generator<MarkdownNode> {
  const pending = [...nodes].reverse();
  while (pending.length > 0) {
    const node = pending.pop()!;
    yield node;
    if ("children" in node) {
      for (let i = node.children.length - 1; i >= 0; i--) {
        pending.push(node.children[i]);
      }
    }
  }
}

function isEscaped(source: string, offset: number): boolean {
  let precedingSlashes = 0;
  while (source[--offset] === "\\") precedingSlashes++;
  return precedingSlashes % 2 === 1;
}

function readLinks(
  source: string,
  nodes: readonly MarkdownNode[],
  offsetShift: number,
  lineAt: (offset: number) => number,
): LocatedLink[] {
  const definitions = new Map<string, string>();
  for (const node of walk(nodes)) {
    if (node.type === "definition" && !definitions.has(node.identifier)) {
      definitions.set(node.identifier, node.url);
    }
  }

  const links: LocatedLink[] = [];
  const wikiPattern = /(!?)\[\[([^\[\]\r\n]+)\]\]/g;

  function scanWiki(start: number, end: number): void {
    for (const match of source.slice(start, end).matchAll(wikiPattern)) {
      let offset = start + match.index;
      const embed = match[1] === "!" && !isEscaped(source, offset);
      if (match[1] && !embed) offset++;
      if (isEscaped(source, offset)) continue;

      const divider = match[2].indexOf("|");
      const target = (divider < 0 ? match[2] : match[2].slice(0, divider)).trim();
      if (target.length === 0) continue;

      const link: NoteLink = {
        syntax: "wiki",
        target,
        raw: embed || !match[1] ? match[0] : match[0].slice(1),
        line: lineAt(offset),
        embed,
      };
      if (divider >= 0) link.alias = match[2].slice(divider + 1);
      links.push({ offset, link });
    }
  }

  for (const container of walk(nodes)) {
    if (container.type !== "heading" && container.type !== "paragraph") continue;
    const start = container.children[0]?.position?.start.offset;
    const end = container.children.at(-1)?.position?.end.offset;
    if (start === undefined || end === undefined) continue;

    let cursor = start + offsetShift;
    for (const inline of walk(container.children)) {
      const startOffset = inline.position?.start.offset;
      const endOffset = inline.position?.end.offset;
      if (startOffset === undefined || endOffset === undefined) continue;
      const offset = startOffset + offsetShift;
      if (offset < cursor) continue;

      const direct = inline.type === "link" || inline.type === "image";
      const reference = inline.type === "linkReference" || inline.type === "imageReference";
      if (!direct && !reference && inline.type !== "inlineCode" && inline.type !== "html") continue;

      scanWiki(cursor, offset);
      cursor = endOffset + offsetShift;
      const target = direct ? inline.url : reference ? definitions.get(inline.identifier) : undefined;
      if (target !== undefined) {
        links.push({
          offset,
          link: {
            syntax: direct ? "markdown" : "reference",
            target,
            raw: source.slice(offset, cursor),
            line: lineAt(offset),
            embed: inline.type === "image" || inline.type === "imageReference",
          },
        });
      }
    }
    scanWiki(cursor, end + offsetShift);
  }

  return links;
}

function frontmatterMetadata(node: MarkdownNode | undefined): { tags: string[]; metadata: DocumentMetadata } {
  const metadata: DocumentMetadata = {};
  if (node?.type !== "yaml") return { tags: [], metadata };
  const document = parseDocument(node.value);
  function values(key: string): string[] {
    const value = document.get(key, true);
    return (isSeq(value) ? value.items : [value]).flatMap((item) =>
      isScalar(item) && typeof item.value === "string" && item.value.trim() ? [item.value.trim()] : []);
  }
  const tags = values("tags").flatMap((value) => value.split(/[\s,]+/))
    .map((tag) => tag.replace(/^#/, "")).filter(Boolean);
  if (document.get("sensitive") === true || values("sensitive").some((value) => /^true$/i.test(value)) ||
    /^\s*sensitive\s*:\s*true\b/im.test(node.value)) metadata.sensitive = true;
  if (document.errors.length > 0) return { tags: tags.filter((tag) => /^(?:sensitive|no-embed)(?:\/|$)/i.test(tag)), metadata };
  const status = values("status")[0]?.toLowerCase() as DocumentStatus | undefined;
  if (status && documentStatuses.includes(status)) metadata.status = status;
  for (const field of ["topic", "decision"] as const) {
    const value = values(field)[0];
    if (value) metadata[field] = value;
  }
  const supersedes = values("supersedes");
  const supersededBy = [...values("superseded-by"), ...values("supersededBy")];
  if (supersedes.length) metadata.supersedes = supersedes;
  if (supersededBy.length) metadata.supersededBy = supersededBy;
  return { tags, metadata };
}

function readInlineTags(source: string, nodes: readonly MarkdownNode[], offsetShift: number, links: LocatedLink[]) {
  const tags: { offset: number; tag: string }[] = [];
  const pattern = /(?<![\p{L}\p{N}\p{M}_/#\\])#([\p{L}\p{N}\p{M}_-]+(?:\/[\p{L}\p{N}\p{M}_-]+)*)/gu;
  let linkIndex = 0;
  for (const node of walk(nodes)) {
    if (node.type !== "text") continue;
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined) continue;

    for (const match of source.slice(start + offsetShift, end + offsetShift).matchAll(pattern)) {
      const offset = start + offsetShift + match.index;
      while (linkIndex < links.length && links[linkIndex].offset + links[linkIndex].link.raw.length <= offset) {
        linkIndex++;
      }
      if (links[linkIndex]?.offset <= offset || isEscaped(source, offset)) continue;
      tags.push({ offset, tag: match[1] });
    }
  }
  return tags;
}

export function extractSectionSpans(source: string): SectionSpan[] {
  if (source.length === 0) return [];

  const lineStarts = [0];
  for (const match of source.matchAll(/\r\n|\r|\n/g)) {
    const next = match.index + match[0].length;
    if (next < source.length) lineStarts.push(next);
  }

  function lineAt(offset: number): number {
    let lower = 0;
    let upper = lineStarts.length;
    while (lower + 1 < upper) {
      const middle = Math.floor((lower + upper) / 2);
      if (lineStarts[middle] <= offset) lower = middle;
      else upper = middle;
    }
    return lower + 1;
  }

  // The parser strips a leading BOM. Keep it in the source slices and adjust offsets.
  const offsetShift = source.charCodeAt(0) === 0xfeff ? 1 : 0;
  const tree = fromMarkdown(source, {
    extensions: [frontmatter(["yaml"])],
    mdastExtensions: [frontmatterFromMarkdown(["yaml"])],
  });

  const links = readLinks(source, tree.children, offsetShift, lineAt);
  const { tags: noteTags, metadata } = frontmatterMetadata(tree.children[0]);
  const inlineTags = readInlineTags(source, tree.children, offsetShift, links);
  let linkIndex = 0;
  let tagIndex = 0;
  const spans: SectionSpan[] = [];
  let startLine = 1;
  const headingPath: Heading[] = [];

  function closeSection(nextLine: number): void {
    if (nextLine === startLine) return;
    const startOffset = lineStarts[startLine - 1];
    const endOffset = lineStarts[nextLine - 1] ?? source.length;
    const sectionLinks: NoteLink[] = [];
    while (linkIndex < links.length && links[linkIndex].offset < endOffset) {
      sectionLinks.push(links[linkIndex++].link);
    }
    const tags = new Set(noteTags);
    while (tagIndex < inlineTags.length && inlineTags[tagIndex].offset < endOffset) {
      tags.add(inlineTags[tagIndex++].tag);
    }
    spans.push({
      startOffset,
      endOffset,
      startLine,
      endLine: nextLine - 1,
      headingPath: [...headingPath],
      links: sectionLinks,
      ...(tags.size > 0 ? { tags: [...tags] } : {}),
      ...(Object.keys(metadata).length > 0 ? { document: metadata } : {}),
    });
  }

  for (const node of tree.children) {
    if (node.type !== "heading" || !node.position) continue;
    const line = node.position.start.line;
    closeSection(line);
    startLine = line;

    while (headingPath.length > 0 && headingPath.at(-1)!.depth >= node.depth) {
      headingPath.pop();
    }
    const start = node.children[0]?.position?.start.offset;
    const end = node.children.at(-1)?.position?.end.offset;
    headingPath.push({
      depth: node.depth,
      text: start === undefined || end === undefined
        ? ""
        : source.slice(start + offsetShift, end + offsetShift),
      line,
    });
  }

  closeSection(lineStarts.length + 1);
  return spans;
}

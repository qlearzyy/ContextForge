import type { MarkdownSection } from "./types.js";

export function splitOffsets(text: string, maxChars: number): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  for (let start = 0; start < text.length;) {
    let end = Math.min(text.length, start + maxChars);
    if (end < text.length) {
      // Prefer complete paragraphs or lines when that leaves a useful-sized chunk.
      const window = text.slice(start, end);
      const paragraph = [...window.matchAll(/(?:\r\n|(?<!\r)\n|\r(?!\n))[ \t]*(?:\r\n|(?<!\r)\n|\r(?!\n))/g)].at(-1);
      const lineEnd = Math.max(window.lastIndexOf("\n"), window.lastIndexOf("\r")) + 1;
      const boundary = paragraph && paragraph.index + paragraph[0].length >= maxChars / 2
        ? paragraph.index + paragraph[0].length : lineEnd;
      if (boundary >= maxChars / 2) end = start + boundary;
      const current = text.charCodeAt(end);
      const previous = text.charCodeAt(end - 1);
      if ((previous === 13 && current === 10) ||
        (previous >= 0xd800 && previous <= 0xdbff && current >= 0xdc00 && current <= 0xdfff)) {
        end += end - start === 1 ? 1 : -1;
      }
    }
    ranges.push([start, end]);
    start = end;
  }
  return ranges;
}

export function chunkSections(sections: readonly MarkdownSection[], maxChars = 900): MarkdownSection[] {
  if (!Number.isSafeInteger(maxChars) || maxChars < 32 || maxChars > 8192) {
    throw new RangeError("Chunk size must be an integer between 32 and 8192 characters");
  }
  return sections.flatMap((section) => {
    if (section.text.length <= maxChars) return [section];
    const starts = [0];
    for (const match of section.text.matchAll(/\r\n|\r|\n/g)) starts.push(match.index + match[0].length);
    let line = 0;
    return splitOffsets(section.text, maxChars).map(([start, end]) => {
      while (starts[line + 1] <= start) line++;
      const first = line;
      while (starts[line + 1] < end) line++;
      const startLine = section.startLine + first;
      const endLine = section.startLine + line;
      const columns = start !== starts[first] || (end < section.text.length && end !== starts[line + 1]);
      return {
        ...section,
        text: section.text.slice(start, end),
        startLine,
        endLine,
        ...(columns ? { startColumn: start - starts[first] + 1, endColumn: end - starts[line] } : {}),
        links: section.links.filter((link) => link.line >= startLine && link.line <= endLine),
      };
    });
  });
}

import { posix } from "node:path";
import type { MarkdownSection } from "./types.js";

const fields = ["filename", "heading", "tags", "content"] as const;
const fieldWeights = [3, 4, 4, 1];
const lengthNormalization = [0.25, 0.35, 0.25, 0.75];
const saturation = 1.2;

type Field = typeof fields[number];

export interface ScoreExplanation {
  matchedTerms: string[];
  matchedFields: Field[];
  exactTitle: "filename" | "heading" | null;
}

export interface KeywordMatch {
  score: number;
  explanation: ScoreExplanation;
}

interface Posting {
  id: number;
  frequency: number;
  fieldMask: number;
}

export function lexicalTerms(text: string): string[] {
  return text.normalize("NFKC")
    .replace(/(\p{Ll}|\p{N})(\p{Lu})/gu, "$1 $2")
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2")
    .toLowerCase().match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];
}

function noteName(path: string): string {
  return posix.basename(path).replace(/\.(?:md|markdown)$/i, "");
}

export function buildKeywordRanker(sections: readonly MarkdownSection[]) {
  const lengths = fields.map(() => 0);
  const documents = sections.map((section) => {
    const filename = lexicalTerms(noteName(section.sourcePath));
    const headings = section.headingPath.map(({ text }) => lexicalTerms(text));
    const tokens = [filename, headings.flat(), lexicalTerms(section.tags?.join(" ") ?? ""), lexicalTerms(section.text)];
    tokens.forEach((list, field) => { lengths[field] += list.length; });
    return { tokens, filename: filename.join(" "), heading: headings.at(-1)?.join(" ") };
  });

  const averages = lengths.map((length) => length / Math.max(sections.length, 1) || 1);
  const postings = new Map<string, Posting[]>();
  const titles = documents.map(({ tokens, filename, heading }, id) => {
    const combined = new Map<string, Posting>();
    tokens.forEach((list, field) => {
      const counts = new Map<string, number>();
      for (const term of list) counts.set(term, (counts.get(term) ?? 0) + 1);

      const b = lengthNormalization[field];
      const factor = fieldWeights[field] / (1 - b + b * list.length / averages[field]);
      for (const [term, count] of counts) {
        const posting = combined.get(term) ?? { id, frequency: 0, fieldMask: 0 };
        posting.frequency += count * factor;
        posting.fieldMask |= 1 << field;
        combined.set(term, posting);
      }
    });
    for (const [term, posting] of combined) {
      let list = postings.get(term);
      if (!list) postings.set(term, list = []);
      list.push(posting);
    }
    return { filename, heading };
  });

  return (query: string): Map<number, KeywordMatch> => {
    const tokens = lexicalTerms(query);
    const queryTitle = tokens.join(" ");
    const matches = new Map<number, { score: number; terms: string[]; fieldMask: number }>();

    for (const term of new Set(tokens)) {
      const list = postings.get(term);
      if (!list) continue;
      const idf = Math.log1p((sections.length - list.length + 0.5) / (list.length + 0.5));
      for (const { id, frequency, fieldMask } of list) {
        const match = matches.get(id) ?? { score: 0, terms: [], fieldMask: 0 };
        match.score += idf * (saturation + 1) * frequency / (saturation + frequency);
        match.terms.push(term);
        match.fieldMask |= fieldMask;
        matches.set(id, match);
      }
    }

    // A filename match identifies a note. Award its exact-title boost to one section.
    const exactFiles = new Map<string, { id: number; score: number }>();
    for (const [id, match] of matches) {
      if (titles[id].filename !== queryTitle) continue;
      const { sourcePath, startLine } = sections[id];
      const score = match.score + (titles[id].heading === queryTitle ? 4 : 0);
      const previous = exactFiles.get(sourcePath);
      if (!previous || score > previous.score ||
        (score === previous.score && startLine < sections[previous.id].startLine)) {
        exactFiles.set(sourcePath, { id, score });
      }
    }

    return new Map([...matches].map(([id, match]) => {
      const title = titles[id];
      const exactTitle = title.heading === queryTitle ? "heading"
        : exactFiles.get(sections[id].sourcePath)?.id === id ? "filename" : null;
      return [id, {
        score: match.score + (exactTitle ? 4 : 0),
        explanation: {
          matchedTerms: match.terms,
          matchedFields: fields.filter((_field, index) => match.fieldMask & (1 << index)),
          exactTitle,
        },
      }];
    }));
  };
}

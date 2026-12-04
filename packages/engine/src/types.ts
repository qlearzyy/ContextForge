export interface Heading {
  depth: 1 | 2 | 3 | 4 | 5 | 6;
  text: string;
  line: number;
}

export interface NoteLink {
  syntax: "wiki" | "markdown" | "reference";
  target: string;
  raw: string;
  line: number;
  embed: boolean;
  alias?: string;
}

export const documentStatuses = ["active", "deprecated", "archived", "superseded"] as const;
export type DocumentStatus = typeof documentStatuses[number];

export interface DocumentMetadata {
  status?: DocumentStatus;
  topic?: string;
  decision?: string;
  supersedes?: string[];
  supersededBy?: string[];
  sensitive?: true;
}

export interface SectionMetadata {
  startLine: number;
  endLine: number;
  headingPath: Heading[];
  links: NoteLink[];
  tags?: string[];
  document?: DocumentMetadata;
  startColumn?: number;
  endColumn?: number;
}

export interface MarkdownSection extends SectionMetadata {
  sourcePath: string;
  text: string;
}

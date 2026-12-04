import type { SectionMetadata } from "./types.js";

export function hasSensitivityMarker(sections: readonly SectionMetadata[]): boolean {
  return sections.some((section) => section.document?.sensitive ||
    section.tags?.some((tag) => /^sensitive(?:\/|$)/i.test(tag)));
}

export function embeddingExcluded(sections: readonly SectionMetadata[]): boolean {
  return hasSensitivityMarker(sections) ||
    sections.some((section) => section.tags?.some((tag) => /^no-embed(?:\/|$)/i.test(tag)));
}

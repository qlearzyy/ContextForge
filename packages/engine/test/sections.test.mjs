import assert from "node:assert/strict";
import { test } from "node:test";
import { extractSections } from "@contextforge/engine";

test("reconstructs the exact source with breadcrumbs and inclusive line ranges", () => {
  const preamble = "\uFEFF---\r\ntitle: [[Metadata]]\r\n# YAML comment\r\n---\r\n\r\n";
  const first = "# **Top** ###\r\nintro 😀\r\n\r\n";
  const middle = "   ### Child\r\nbody\r\n\r\n";
  const setext = "Setext title\r\ncontinues\r\n---\r\n";
  const last = "# Top\r\n";
  const sections = extractSections(preamble + first + middle + setext + last, "guides/start.md");

  assert.deepEqual(sections.map(({ text }) => text), [preamble, first, middle, setext, last]);
  assert.ok(sections.every(({ sourcePath }) => sourcePath === "guides/start.md"));
  assert.deepEqual(sections.map(({ startLine, endLine }) => [startLine, endLine]), [
    [1, 5], [6, 8], [9, 11], [12, 14], [15, 15],
  ]);
  assert.deepEqual(sections.map(({ headingPath }) => headingPath), [
    [],
    [{ text: "**Top**", depth: 1, line: 6 }],
    [{ text: "**Top**", depth: 1, line: 6 }, { text: "Child", depth: 3, line: 9 }],
    [{ text: "**Top**", depth: 1, line: 6 }, { text: "Setext title\r\ncontinues", depth: 2, line: 12 }],
    [{ text: "Top", depth: 1, line: 15 }],
  ]);
  assert.deepEqual(sections[0].links, []);
});

test("handles empty notes, blank lines, bare CR, and a first-line BOM", () => {
  assert.deepEqual(extractSections("", "empty.md"), []);
  assert.deepEqual(extractSections("\n\n", "blank.md"), [{
    sourcePath: "blank.md", text: "\n\n", startLine: 1, endLine: 2, headingPath: [], links: [],
  }]);

  const source = "\uFEFF# [[Heading]]\r###\rLast line";
  const sections = extractSections(source, "bom.md");
  assert.equal(sections.map(({ text }) => text).join(""), source);
  assert.deepEqual(sections.map(({ startLine, endLine }) => [startLine, endLine]), [[1, 1], [2, 3]]);
  assert.deepEqual(sections[0].headingPath, [{ depth: 1, text: "[[Heading]]", line: 1 }]);
  assert.equal(sections[0].links[0].raw, "[[Heading]]");
  assert.deepEqual(sections[1].headingPath.at(-1), { depth: 3, text: "", line: 2 });
});

test("leaves fenced, indented, quoted and HTML blocks intact", () => {
  const first = [
    "# Real", "", "~~~text", "# Fence", "[[In fence]]", "~~~~", "",
    "    ## Indented", "    [[In code]]", "",
    "> ## Quoted", "> [[In quote]]", "",
    "<!--", "# In comment", "[[In comment]]", "-->", "",
    "Literal # hash", "\\# Escaped heading", "", "",
  ].join("\n");
  const second = "## Next\n";
  const sections = extractSections(first + second, "blocks.md");
  assert.deepEqual(sections.map(({ text }) => text), [first, second]);
  assert.deepEqual(sections.map(({ links }) => links.map(({ target }) => target)), [["In quote"], []]);
});

test("captures ordered note links, references, fragments, embeds and raw spellings", () => {
  const tick = String.fromCharCode(96);
  const source = [
    "# Links",
    "",
    "😀 **[[teams/_release_#v2|Version 2]]** and ![[asset.png|300]] then [read](<With space.md#Part> \"Title\").",
    "  - [[#Same heading]] and [overview][ov].",
    "  - ![diagram][asset] and [web](https://example.test/).",
    "",
    "[ov]: ../Overview.md",
    "[asset]: diagram.png",
    "",
    "Escaped \\[[ignored]] and inline code " + tick + "[[ignored]]" + tick + ".",
    "[Local](#here) and [nested](path(note).md) plus ![inline](image.png).",
    "",
    "## End",
    "[[^block]]",
  ].join("\n");

  const [first, second] = extractSections(source, "links.md");
  assert.deepEqual(first.links, [
    { syntax: "wiki", target: "teams/_release_#v2", raw: "[[teams/_release_#v2|Version 2]]", alias: "Version 2", line: 3, embed: false },
    { syntax: "wiki", target: "asset.png", raw: "![[asset.png|300]]", alias: "300", line: 3, embed: true },
    { syntax: "markdown", target: "With space.md#Part", raw: "[read](<With space.md#Part> \"Title\")", line: 3, embed: false },
    { syntax: "wiki", target: "#Same heading", raw: "[[#Same heading]]", line: 4, embed: false },
    { syntax: "reference", target: "../Overview.md", raw: "[overview][ov]", line: 4, embed: false },
    { syntax: "reference", target: "diagram.png", raw: "![diagram][asset]", line: 5, embed: true },
    { syntax: "markdown", target: "https://example.test/", raw: "[web](https://example.test/)", line: 5, embed: false },
    { syntax: "markdown", target: "#here", raw: "[Local](#here)", line: 11, embed: false },
    { syntax: "markdown", target: "path(note).md", raw: "[nested](path(note).md)", line: 11, embed: false },
    { syntax: "markdown", target: "image.png", raw: "![inline](image.png)", line: 11, embed: true },
  ]);
  assert.deepEqual(second.links, [
    { syntax: "wiki", target: "^block", raw: "[[^block]]", line: 14, embed: false },
  ]);
});

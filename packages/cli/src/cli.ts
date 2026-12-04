import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  buildSemanticIndex, createBgeEncoder, createRetrievalIndex, downloadBgeModel,
  contextModes, incrementalExport, indexMarkdown, readSourceNote,
} from "@contextforge/engine";
import type { ContextMode, SemanticRanking } from "@contextforge/engine";

const help = [
  "Usage: contextforge <command> [options]",
  "",
  "  index                   Index Markdown and report cache activity",
  "  stats                   Refresh the index and display its statistics",
  "  search <query>          Return ranked sections and explanations as JSON",
  "  export <query>          Write budgeted context to stdout and a JSON report to stderr",
  "  inspect <path>          Write the complete root-relative Markdown note to stdout",
  "  model download          Download and verify the CPU embedding model once",
  "",
  "  --vault <directory>     Source root (default: current directory)",
  "  --cache <directory>     Cache directory (default: ~/.contextforge/indexes/<root hash>)",
  "  --exclude-folder <glob> Skip matching folders (repeatable)",
  "  --exclude-file <glob>   Skip matching files (repeatable)",
  "  --budget <tokens>       Target budget (export defaults follow context mode)",
  "  --limit <sections>      Override the context mode section limit",
  "  --mandatory <path>      Require a complete eligible note, without granting trust (repeatable)",
  "  --project-rule <path>   Explicitly authorize and require an eligible project rule (repeatable)",
  "  --source-priority <glob=weight>  Apply the first matching weight between -3 and 3 (repeatable)",
  "  --context <mode>        efficiency, balanced (default), or thorough",
  "  --link-depth <n>        Set a maximum expansion depth (0 through 3)",
  "  --linked-limit <n>      Set a maximum number of linked candidates",
  "  --chunk-chars <n>       Cap retrieval chunks (default: 900)",
  "  --since <report>        Export changes since a previous export report",
  "  --full                  Force a full export",
  "  --no-links              Disable linked-note expansion",
  "  --keep-duplicates       Keep duplicate and overlapping excerpts",
  "  --mode <name>           keyword (default), semantic or hybrid",
  "  --model-dir <path>      Model directory (default: ~/.contextforge/models/bge-small-en-v1.5)",
  "  --embedding-exclude-folder <glob>  Keep matching folders out of the embedding index (repeatable)",
  "  --embedding-exclude-file <glob>    Keep matching files out of the embedding index (repeatable)",
  "  --embedding-max-sections <n>       Limit embedded sections (default: 5000)",
  "  --embedding-memory-mib <n>         Limit Float32 vector payload (default: 32)",
  "  --embedding-input-chars <n>        Limit characters per embedding input (default: 2000)",
  "  --embedding-batch-size <n>         Limit indexing batch size (default: 8)",
  "  --embedding-threads <n>            Limit CPU intra-op threads (default: 2)",
  "  -h, --help              Show this help",
  "",
].join("\n");

function size(value: string | undefined, flag: string): number | undefined {
  if (value === undefined) return;
  const number = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(number)) {
    throw new Error(flag + " must be a nonnegative safe integer");
  }
  return number;
}

async function loadManifest(path: string): Promise<unknown> {
  try {
    const file = await open(path, constants.O_RDONLY | (process.platform === "win32" ? 0 : constants.O_NONBLOCK));
    try {
      const stat = await file.stat();
      const { size } = stat;
      // This is an untrusted receipt. Bound the read and ignore unrelated fields.
      if (!stat.isFile() || size > 8 * 2 ** 20 || size < 2) return null;
      const buffer = Buffer.alloc(size);
      if ((await file.read(buffer)).bytesRead !== size) return null;
      const data: unknown = JSON.parse(buffer.toString("utf8"));
      return typeof data === "object" && data !== null && "manifest" in data ? data.manifest : data;
    } finally { await file.close(); }
  } catch {
    return null;
  }
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === "--help" || command === "-h") {
    process.stdout.write(help);
    return;
  }
  const retrieval = command === "search" || command === "export";
  const inspection = command === "inspect";
  const setupModel = command === "model";
  if (!retrieval && !inspection && !setupModel && command !== "index" && command !== "stats") {
    throw new Error("Unknown command: " + JSON.stringify(command));
  }

  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h" },
      vault: { type: "string" },
      cache: { type: "string" },
      "exclude-folder": { type: "string", multiple: true },
      "exclude-file": { type: "string", multiple: true },
      budget: { type: "string" },
      limit: { type: "string" },
      mandatory: { type: "string", multiple: true },
      "project-rule": { type: "string", multiple: true },
      "source-priority": { type: "string", multiple: true },
      context: { type: "string" },
      "link-depth": { type: "string" },
      "linked-limit": { type: "string" },
      "chunk-chars": { type: "string" },
      since: { type: "string" },
      full: { type: "boolean" },
      "no-links": { type: "boolean" },
      "keep-duplicates": { type: "boolean" },
      mode: { type: "string" },
      "model-dir": { type: "string" },
      "embedding-exclude-folder": { type: "string", multiple: true },
      "embedding-exclude-file": { type: "string", multiple: true },
      "embedding-max-sections": { type: "string" },
      "embedding-memory-mib": { type: "string" },
      "embedding-input-chars": { type: "string" },
      "embedding-batch-size": { type: "string" },
      "embedding-threads": { type: "string" },
    },
  });
  if (values.help) {
    process.stdout.write(help);
    return;
  }

  const modelDirectory = values["model-dir"] ?? join(homedir(), ".contextforge", "models", "bge-small-en-v1.5");
  if (setupModel) {
    if (positionals.length !== 1 || positionals[0] !== "download" ||
      Object.keys(values).some((flag) => flag !== "model-dir")) {
      throw new Error("Usage: contextforge model download [--model-dir <path>]");
    }
    process.stdout.write(JSON.stringify(await downloadBgeModel(modelDirectory), null, 2) + "\n");
    return;
  }
  const mode = values.mode ?? "keyword";
  if (mode !== "keyword" && mode !== "semantic" && mode !== "hybrid") {
    throw new Error("--mode must be keyword, semantic or hybrid");
  }
  for (const flag of Object.keys(values)) {
    if ((flag === "since" || flag === "full") && command !== "export") throw new Error("--" + flag + " requires export");
    if (flag === "model-dir" || flag.startsWith("embedding-")) {
      if (inspection || mode === "keyword") throw new Error("--" + flag + " requires semantic or hybrid mode");
      continue;
    }
    const exclusion = flag === "exclude-folder" || flag === "exclude-file";
    const forIndex = flag === "cache" || flag === "chunk-chars" || flag === "mode";
    if (flag === "vault" || exclusion || retrieval || (!inspection && forIndex)) continue;
    throw new Error("--" + flag + " is unavailable for " + command);
  }
  const vault = values.vault ?? ".";
  const exclusions = { excludeFolders: values["exclude-folder"], excludeFiles: values["exclude-file"] };
  if (inspection) {
    if (positionals.length !== 1) throw new Error("inspect requires one root-relative Markdown path");
    process.stdout.write(await readSourceNote(vault, positionals[0], exclusions));
    return;
  }
  if (!retrieval && positionals.length > 0) throw new Error(command + " takes no positional arguments");

  const query = positionals.join(" ");
  const mandatoryNotes = values.mandatory ?? [];
  const projectRules = values["project-rule"] ?? [];
  if (retrieval && !query.trim() && mandatoryNotes.length === 0 && projectRules.length === 0) {
    throw new Error(command + " requires a query, a mandatory note, or a project rule");
  }
  const contextMode = values.context ?? "balanced";
  if (contextMode !== "efficiency" && contextMode !== "balanced" && contextMode !== "thorough") {
    throw new Error("--context must be efficiency, balanced or thorough");
  }
  const preset = contextModes[contextMode as ContextMode];
  const tokenBudget = size(values.budget, "--budget") ?? (command === "export" ? preset.budget : undefined);
  const maxSections = size(values.limit, "--limit");
  const maxLinkDepth = size(values["link-depth"], "--link-depth");
  if (maxLinkDepth !== undefined && maxLinkDepth > 3) throw new Error("--link-depth cannot exceed 3");
  const maxLinkedSections = size(values["linked-limit"], "--linked-limit");
  const sourcePriorities = (values["source-priority"] ?? []).map((rule) => {
    const match = /^(.+)=(-?[0-3](?:\.\d+)?)$/.exec(rule);
    if (!match || Math.abs(Number(match[2])) > 3) throw new Error("Expected --source-priority <glob=weight> with weight from -3 to 3");
    return { pattern: match[1], weight: Number(match[2]) };
  });

  const root = await realpath(vault);
  const cacheDirectory = values.cache ??
    join(homedir(), ".contextforge", "indexes", createHash("sha256").update(root).digest("hex"));
  const indexed = await indexMarkdown(root, {
    cacheDirectory,
    ...exclusions,
    maxChunkChars: size(values["chunk-chars"], "--chunk-chars"),
  });
  const encoder = mode === "keyword" ? undefined :
    createBgeEncoder(modelDirectory, size(values["embedding-threads"], "--embedding-threads"));
  try {
    const semantic = encoder && await buildSemanticIndex(indexed, encoder, {
      cacheDirectory,
      excludeFolders: values["embedding-exclude-folder"],
      excludeFiles: values["embedding-exclude-file"],
      maxSections: size(values["embedding-max-sections"], "--embedding-max-sections"),
      maxVectorMiB: size(values["embedding-memory-mib"], "--embedding-memory-mib"),
      maxInputChars: size(values["embedding-input-chars"], "--embedding-input-chars"),
      batchSize: size(values["embedding-batch-size"], "--embedding-batch-size"),
    });
    const modeReport = { mode, ...(semantic ? { embeddings: semantic.stats } : {}) };
    if (!retrieval) {
      let sections = 0;
      let bytes = 0;
      for (const file of indexed.files) {
        sections += file.sections.length;
        for (const section of file.sections) bytes += Buffer.byteLength(section.text);
      }
      process.stdout.write(JSON.stringify({
        sourceRoot: indexed.sourceRoot, cacheDirectory, files: indexed.files.length, sections, bytes, ...indexed.stats, ...modeReport,
      }, null, 2) + "\n");
      return;
    }

    const ranking: SemanticRanking | undefined = semantic && mode !== "keyword"
      ? { mode, similarities: await semantic.similarities(query) } : undefined;
    const result = createRetrievalIndex(indexed.files).search(query, {
      tokenBudget, maxSections, mandatoryNotes, projectRules, contextMode, sourcePriorities,
      maxLinkDepth, maxLinkedSections, includeLinked: !values["no-links"], deduplicate: !values["keep-duplicates"],
    }, ranking);
    const { selected, excluded, missingMandatoryNotes, budget, warnings, expansion } = result;
    const report = { excluded, missingMandatoryNotes, budget, warnings, expansion, ...modeReport };

    if (command === "search") {
      process.stdout.write(JSON.stringify({ selected, ...report }, null, 2) + "\n");
    } else {
      const previous = values.since !== undefined && !values.full ? await loadManifest(values.since) : undefined;
      const { context, ...receipt } = incrementalExport(result, root, previous);
      process.stdout.write(context);
      process.stderr.write(JSON.stringify({
        selected: selected.map(({ section: { sourcePath, startLine, endLine, startColumn, endColumn }, ...entry }) =>
          ({ sourcePath, startLine, endLine, startColumn, endColumn, ...entry })),
        ...report, manifest: receipt.manifest, added: receipt.added, removed: receipt.removed,
        export: { mode: receipt.mode, reset: receipt.reset, tokens: receipt.tokens },
      }) + "\n");
    }
    if (budget.overflow > 0 || missingMandatoryNotes.length > 0) process.exitCode = 2;
  } finally {
    await encoder?.dispose();
  }
}

main().catch((error: unknown) => {
  process.stderr.write("ContextForge: " + (error instanceof Error ? error.message : String(error)) + "\n");
  process.exitCode = 1;
});

import type { ConflictWarning, RankedSection, RetrievalResult, SectionLocation } from "@contextforge/engine";
import type { RetrievalMode, Settings } from "./settings.js";

export interface Plan {
  query: string;
  budget: number;
  preset: Settings["context"];
  mode: RetrievalMode;
}
export interface WorkspaceStatus {
  notes: number;
  chunks: number;
  reused: number;
  parsed: number;
  cacheBytes: number;
}
export interface SearchResult {
  status: WorkspaceStatus;
  selected: RankedSection[];
  warnings: ConflictWarning[];
  budget: RetrievalResult["budget"];
  context: string;
  originalTokens: number;
  missingRequired: number;
  warningLimitReached: boolean;
  signals: string[];
  omitted: number;
}

export interface CommandMap {
  refresh: { payload: undefined; result: WorkspaceStatus };
  search: { payload: Plan; result: SearchResult };
  citation: { payload: SectionLocation; result: boolean };
  installModel: { payload: undefined; result: boolean };
  modelStatus: { payload: undefined; result: boolean };
  clearCache: { payload: "embeddings" | "all"; result: WorkspaceStatus | null };
  mcpConfig: { payload: undefined; result: string };
}
export type Command = keyof CommandMap;
export type Request = { [K in Command]: { id: number; command: K; payload: CommandMap[K]["payload"]; settings: Settings } }[Command];
export type Response = { id: number; result: CommandMap[Command]["result"] } | { id: number; error: string };

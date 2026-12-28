import { invokeCommand } from "./ipc";
import type { WikiReviewBatch } from "./wiki.service";

export type AiTask = "organize" | "wiki" | "index" | "ask";
export type SearchMode = "auto" | "raw";
export type SearchState = "wiki" | "raw" | "noWiki" | "noEvidence";

export interface AiBudget {
  singleMicros: number;
  dailyMicros: number;
  monthlyMicros: number;
}

export interface AiSettings {
  enabled: boolean;
  folders: string[];
  exclusions: string[];
  tasks: AiTask[];
  budget: AiBudget;
}

export interface AiStatus {
  settings: AiSettings;
  settingsRevision: string;
  credentialConfigured: boolean;
  usage: {
    todayMicros: number;
    monthMicros: number;
    reservedMicros: number;
    unknownMicros: number;
  };
}

export interface AiEvidence {
  id: string;
  kind: "wiki" | "note";
  relativePath: string;
  wikiRoot: string | null;
  wikiDocument: string | null;
  title: string;
  revision: string;
  lineStart: number;
  lineEnd: number;
  excerpt: string;
}

export interface AiConversation {
  id: string;
  question: string;
  answer: string;
  evidence: AiEvidence[];
}

export interface AiCoverage {
  truncated: boolean;
  fragments: number;
  semanticFragments: number;
}

export interface AiSearchResult extends AiCoverage {
  state: SearchState;
  evidence: AiEvidence[];
}

export interface AiAnswer extends AiCoverage {
  state: SearchState;
  turn: AiConversation | null;
}

export interface AiIndexPlan {
  revision: string;
  paths: string[];
  fragments: number;
  indexed: number;
  pending: number;
  truncated: boolean;
}

export interface OrganizeReview {
  id: string;
  relativePath: string;
  summary: string;
  before: string;
  after: string;
  reviewRevision: string;
}

export interface OrganizeRecord {
  id: string;
  relativePath: string;
  summary: string;
  state: string;
  createdAt: string;
  beforeRevision: string;
  afterRevision: string;
}

export interface BriefSource {
  path: string;
  revision: string;
  excerpt: string;
  lastLine: number;
  partial: boolean;
}
export interface BriefPlan {
  revision: string;
  sources: BriefSource[];
}
export interface BriefFinding {
  category: "记录事实" | "待验证推测" | "后续行动";
  text: string;
  sources: number[];
}
export const aiService = {
  briefPlan: (workspaceId: string, paths: string[]) =>
    invokeCommand<BriefPlan>("ai_brief_plan", { workspaceId, paths }),
  briefGenerate: (
    workspaceId: string,
    paths: string[],
    expectedRevision: string,
    operationId: string,
  ) =>
    invokeCommand<BriefFinding[]>("ai_brief_generate", {
      workspaceId,
      paths,
      expectedRevision,
      operationId,
    }),
  status: (workspaceId: string) => invokeCommand<AiStatus>("ai_status", { workspaceId }),
  saveSettings: (workspaceId: string, settings: AiSettings) =>
    invokeCommand<AiStatus>("ai_save_settings", { workspaceId, settings }),
  pickScopeFolder: (workspaceId: string) =>
    invokeCommand<string | null>("ai_pick_scope_folder", { workspaceId }),
  setKey: (key: string) => invokeCommand<void>("ai_set_key", { key }),
  deleteKey: () => invokeCommand<void>("ai_delete_key"),
  cancel: (workspaceId: string, operationId: string) =>
    invokeCommand<void>("ai_cancel", { workspaceId, operationId }),
  search: (workspaceId: string, question: string, mode: SearchMode) =>
    invokeCommand<AiSearchResult>("ai_search_local", { workspaceId, question, mode }),
  answer: (
    workspaceId: string,
    operationId: string,
    question: string,
    mode: SearchMode,
    semantic: boolean,
  ) => invokeCommand<AiAnswer>("ai_answer", { workspaceId, operationId, question, mode, semantic }),
  validateEvidence: (workspaceId: string, evidence: AiEvidence) =>
    invokeCommand<void>("ai_validate_evidence", { workspaceId, evidence }),
  history: (workspaceId: string) => invokeCommand<AiConversation[]>("ai_history", { workspaceId }),
  indexPlan: (workspaceId: string) => invokeCommand<AiIndexPlan>("ai_index_plan", { workspaceId }),
  rebuildIndex: (workspaceId: string, operationId: string, expectedRevision: string) =>
    invokeCommand<number>("ai_index_rebuild", { workspaceId, operationId, expectedRevision }),
  clearLocal: (
    workspaceId: string,
    selection: { index: boolean; conversations: boolean; organizeHistory: boolean },
  ) => invokeCommand<void>("ai_clear_local", { workspaceId, ...selection, confirm: true }),
  organize: (workspaceId: string, relativePath: string, operationId: string) =>
    invokeCommand<OrganizeReview>("ai_organize_preview", {
      workspaceId,
      relativePath,
      operationId,
    }),
  organizeHistory: (workspaceId: string) =>
    invokeCommand<OrganizeRecord[]>("ai_organize_history", { workspaceId }),
  resumeOrganize: (workspaceId: string, id: string) =>
    invokeCommand<OrganizeReview>("ai_organize_resume", { workspaceId, id }),
  applyOrganize: (workspaceId: string, review: OrganizeReview) =>
    invokeCommand<OrganizeRecord>("ai_organize_apply", {
      workspaceId,
      id: review.id,
      reviewRevision: review.reviewRevision,
      confirm: true,
    }),
  discardOrganize: (workspaceId: string, review: OrganizeReview) =>
    invokeCommand<void>("ai_organize_discard", {
      workspaceId,
      id: review.id,
      reviewRevision: review.reviewRevision,
    }),
  previewUndo: (workspaceId: string, id: string) =>
    invokeCommand<OrganizeReview>("ai_organize_undo_preview", { workspaceId, id }),
  undoOrganize: (workspaceId: string, review: OrganizeReview) =>
    invokeCommand<OrganizeRecord>("ai_organize_undo", {
      workspaceId,
      id: review.id,
      reviewRevision: review.reviewRevision,
      confirm: true,
    }),
  wikiPreview: (workspaceId: string, sourceRoot: string, operationId: string) =>
    invokeCommand<WikiReviewBatch>("ai_wiki_preview", { workspaceId, sourceRoot, operationId }),
};

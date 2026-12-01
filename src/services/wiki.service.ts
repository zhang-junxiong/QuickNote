import { invokeCommand } from "./ipc";

export type WikiStatus =
  "fresh" | "stale" | "source_missing" | "conflict" | "unknown" | "unpublished";

export interface WikiScopeRules {
  recursive: boolean;
  exclusions: string[];
}

export interface WikiSummary {
  wikiId: string;
  sourceRootRelative: string;
  scopeRules: WikiScopeRules;
  published: boolean;
  status: WikiStatus;
}

export interface WikiSource {
  kind: "note" | "child_summary";
  relativePath: string;
  sourceRevision: string;
  anchor?: string | null;
  childWikiId?: string | null;
  available: boolean;
}

export interface WikiDocumentSummary {
  relativePath: string;
  title: string;
  managed: boolean;
  status: WikiStatus;
  sources: WikiSource[];
}

export interface WikiDocument extends WikiDocumentSummary {
  content: string;
  revision: string;
}

export interface WikiReviewEntry {
  relativePath: string;
  before: string | null;
  after: string | null;
  conflict: boolean;
  reason: string | null;
}

export interface WikiReviewBatch {
  batchId: string;
  sourceRootRelative: string;
  reviewRevision: string;
  entries: WikiReviewEntry[];
  operation: string;
}

export interface WikiReviewDecision {
  relativePath: string;
  action: "accept" | "reject" | "keep" | "replace" | "edit";
  content?: string;
}

export interface WikiRelease {
  releaseId: string;
  parentReleaseId: string | null;
  publishedAt: string;
  targetRevisions: Record<string, string | null>;
}

export interface WikiKey {
  workspaceId: string;
  sourceRoot: string;
}

export const wikiService = {
  list: (workspaceId: string) => invokeCommand<WikiSummary[]>("wiki_list", { workspaceId }),
  folders: (workspaceId: string) => invokeCommand<string[]>("wiki_folders", { workspaceId }),
  configure: (key: WikiKey, scopeRules: WikiScopeRules) =>
    invokeCommand<WikiSummary>("wiki_configure", { ...key, scopeRules }),
  documents: (key: WikiKey, query = "") =>
    invokeCommand<WikiDocumentSummary[]>("wiki_documents", { ...key, query }),
  read: (key: WikiKey, relativePath: string) =>
    invokeCommand<WikiDocument>("wiki_read", { ...key, relativePath }),
  save: (
    key: WikiKey,
    relativePath: string,
    content: string,
    expectedRevision: string,
    expectedWorkspaceRoot: string,
  ) =>
    invokeCommand<WikiDocument>("wiki_save", {
      ...key,
      relativePath,
      content,
      expectedRevision,
      expectedWorkspaceRoot,
    }),
  preview: (key: WikiKey) => invokeCommand<WikiReviewBatch>("wiki_preview", { ...key }),
  previewRestore: (key: WikiKey, releaseId: string) =>
    invokeCommand<WikiReviewBatch>("wiki_preview_restore", { ...key, releaseId }),
  publish: (key: WikiKey, batch: WikiReviewBatch, decisions: WikiReviewDecision[]) =>
    invokeCommand<unknown>("wiki_publish", {
      ...key,
      batchId: batch.batchId,
      expectedReviewRevision: batch.reviewRevision,
      decisions,
    }),
  discard: (workspaceId: string, batchId: string) =>
    invokeCommand<void>("wiki_discard", { workspaceId, batchId }),
  history: (key: WikiKey) => invokeCommand<WikiRelease[]>("wiki_history", { ...key }),
  recover: (key: WikiKey) => invokeCommand<boolean>("wiki_recover", { ...key }),
};

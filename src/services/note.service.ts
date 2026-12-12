import { invokeCommand } from "./ipc";
import type {
  CreateNoteInput,
  NoteDocument,
  NoteStat,
  NoteSummary,
  RecoveryDraft,
  TrashItem,
  WriteNoteInput,
} from "@/types/api";

interface DuplicateNoteInput {
  workspaceId: string;
  expectedWorkspaceRoot: string;
  sourceRelativePath: string;
  targetParent: string;
  title: string;
  content: string;
}

export interface MoveNotePlan {
  expectedWorkspaceRoot: string;
  expectedRevision: string;
  content: string;
  rewriteExtensionlessSelfLinks?: boolean;
  expectedRecovery?: Pick<RecoveryDraft, "content" | "baseRevision">;
}

export interface LinkTargetRequest {
  workspaceId: string;
  expectedWorkspaceRoot: string;
  relativePath: string;
  inferMarkdownExtension: boolean;
}

export interface LinkTargetPreview {
  relativePath: string;
  parentIdentity: string;
}

/**
 * 所有笔记命令都可以携带 `workspaceId`。
 * 传入时操作该工作区；省略时使用当前工作区（兼容旧调用与旧测试）。
 */
export const noteService = {
  openReader: (relativePath: string, workspaceId: string, expectedWorkspaceRoot: string) =>
    invokeCommand<void>("note_open_reader", { relativePath, workspaceId, expectedWorkspaceRoot }),
  reveal: (relativePath: string, workspaceId: string, expectedWorkspaceRoot: string) =>
    invokeCommand<void>("note_reveal", { relativePath, workspaceId, expectedWorkspaceRoot }),
  list: (workspaceId?: string | null) =>
    invokeCommand<NoteSummary[]>("note_list", { workspaceId: workspaceId ?? null }),
  previewPrefix: (relativePath: string, workspaceId: string, expectedWorkspaceRoot: string) =>
    invokeCommand<string>("note_preview_prefix", {
      relativePath,
      workspaceId,
      expectedWorkspaceRoot,
    }),
  read: (relativePath: string, workspaceId?: string | null, options?: { viaWiki: true }) =>
    invokeCommand<NoteDocument>("note_read", {
      relativePath,
      workspaceId: workspaceId ?? null,
      ...(options?.viaWiki ? { viaWiki: true } : {}),
    }),
  create: (
    input: CreateNoteInput,
    workspaceId?: string | null,
    expectedWorkspaceRoot?: string | null,
  ) =>
    invokeCommand<NoteDocument>("note_create", {
      parentRelativePath: input.parentRelativePath ?? null,
      title: input.title,
      content: input.content,
      workspaceId: workspaceId ?? null,
      ...(expectedWorkspaceRoot ? { expectedWorkspaceRoot } : {}),
    }),
  duplicate: (input: DuplicateNoteInput) =>
    invokeCommand<NoteDocument>("note_duplicate", { input }),
  prepareLinkTarget: (input: LinkTargetRequest) =>
    invokeCommand<LinkTargetPreview>("note_prepare_link_target", { input }),
  createLinkTarget: (input: LinkTargetRequest, preview: LinkTargetPreview) =>
    invokeCommand<NoteDocument>("note_create_link_target", { input, preview }),
  write: (input: WriteNoteInput, workspaceId?: string | null) =>
    invokeCommand<NoteDocument>("note_write", {
      relativePath: input.relativePath,
      content: input.content,
      expectedRevision: input.expectedRevision,
      workspaceId: workspaceId ?? null,
      expectedWorkspaceRoot: input.expectedWorkspaceRoot ?? null,
    }),
  rename: (relativePath: string, newName: string, workspaceId?: string | null) =>
    invokeCommand<NoteDocument>("note_rename", {
      relativePath,
      newName,
      workspaceId: workspaceId ?? null,
    }),
  move: (
    relativePath: string,
    newParentRelativePath: string,
    workspaceId?: string | null,
    plan?: MoveNotePlan,
  ) =>
    invokeCommand<NoteDocument>("note_move", {
      relativePath,
      newParentRelativePath,
      workspaceId: workspaceId ?? null,
      ...(plan ? { plan } : {}),
    }),
  trash: (
    relativePath: string,
    workspaceId?: string | null,
    expectedWorkspaceRoot?: string,
    expectedRevision?: string,
  ) =>
    invokeCommand<TrashItem>("note_trash", {
      relativePath,
      workspaceId: workspaceId ?? null,
      ...(expectedWorkspaceRoot ? { expectedWorkspaceRoot, expectedRevision } : {}),
    }),
  restore: (trashId: string, workspaceId?: string | null) =>
    invokeCommand<NoteDocument>("note_restore", { trashId, workspaceId: workspaceId ?? null }),
  emptyTrash: (trashIds: string[], workspaceId: string, expectedWorkspaceRoot: string) =>
    invokeCommand<number>("trash_empty", { trashIds, workspaceId, expectedWorkspaceRoot }),
  listTrash: (workspaceId?: string | null) =>
    invokeCommand<TrashItem[]>("trash_list", { workspaceId: workspaceId ?? null }),
  stat: (relativePath: string, workspaceId?: string | null) =>
    invokeCommand<NoteStat>("note_stat", { relativePath, workspaceId: workspaceId ?? null }),
  markOpened: (relativePath: string, workspaceId?: string | null) =>
    invokeCommand<void>("note_mark_opened", { relativePath, workspaceId: workspaceId ?? null }),
  setPinned: (relativePath: string, pinned: boolean, workspaceId?: string | null) =>
    invokeCommand<void>("note_set_pinned", {
      relativePath,
      pinned,
      workspaceId: workspaceId ?? null,
    }),
};

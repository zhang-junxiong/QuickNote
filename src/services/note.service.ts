import { invokeCommand } from "./ipc";
import type { CreateNoteInput, NoteDocument, NoteSummary, WriteNoteInput } from "@/types/api";

export const noteService = {
  list: () => invokeCommand<NoteSummary[]>("note_list"),
  read: (relativePath: string) => invokeCommand<NoteDocument>("note_read", { relativePath }),

  // 以下命令在 M1 只建立契约，当前后端返回 NOT_IMPLEMENTED。
  create: (input: CreateNoteInput) =>
    invokeCommand<NoteDocument>("note_create", {
      parentRelativePath: input.parentRelativePath ?? null,
      title: input.title,
      content: input.content,
    }),
  write: (input: WriteNoteInput) =>
    invokeCommand<NoteDocument>("note_write", {
      relativePath: input.relativePath,
      content: input.content,
      expectedRevision: input.expectedRevision,
    }),
  rename: (relativePath: string, newName: string) =>
    invokeCommand<NoteDocument>("note_rename", { relativePath, newName }),
  move: (relativePath: string, newParentRelativePath: string) =>
    invokeCommand<NoteDocument>("note_move", { relativePath, newParentRelativePath }),
  trash: (relativePath: string) => invokeCommand<void>("note_trash", { relativePath }),
  restore: (trashId: string) => invokeCommand<NoteDocument>("note_restore", { trashId }),
};

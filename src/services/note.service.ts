import { invokeCommand } from "./ipc";
import type {
  CreateNoteInput,
  NoteDocument,
  NoteStat,
  NoteSummary,
  TrashItem,
  WriteNoteInput,
} from "@/types/api";

export const noteService = {
  list: () => invokeCommand<NoteSummary[]>("note_list"),
  read: (relativePath: string) => invokeCommand<NoteDocument>("note_read", { relativePath }),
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
  trash: (relativePath: string) => invokeCommand<TrashItem>("note_trash", { relativePath }),
  restore: (trashId: string) => invokeCommand<NoteDocument>("note_restore", { trashId }),
  listTrash: () => invokeCommand<TrashItem[]>("trash_list"),
  stat: (relativePath: string) => invokeCommand<NoteStat>("note_stat", { relativePath }),
  markOpened: (relativePath: string) => invokeCommand<void>("note_mark_opened", { relativePath }),
  setPinned: (relativePath: string, pinned: boolean) =>
    invokeCommand<void>("note_set_pinned", { relativePath, pinned }),
};

import { invokeCommand } from "@/services/ipc";
import type { NoteDocument } from "@/types/api";
import { organizeLinks } from "@/features/editor/markdown/rebase-note-links";

export type OrganizationMode = "rename" | "move" | "folder" | "moveFolder" | "links";
export interface OrganizeRequest {
  mode: OrganizationMode;
  paths: string[];
  target?: string;
}
export interface MovePath {
  from: string;
  to: string;
}
export interface OrganizeSnapshot {
  token: string;
  notes: (NoteDocument & { diskContent?: string })[];
  files: string[];
  folders: string[];
}
export interface OrganizePlan {
  token: string;
  moves: MovePath[];
  folder: boolean;
  edits: { from: string; content: string }[];
  buffers?: { from: string; content: string }[];
}
export interface OrganizationScope {
  workspaceId: string;
  expectedWorkspaceRoot: string;
}
export const readOrganization = (scope: OrganizationScope) =>
  invokeCommand<OrganizeSnapshot>("note_organize_snapshot", { ...scope });
export const applyOrganization = (scope: OrganizationScope, plan: OrganizePlan) =>
  invokeCommand<NoteDocument[]>("note_organize_apply", { ...scope, plan });

const parent = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const name = (path: string) => path.split("/").at(-1)!;
const join = (dir: string, filename: string) => [dir, filename].filter(Boolean).join("/");

export function mappedPath(path: string, moves: MovePath[], folder: boolean) {
  for (const move of moves) {
    const lower = path.toLowerCase(),
      source = move.from.toLowerCase();
    if (source === lower || (folder && lower.startsWith(source + "/")))
      return move.to + path.slice(move.from.length);
  }
  return path;
}

function catalog(snapshot: OrganizeSnapshot, remap?: (p: string) => string) {
  const notes = new Map(snapshot.notes.map((n) => [n.relativePath.toLowerCase(), n.relativePath]));

  return (path: string, infer: boolean) => {
    const lower = path.toLowerCase();
    if (!infer) return notes.get(lower);
    const candidates = [notes.get(lower + ".md"), notes.get(lower + ".markdown")].filter(Boolean);
    if (candidates.length > 1 && remap && candidates.some((p) => p && remap(p) !== p))
      throw new Error("无法唯一确认省略扩展名的链接，请先写明扩展名：" + path);
    return candidates.length === 1 ? candidates[0] : undefined;
  };
}

export function incomingNotes(snapshot: OrganizeSnapshot, path: string) {
  const resolveNote = catalog(snapshot);
  return snapshot.notes
    .filter((note) => {
      if (note.relativePath.toLowerCase() === path.toLowerCase()) return false;
      let linked = false;
      organizeLinks(note.content, note.relativePath, note.relativePath, {
        resolveNote,
        remap: (value) => value,
        reference: (target) => {
          linked ||= target.toLowerCase() === path.toLowerCase();
        },
      });
      return linked;
    })
    .map((note) => note.relativePath);
}

export function planOrganization(
  snapshot: OrganizeSnapshot,
  request: OrganizeRequest,
  target: string,
) {
  const folder = request.mode === "folder" || request.mode === "moveFolder";
  const moving = request.mode === "move" || request.mode === "moveFolder";
  if (
    folder &&
    moving &&
    request.paths.some(
      (from) =>
        target.toLowerCase() === from.toLowerCase() ||
        target.toLowerCase().startsWith(from.toLowerCase() + "/"),
    )
  )
    throw new Error("不能把文件夹移入自身或它的子目录");
  if (
    !moving &&
    (!target.trim() ||
      target.trim() !== target ||
      /[\\/:*?"<>|\p{Cc}]/u.test(target) ||
      target.startsWith(".") ||
      /[. ]$/.test(target))
  )
    throw new Error("请输入有效名称");
  if (moving && target && !snapshot.folders.includes(target)) throw new Error("请选择已有目标目录");
  const moves = request.paths
    .map((from) => {
      const extension = name(from).match(/\.(?:markdown|md)$/i)?.[0] ?? "";
      const to = moving
        ? join(target, name(from))
        : join(
            parent(from),
            folder || /\.(md|markdown)$/i.test(target) ? target : target + extension,
          );
      return { from, to };
    })
    .filter((m) => m.from !== m.to);
  if (!moves.length) throw new Error("目标位置与原位置相同");
  const occupied = new Set([...snapshot.files, ...snapshot.folders].map((p) => p.toLowerCase()));
  for (const { from, to } of moves) {
    if (!(folder ? snapshot.folders : snapshot.notes.map((n) => n.relativePath)).includes(from))
      throw new Error("原位置已变更，请重新打开");
    if (occupied.has(to.toLowerCase())) throw new Error("目标已存在：" + to);
    occupied.add(to.toLowerCase());
  }
  const remap = (path: string) => mappedPath(path, moves, folder);
  const resolveNote = catalog(snapshot, remap);
  const edits = snapshot.notes.flatMap((note) => {
    const content = organizeLinks(note.content, note.relativePath, remap(note.relativePath), {
      remap,
      resolveNote,
    });
    return content !== note.content ||
      (remap(note.relativePath) !== note.relativePath && note.diskContent !== undefined)
      ? [{ from: note.relativePath, content }]
      : [];
  });
  const affected = new Set(edits.map((e) => e.from));
  const buffers = snapshot.notes
    .filter(
      (n) =>
        n.diskContent !== undefined &&
        (affected.has(n.relativePath) || remap(n.relativePath) !== n.relativePath),
    )
    .map((n) => ({ from: n.relativePath, content: n.content }));
  return { token: snapshot.token, folder, moves, edits, buffers };
}

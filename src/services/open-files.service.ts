import { invokeCommand } from "./ipc";
import type {
  AssetInfo,
  ExternalDocument,
  ExternalLinkResult,
  ExternalOpenResult,
  ExternalReadingAction,
  ImportExternalResult,
  ImportPreview,
  NoteDocument,
  ReadingTarget,
  WorkspaceOpenRequest,
  WorkspaceRelativeLinkPreview,
  WorkspaceRelativeLinkResult,
} from "@/types/api";

/** 工作区外 Markdown 的独立会话：独立窗口、独立保存，不进入工作区索引与同步。 */
export const externalService = {
  takePending: () => invokeCommand<string[]>("open_files_take"),
  takeNoteLinks: () => invokeCommand<WorkspaceOpenRequest[]>("open_note_links_take"),
  open: (path: string) => invokeCommand<ExternalOpenResult>("external_open", { path }),
  openLink: (id: string, href: string, originPoint: string) =>
    invokeCommand<ExternalLinkResult>("external_open_link", { id, href, originPoint }),
  prepareWorkspaceLink: (
    workspaceId: string,
    expectedWorkspaceRoot: string,
    sourcePath: string,
    href: string,
  ) =>
    invokeCommand<WorkspaceRelativeLinkPreview>("workspace_prepare_relative_link", {
      workspaceId,
      expectedWorkspaceRoot,
      sourcePath,
      href,
    }),
  confirmWorkspaceLink: (token: string, originPoint: string) =>
    invokeCommand<WorkspaceRelativeLinkResult>("workspace_confirm_relative_link", {
      token,
      originPoint,
    }),
  takeReadingActions: (id: string) =>
    invokeCommand<ExternalReadingAction[]>("external_take_reading_actions", { id }),
  traverseReading: (
    id: string | null,
    target: ReadingTarget,
    originPoint: string,
    direction: "back" | "forward",
  ) => invokeCommand<boolean>("external_traverse_reading", { id, target, originPoint, direction }),
  openAttachment: (id: string, href: string) =>
    invokeCommand<void>("external_open_attachment", { id, href }),
  pickAttachment: (id: string) =>
    invokeCommand<{ href: string; label: string } | null>("external_pick_attachment", { id }),
  takeAnchor: (id: string) => invokeCommand<string | null>("external_take_anchor", { id }),
  pickImages: (id: string) => invokeCommand<string | null>("external_pick_images", { id }),
  preparePastedImage: (id: string) =>
    invokeCommand<string>("external_prepare_pasted_image", { id }),
  finishImagePick: (id: string, ticket: string, action: "import" | "commit" | "discard") =>
    invokeCommand<AssetInfo[]>("external_finish_image_pick", { id, ticket, action }),
  read: (id: string) => invokeCommand<ExternalDocument>("external_read", { id }),
  write: (id: string, content: string, expectedRevision: string) =>
    invokeCommand<ExternalDocument>("external_write", { id, content, expectedRevision }),
  close: (id: string) => invokeCommand<void>("external_close", { id }),
  closeWindow: (id: string) => invokeCommand<void>("external_close_window", { id }),
  /** 导入前预览目标目录、重名处理与附件变化，不写入任何文件。 */
  previewImport: (
    id: string,
    workspaceId: string,
    parentRelativePath?: string | null,
  ): Promise<ImportPreview> =>
    invokeCommand<ImportPreview>("external_import_preview", {
      id,
      workspaceId,
      parentRelativePath: parentRelativePath ?? null,
    }),
  importTo: (
    id: string,
    workspaceId: string,
    parentRelativePath: string | null,
    previewToken: string,
  ): Promise<ImportExternalResult> =>
    invokeCommand<ImportExternalResult>("external_import", {
      id,
      workspaceId,
      parentRelativePath,
      previewToken,
    }),
};

export type { NoteDocument };

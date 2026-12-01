import { invokeCommand } from "./ipc";
import type { AssetInfo } from "@/types/api";

export const assetService = {
  pickImages: (workspaceId: string, expectedWorkspaceRoot: string) =>
    invokeCommand<string | null>("asset_pick_images", { workspaceId, expectedWorkspaceRoot }),
  finishImagePick: (ticket: string, action: "import" | "commit" | "discard") =>
    invokeCommand<AssetInfo[]>("asset_finish_image_pick", { ticket, action }),
  importFile: (path: string, workspaceId?: string | null, expectedWorkspaceRoot?: string | null) =>
    invokeCommand<AssetInfo>("asset_import_file", {
      path,
      workspaceId: workspaceId ?? null,
      expectedWorkspaceRoot: expectedWorkspaceRoot ?? null,
    }),
  saveClipboardImage: (workspaceId?: string | null, expectedWorkspaceRoot?: string | null) =>
    invokeCommand<AssetInfo>("asset_save_clipboard_image", {
      workspaceId: workspaceId ?? null,
      expectedWorkspaceRoot: expectedWorkspaceRoot ?? null,
    }),
  stat: (relativePath: string, workspaceId?: string | null) =>
    invokeCommand<AssetInfo>("asset_stat", { relativePath, workspaceId: workspaceId ?? null }),
};

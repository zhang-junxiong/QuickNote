import { invokeCommand } from "./ipc";
import type { AssetInfo } from "@/types/api";

export const assetService = {
  importFile: (path: string) => invokeCommand<AssetInfo>("asset_import_file", { path }),
  saveClipboardImage: () => invokeCommand<AssetInfo>("asset_save_clipboard_image"),
  stat: (relativePath: string) => invokeCommand<AssetInfo>("asset_stat", { relativePath }),
};

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export interface WorkspaceInfo {
  path: string;
  reused: boolean;
}

export interface AssetInfo {
  relative_path: string;
  markdown: string;
  absolute_path: string;
  bytes: number;
}

export interface AssetStat {
  relative_path: string;
  bytes: number;
  width: number;
  height: number;
}

export class PocError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(cmd, args);
  } catch (raw) {
    const err = raw as { code?: string; message?: string } | string;
    if (typeof err === "string") throw new PocError("UNKNOWN", err);
    throw new PocError(err.code ?? "UNKNOWN", err.message ?? JSON.stringify(raw));
  }
}

export const api = {
  initWorkspace: () => call<WorkspaceInfo>("spike_workspace_init"),
  artifactWrite: (name: string, content: string) =>
    call<string>("spike_artifact_write", { name, content }),
  saveClipboardImage: () => call<AssetInfo>("asset_save_clipboard_image"),
  importFile: (path: string) => call<AssetInfo>("asset_import_file", { path }),
  assetStat: (relPath: string) => call<AssetStat>("asset_stat", { relPath }),
  listAssets: () => call<string[]>("asset_list"),
  setZoom: (factor: number) => call<void>("set_zoom", { factor }),
  onFileDrop: (handler: (paths: string[]) => void): Promise<UnlistenFn> =>
    listen<string[]>("file-drop", (event) => handler(event.payload)),
  envInfo: () =>
    call<{ os: string; arch: string; tauri: string; exe: string }>("spike_env_info"),
};

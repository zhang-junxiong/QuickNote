import { invoke } from "@tauri-apps/api/core";

export interface AppErrorShape {
  code: string;
  message: string;
}

export interface NoteDoc {
  path: string;
  content: string;
  hash: string;
  mtime_ms: number;
}

export interface AssetInfo {
  relative_path: string;
  markdown: string;
  absolute_path: string;
}

export interface WorkspaceInfo {
  path: string;
  reused: boolean;
}

export class SpikeError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(cmd, args);
  } catch (raw) {
    const err = raw as Partial<AppErrorShape> | string;
    if (typeof err === "string") {
      throw new SpikeError("UNKNOWN", err);
    }
    throw new SpikeError(err.code ?? "UNKNOWN", err.message ?? JSON.stringify(raw));
  }
}

export const api = {
  echo: (text: string) => call<{ message: string; timestamp_ms: number }>("spike_echo", { text }),
  fail: () => call<void>("spike_fail"),
  envInfo: () =>
    call<{
      os: string;
      arch: string;
      tauri_version: string;
      exe_path: string;
      temp_dir: string;
    }>("spike_env_info"),
  initWorkspace: () => call<WorkspaceInfo>("spike_workspace_init"),
  artifactWrite: (name: string, content: string) =>
    call<string>("spike_artifact_write", { name, content }),
  noteRead: (path: string) => call<NoteDoc>("note_read", { path }),
  noteSave: (path: string, content: string, expectedHash?: string | null, delayMs?: number) =>
    call<NoteDoc>("note_save", {
      path,
      content,
      expectedHash: expectedHash ?? null,
      delayMs: delayMs ?? null,
    }),
  externalModify: (path: string, content: string) =>
    call<NoteDoc>("spike_external_modify", { path, content }),
  quickSave: (content: string) => call<NoteDoc>("spike_quick_save", { content }),
  saveClipboardImage: () => call<AssetInfo>("asset_save_clipboard_image"),
  listAssets: () => call<string[]>("asset_list"),
  credStore: (account: string, secret: string) => call<void>("cred_store", { account, secret }),
  credRead: (account: string) => call<string | null>("cred_read", { account }),
  credDelete: (account: string) => call<void>("cred_delete", { account }),
  shortcutRegister: (shortcut: string) => call<void>("shortcut_register", { shortcut }),
  shortcutUnregister: (shortcut: string) => call<void>("shortcut_unregister", { shortcut }),
  shortcutIsRegistered: (shortcut: string) =>
    call<boolean>("shortcut_is_registered", { shortcut }),
  openQuick: () => call<void>("window_open_quick"),
  openNoteWindow: () => call<void>("window_open_note"),
  showMain: () => call<void>("window_show_main"),
  hideMain: () => call<void>("window_hide_main"),
  hideCurrent: () => call<void>("window_hide_current"),
  quit: () => call<void>("app_quit"),
};

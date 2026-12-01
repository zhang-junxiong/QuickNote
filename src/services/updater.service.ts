import { Channel } from "@tauri-apps/api/core";
import { invokeCommand } from "./ipc";

export interface AvailableUpdate {
  id: string;
  version: string;
  notes?: string | null;
}

type CheckResult = { currentVersion: string } & (
  { status: "current" | "unconfigured" } | { status: "available"; update: AvailableUpdate }
);

export type UpdateEvent =
  | { event: "Started"; data: { contentLength?: number | null } }
  | { event: "Progress"; data: { chunkLength: number } }
  | { event: "Finished" };

export const updaterService = {
  check: () => invokeCommand<CheckResult>("updater_check"),
  install: (id: string, onProgress: (event: UpdateEvent) => void) =>
    invokeCommand<void>("updater_install", { id, onEvent: new Channel(onProgress) }),
};

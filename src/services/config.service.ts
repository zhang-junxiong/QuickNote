import { invokeCommand } from "./ipc";
import type { AppConfig, ConfigPatch } from "@/types/api";

export const configService = {
  get: () => invokeCommand<AppConfig>("config_get"),
  update: (patch: ConfigPatch) => invokeCommand<AppConfig>("config_update", { patch }),
};

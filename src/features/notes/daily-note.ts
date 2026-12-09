import { invokeCommand } from "@/services/ipc";
import type { NoteDocument } from "@/types/api";
import { builtinNoteTemplates, renderNoteTemplate } from "./note-templates";

export interface DailyPreferences {
  folder: string;
  capture: boolean;
}
export const defaultDailyPreferences: DailyPreferences = { folder: "", capture: false };
export function dailyPreferences(id: string): DailyPreferences {
  try {
    const value = JSON.parse(localStorage.getItem("quicknote.daily." + id) ?? "null");
    if (value && typeof value.folder === "string")
      return { folder: value.folder, capture: value.capture === true };
  } catch {
    /* An unreadable preference must not prevent opening the workspace. */
  }
  return { ...defaultDailyPreferences };
}
export function saveDailyPreferences(id: string, options: DailyPreferences) {
  localStorage.setItem("quicknote.daily." + id, JSON.stringify(options));
}
export function dailyTarget(now: Date) {
  const pad = (n: number) => String(n).padStart(2, "0");
  const date = [now.getFullYear(), pad(now.getMonth() + 1), pad(now.getDate())].join("-");
  const time = pad(now.getHours()) + ":" + pad(now.getMinutes());
  const template = builtinNoteTemplates.find((item) => item.id === "builtin:daily-plan")!;
  const { markdown } = renderNoteTemplate(template.markdown, { title: date, now });
  return { date, time, markdown };
}
export interface DailyCapture {
  id: string;
  time: string;
  text: string;
}
export function openDaily(
  id: string,
  root: string,
  folder: string,
  target: ReturnType<typeof dailyTarget>,
  capture?: DailyCapture,
) {
  return invokeCommand<NoteDocument>("note_daily", {
    input: {
      workspaceId: id,
      expectedWorkspaceRoot: root,
      folder,
      date: target.date,
      template: target.markdown,
      capture: capture ?? null,
    },
  });
}

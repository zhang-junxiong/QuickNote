// @vitest-environment jsdom

import { createPinia } from "pinia";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { createApp, defineComponent, h, nextTick, type App } from "vue";
import DocumentExportDialog from "@/features/export/DocumentExportDialog.vue";
import {
  defaultPdfExportOptions,
  exportNote,
  printNote,
  type ExportNoteSnapshot,
} from "@/features/export/export-note";
import {
  getLastExportSettings,
  rememberExportSettings,
  type DocumentExportPreset,
} from "@/features/export/export-settings-history";
import { useToastStore } from "@/stores/toast";

vi.mock("@/features/export/export-note", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/export/export-note")>()),
  exportNote: vi.fn(),
  printNote: vi.fn(),
}));

const run = vi.mocked(exportNote);
const print = vi.mocked(printNote);
const originalShowModal = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "showModal");
const previousPdf = {
  format: "pdf",
  includeHeadingNumbers: true,
  pdfOptions: {
    ...defaultPdfExportOptions,
    paper: "a5",
    orientation: "landscape",
    marginVerticalMm: 19,
    marginHorizontalMm: 22,
    includeBookmarks: true,
    pageBreakBeforeHeadings: true,
    pdfRunningText: { header: "${title}", footer: "第 ${pageNo} 页" },
  },
} as const satisfies DocumentExportPreset;

let app: App | undefined;

beforeAll(() => {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.open = true;
    },
  });
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  document.body.replaceChildren();
  run.mockReset();
  print.mockReset();
});

afterAll(() => {
  if (originalShowModal)
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", originalShowModal);
  else Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
});

function workspaceNote(name: string) {
  return {
    title: "测试笔记",
    markdown: "# 第一节",
    notePath: `Inbox/${name}.md`,
    workspaceId: "test-workspace",
    workspaceRoot: "D:/Synthetic notes",
  } satisfies ExportNoteSnapshot;
}

function open(note: ExportNoteSnapshot, repeat = false, locked = false, printMode = false) {
  app?.unmount();
  document.body.replaceChildren();
  const parent = document.body.appendChild(document.createElement("div"));
  const pinia = createPinia();
  const close = vi.fn();
  app = createApp(
    defineComponent({
      setup: () => () =>
        h(DocumentExportDialog, { note, repeat, locked, print: printMode, onClose: close }),
    }),
  ).use(pinia);
  app.mount(parent);
  const dialog = document.querySelector<HTMLDialogElement>(".export-dialog")!;
  expect(dialog.open).toBe(true);
  const button = (label: string) => {
    const found = [...dialog.querySelectorAll("button")].find(
      (entry) => entry.textContent?.trim() === label,
    );
    if (!found) throw new Error(`Missing export action ${label}`);
    return found;
  };
  return { dialog, button, close, toast: useToastStore(pinia) };
}

it("打印用当前快照和页面设置，保留导出历史并在错误后允许重试", async () => {
  const note = { ...workspaceNote("print"), markdown: "# 当前编辑稿\n\n表格草稿" };
  rememberExportSettings(note, previousPdf);
  print.mockRejectedValueOnce(new Error("无法打开预览")).mockResolvedValueOnce({
    skippedAttachments: false,
  });
  const { dialog, button, close } = open(note, true, false, true);
  expect(dialog.querySelector("h2")?.textContent).toBe("打印笔记");
  expect(dialog.textContent).not.toContain("生成 PDF 书签");
  expect(dialog.textContent).not.toContain("沿用上次");

  const [paper, orientation] = dialog.querySelectorAll("select");
  paper!.value = "a5";
  paper!.dispatchEvent(new Event("change", { bubbles: true }));
  orientation!.value = "landscape";
  orientation!.dispatchEvent(new Event("change", { bubbles: true }));
  const headings = dialog.querySelector<HTMLInputElement>(".heading-number-option input")!;
  headings.checked = true;
  headings.dispatchEvent(new Event("change", { bubbles: true }));
  await nextTick();
  button("打开打印预览").click();
  await vi.waitFor(() =>
    expect(dialog.querySelector('[role="alert"]')?.textContent).toContain("无法打开预览"),
  );
  expect(close).not.toHaveBeenCalled();
  expect(run).not.toHaveBeenCalled();
  expect(print).toHaveBeenNthCalledWith(
    1,
    note,
    expect.objectContaining({ paper: "a5", orientation: "landscape", includeBookmarks: false }),
    { includeHeadingNumbers: true },
  );

  button("打开打印预览").click();
  await vi.waitFor(() => expect(close).toHaveBeenCalledExactlyOnceWith(true));
  expect(getLastExportSettings(note)).toEqual(previousPdf);
});

it("快捷导出没有本笔记的记录时显示常规设置，不沿用另一工作区", async () => {
  const note = workspaceNote("repeat-fallback");
  rememberExportSettings({ ...note, workspaceId: "different-workspace" }, previousPdf);
  const { dialog, button, close } = open(note, true);
  await nextTick();
  expect(run).not.toHaveBeenCalled();
  expect(dialog.textContent).not.toContain("沿用上次");
  expect(button("导出 PDF").disabled).toBe(false);
  button("取消").click();
  expect(close).toHaveBeenCalledOnce();
});

it("常规导出只在保存成功后记录实际格式和编号选项", async () => {
  const note = workspaceNote("explicit-html");
  const path = "D:/Fresh save.html";
  run
    .mockResolvedValueOnce({ path: null, skippedAttachments: false })
    .mockResolvedValueOnce({ path, skippedAttachments: true });
  const { dialog, button, close, toast } = open(note);
  const headings = dialog.querySelector<HTMLInputElement>(".heading-number-option input")!;
  headings.checked = true;
  headings.dispatchEvent(new Event("change", { bubbles: true }));
  button("导出 HTML").click();
  await nextTick();
  await vi.waitFor(() => expect(button("导出 HTML").disabled).toBe(false));
  expect(run).toHaveBeenNthCalledWith(1, note, "html", undefined, { includeHeadingNumbers: true });
  expect(close).not.toHaveBeenCalled();
  expect(getLastExportSettings(note)).toBeNull();
  button("导出 HTML").click();
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(getLastExportSettings(note)).toEqual({ format: "html", includeHeadingNumbers: true });
  expect(toast.items).toEqual([
    expect.objectContaining({ kind: "success", message: `已导出到 ${path}` }),
    expect.objectContaining({ kind: "info" }),
  ]);
  expect(open(note).button("沿用上次 HTML 设置").disabled).toBe(false);
});

it("自动沿用 PDF 设置，重新保存使用当前笔记，取消后关闭设置", async () => {
  const original = workspaceNote("repeat-pdf");
  rememberExportSettings(original, previousPdf);
  const current = { ...original, markdown: "刚编辑的正文，没有标题。" };
  let cancelSave: () => void = () => {};
  run.mockImplementation(
    () =>
      new Promise((resolve) => {
        cancelSave = () => resolve({ path: null, skippedAttachments: false });
      }),
  );
  const { dialog, button, close } = open(current, true);
  await vi.waitFor(() => expect(button("导出 PDF").disabled).toBe(true));
  expect(run).toHaveBeenCalledExactlyOnceWith(current, "pdf", previousPdf.pdfOptions, {
    includeHeadingNumbers: true,
  });
  expect(dialog.querySelector('[role="status"]')?.textContent).toContain("准备 PDF");
  expect(button("取消").disabled).toBe(true);
  cancelSave();
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(getLastExportSettings(current)).toEqual(previousPdf);
});

it("自动重复导出出错后显示错误，并可使用相同选项重试", async () => {
  const note: ExportNoteSnapshot = {
    title: "独立笔记",
    markdown: "独立窗口里的新内容",
    externalDocumentId: "external-repeat-id",
    notePath: "D:/Synthetic/external-note.md",
  };
  rememberExportSettings(note, { format: "html", includeHeadingNumbers: true });
  run
    .mockRejectedValueOnce(new Error("无法写入测试目标"))
    .mockResolvedValueOnce({ path: "D:/Different save.html", skippedAttachments: false });
  const { dialog, button, close } = open(note, true);
  await vi.waitFor(() =>
    expect(dialog.querySelector('[role="alert"]')?.textContent).toBe("无法写入测试目标"),
  );
  expect(close).not.toHaveBeenCalled();
  expect(button("取消").disabled).toBe(false);
  const reuse = button("沿用上次 HTML 设置");
  expect(reuse.disabled).toBe(false);
  reuse.click();
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(run.mock.calls).toEqual([
    [note, "html", undefined, { includeHeadingNumbers: true }],
    [note, "html", undefined, { includeHeadingNumbers: true }],
  ]);
});

it("已锁定时显示本笔记的上次设置入口，阻止一次性自动导出", async () => {
  const note = workspaceNote("repeat-locked");
  rememberExportSettings(note, previousPdf);
  const { button, close } = open(note, true, true);
  await nextTick();
  expect(button("沿用上次 PDF 设置").disabled).toBe(true);
  expect(button("导出 HTML").disabled).toBe(true);
  expect(run).not.toHaveBeenCalled();
  button("取消").click();
  expect(close).toHaveBeenCalledOnce();
});

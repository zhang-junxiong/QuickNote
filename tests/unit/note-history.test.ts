// @vitest-environment jsdom
import { createApp, nextTick, type App } from "vue";
import { afterEach, expect, it, vi } from "vitest";
import NoteHistory from "@/features/editor/NoteHistory.vue";
import { invokeCommand } from "@/services/ipc";
import { noteService } from "@/services/note.service";

vi.mock("@/services/ipc", async (original) => ({
  ...(await original<typeof import("@/services/ipc")>()),
  invokeCommand: vi.fn(),
}));
const old = "第一段\n需找回的旧段落\n![证据](img/test.png)";
const source = {
  path: "工作/周报.md",
  workspaceId: "A",
  workspaceRoot: "D:/A",
  current: "第一段\n新版",
  prepare: () => true,
};
const input = { relativePath: source.path, workspaceId: "A", expectedWorkspaceRoot: "D:/A" };
let app: App | undefined;
afterEach(() => {
  app?.unmount();
  document.body.replaceChildren();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});
function mount() {
  const restored = vi.fn();
  app = createApp(NoteHistory, { ...source, onRestored: restored });
  app.mount(document.body.appendChild(document.createElement("div")));
  return restored;
}
const button = (name: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === name)!;

it("loads a scoped local version only when requested, compares unsaved text, and restores a distinct copy", async () => {
  const restored = mount();
  const id = "v-1";
  vi.mocked(invokeCommand)
    .mockResolvedValueOnce([{ id, savedAt: 1800000000000, size: 34 }])
    .mockResolvedValueOnce({ relativePath: "original/周报.md", content: old });
  const duplicate = vi.spyOn(noteService, "duplicate").mockResolvedValue({
    relativePath: "工作/恢复副本.md",
    content: old,
    revision: "copy",
    modifiedAt: null,
  });
  expect(invokeCommand).not.toHaveBeenCalled();
  button("历史版本").click();
  await vi.waitFor(() =>
    expect(document.querySelector('[aria-label="当前编辑内容"]')?.textContent).toContain("新版"),
  );
  expect(invokeCommand).toHaveBeenNthCalledWith(1, "note_history_list", { input });
  expect(invokeCommand).toHaveBeenNthCalledWith(2, "note_history_read", { input, id });
  expect(document.querySelector('[aria-label="历史版本"] .removed')?.textContent).toContain(
    "需找回",
  );
  button("选段复制旧版原文").click();
  await nextTick();
  const text = document.querySelector("textarea")!;
  text.setSelectionRange(4, 11);
  expect(text.readOnly).toBe(true);
  expect(text.value.slice(text.selectionStart, text.selectionEnd)).toBe("需找回的旧段落");
  const name = document.querySelector("input")!;
  name.value = "恢复副本";
  name.dispatchEvent(new Event("input"));
  button("恢复为副本").click();
  await vi.waitFor(() => expect(restored).toHaveBeenCalledWith("工作/恢复副本.md"));
  expect(duplicate).toHaveBeenCalledWith({
    workspaceId: "A",
    expectedWorkspaceRoot: "D:/A",
    sourceRelativePath: source.path,
    targetParent: "工作",
    title: "恢复副本",
    content: old.replace("img/test.png", "../original/img/test.png"),
  });
  expect(button("恢复为副本").disabled).toBe(true);
});

it("reports an empty history without reading any content or creating a copy", async () => {
  mount();
  vi.mocked(invokeCommand).mockResolvedValueOnce([]);
  button("历史版本").click();
  await vi.waitFor(() => expect(document.body.textContent).toContain("还没有历史版本"));
  expect(invokeCommand).toHaveBeenCalledTimes(1);
  expect(button("恢复为副本")).toBeUndefined();
});

it("discards late historical text after selecting another version", async () => {
  mount();
  let complete!: (snapshot: { relativePath: string; content: string }) => void;
  vi.mocked(invokeCommand)
    .mockResolvedValueOnce([
      { id: "one", savedAt: 1800000000000, size: 2 },
      { id: "two", savedAt: 1799990000000, size: 3 },
    ])
    .mockReturnValueOnce(
      new Promise((resolve) => {
        complete = resolve;
      }),
    )
    .mockResolvedValueOnce({ relativePath: source.path, content: "选择的第二版" });
  button("历史版本").click();
  await vi.waitFor(() => expect(invokeCommand).toHaveBeenCalledTimes(2));
  const selector = document.querySelector("select")!;
  selector.value = "two";
  selector.dispatchEvent(new Event("change"));
  await vi.waitFor(() => expect(document.body.textContent).toContain("选择的第二版"));
  complete({ relativePath: source.path, content: "迟到的第一版" });
  await nextTick();
  expect(document.body.textContent).not.toContain("迟到的第一版");
  expect(document.body.textContent).toContain("选择的第二版");
});

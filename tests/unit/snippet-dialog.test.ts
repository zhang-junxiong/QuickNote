import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp, defineComponent, h, nextTick, ref, type App } from "vue";
import SnippetDialog from "@/features/editor/SnippetDialog.vue";
import { noteSnippetService } from "@/features/editor/note-snippets";

const first = { path: "会议.md", title: "会议归档" };
const second = { path: "流程.md", title: "值班流程" };
const insert = vi.fn();
const close = vi.fn();
let app: App;
let disk: ReadonlyMap<string, string>;

beforeEach(() => {
  disk = new Map([
    [first.path, "## {{title}}\n{{selection}}\n{{1:会议事项}}{{cursor}}"],
    [second.path, "- {{1:值班事项}}"],
  ]);
  vi.spyOn(noteSnippetService, "list").mockResolvedValue([first, second]);
  vi.spyOn(noteSnippetService, "read").mockImplementation(async (path) => {
    const source = disk.get(path);
    if (source === undefined) throw new Error("文件已删除");
    return source;
  });
  vi.spyOn(noteSnippetService, "openFolder").mockResolvedValue();
});

afterEach(() => {
  app.unmount();
  document.body.replaceChildren();
});

async function open() {
  const root = document.createElement("div");
  document.body.append(root);
  app = createApp(
    defineComponent({
      setup() {
        const visible = ref(true);
        return () =>
          visible.value
            ? h(SnippetDialog, {
                title: "编辑中的笔记",
                selection: "已选 Markdown",
                onInsert: insert,
                onClose: () => {
                  close();
                  visible.value = false;
                },
              })
            : null;
      },
    }),
  );
  app.mount(root);
  await nextTick();
}

function dialog() {
  return document.querySelector<HTMLElement>('[role="dialog"][aria-label="插入片段"]')!;
}

function button(label: string) {
  return Array.from(dialog().querySelectorAll("button")).find(
    (item) => item.textContent?.trim() === label,
  )!;
}

function preview() {
  return dialog().querySelector("pre[aria-label='片段预览']");
}

async function choose(value: string) {
  const select = dialog().querySelector("select")!;
  select.value = value;
  select.dispatchEvent(new Event("change", { bubbles: true }));
  await nextTick();
}

function submit() {
  dialog()
    .querySelector("form")!
    .dispatchEvent(new Event("submit", { cancelable: true }));
}

it("filters built-in aliases, previews exact expanded Markdown and emits the snippet plan", async () => {
  await open();
  const search = dialog().querySelector("input")!;
  expect(document.activeElement).toBe(search);
  expect(preview()?.textContent).toBe("- [ ] 待办事项");
  search.value = "ＩＳＳＵＥ";
  search.dispatchEvent(new Event("input", { bubbles: true }));
  await nextTick();
  expect(
    Array.from(dialog().querySelectorAll("optgroup option")).map((item) =>
      item.textContent?.trim(),
    ),
  ).toEqual(["问题记录"]);
  expect(button("插入").disabled).toBe(true);
  await choose("builtin:issue");
  expect(preview()?.textContent).toContain("### 问题标题");
  submit();
  expect(insert).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      markdown: expect.stringContaining("处理结果：结果"),
      fields: expect.arrayContaining([{ number: 1, from: 4, to: 8 }]),
    }),
  );
});

it("reconfirms changed local Markdown and keeps preview text inert", async () => {
  await open();
  await choose(`local:${first.path}`);
  await vi.waitFor(() => expect(preview()?.textContent).toContain("已选 Markdown"));
  disk = new Map([[first.path, "新片段 <img src='http://invalid.test/x'> {{1:步骤}}"]]);
  submit();
  await vi.waitFor(() => expect(dialog().textContent).toContain("片段文件已更新"));
  expect(insert).not.toHaveBeenCalled();
  expect(preview()?.textContent).toContain("<img src='http://invalid.test/x'>");
  expect(dialog().querySelector("img")).toBeNull();
  submit();
  await vi.waitFor(() => expect(insert).toHaveBeenCalledOnce());
  expect(noteSnippetService.read).toHaveBeenCalledTimes(3);
});

it("rejects a deleted file, then refreshes and opens the local library", async () => {
  await open();
  await choose(`local:${first.path}`);
  await vi.waitFor(() => expect(preview()?.textContent).toContain("会议事项"));
  disk = new Map();
  submit();
  await vi.waitFor(() => expect(dialog().textContent).toContain("文件已删除"));
  expect(insert).not.toHaveBeenCalled();
  expect(button("插入").disabled).toBe(true);
  vi.mocked(noteSnippetService.list).mockResolvedValueOnce([second]);
  button("刷新片段").click();
  await vi.waitFor(() => expect(dialog().textContent).toContain("所选片段已不在列表中"));
  button("打开片段文件夹").click();
  expect(noteSnippetService.openFolder).toHaveBeenCalledOnce();
  await choose("builtin:todo");
  submit();
  expect(insert).toHaveBeenCalledOnce();
});

it("discards stale selection reads and a verification that finishes after cancel", async () => {
  let finish!: (source: string) => void;
  vi.mocked(noteSnippetService.read).mockReturnValueOnce(
    new Promise((resolve) => (finish = resolve)),
  );
  await open();
  await choose(`local:${first.path}`);
  await choose(`local:${second.path}`);
  await vi.waitFor(() => expect(preview()?.textContent).toContain("值班事项"));
  finish("不应显示的旧片段");
  await nextTick();
  expect(preview()?.textContent).toBe("- 值班事项");

  vi.mocked(noteSnippetService.read).mockReturnValueOnce(
    new Promise((resolve) => (finish = resolve)),
  );
  submit();
  submit();
  expect(noteSnippetService.read).toHaveBeenCalledTimes(3);
  button("取消").click();
  finish(disk.get(second.path)!);
  await nextTick();
  expect(close).toHaveBeenCalledOnce();
  expect(insert).not.toHaveBeenCalled();
});

it("allows built-in insertion when the library fails and blocks Enter during search composition", async () => {
  vi.mocked(noteSnippetService.list).mockRejectedValueOnce(new Error("无法读取目录"));
  await open();
  await vi.waitFor(() => expect(dialog().textContent).toContain("无法读取目录"));
  const search = dialog().querySelector("input")!;
  search.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  search.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", isComposing: true, bubbles: true }),
  );
  submit();
  expect(insert).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  search.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
  submit();
  expect(insert).toHaveBeenCalledOnce();
});

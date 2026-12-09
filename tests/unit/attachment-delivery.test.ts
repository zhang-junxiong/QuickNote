// @vitest-environment jsdom
import { createPinia } from "pinia";
import { createApp, h, nextTick, type App, type VNode } from "vue";
import { afterEach, expect, it, vi } from "vitest";
import { invokeCommand } from "@/services/ipc";
import DropAttachments from "@/features/editor/DropAttachments.vue";
import PortableNoteExport from "@/features/export/PortableNoteExport.vue";
const host = vi.hoisted(() => ({
  onDrop: null as
    null | ((e: { payload: { ticket: string; x: number; y: number } }) => Promise<void>),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (_name, fn) => {
    host.onDrop = fn;
    return vi.fn();
  }),
}));
vi.mock("@/services/ipc", async (original) => ({
  ...(await original<typeof import("@/services/ipc")>()),
  invokeCommand: vi.fn(),
}));
let app: App | undefined;
afterEach(() => {
  app?.unmount();
  app = undefined;
  host.onDrop = null;
  vi.resetAllMocks();
  document.body.replaceChildren();
});
function mount(render: () => VNode) {
  app = createApp({ render }).use(createPinia());
  app.mount(document.body.appendChild(document.createElement("main")));
}
function button(text: string) {
  const found = [...document.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === text,
  );
  if (!found) throw new Error(text);
  return found;
}
const target = { workspaceRoot: "D:/fixture", workspaceId: "w", notePath: "Inbox/测试.md" };
it("原生拖放事件先显示路径，取消零复制，确认仅一次插入相对附件链接", async () => {
  const list = [
    {
      name: "表格.xlsx",
      relativePath: "Inbox/表格.xlsx",
      copy: true,
      bytes: 5,
      markdown: "[表格](表格.xlsx)",
    },
  ];
  const calls = vi.mocked(invokeCommand).mockResolvedValue(list);
  const insertion = { current: () => true, insert: vi.fn(() => true) };
  mount(() => h(DropAttachments, { ...target, available: () => true, capture: () => insertion }));
  async function drop(ticket: string) {
    await host.onDrop!({ payload: { ticket, x: 8, y: 7 } });
    await nextTick();
  }
  await drop("one");
  expect(document.body.textContent).toContain("Inbox/表格.xlsx");
  expect(insertion.insert).not.toHaveBeenCalled();
  button("取消").click();
  await nextTick();
  await drop("two");
  button("确认并插入").click();
  await vi.waitFor(() => expect(insertion.insert).toHaveBeenCalledOnce());
  expect(insertion.insert).toHaveBeenCalledWith("\n[表格](表格.xlsx)\n");
  expect(calls.mock.calls.map(([, args]) => args?.action)).toEqual([
    "preview",
    "discard",
    "preview",
    "copy",
    "commit",
  ]);
});
it("单篇 ZIP 先预览当前草稿和缺失资源，确认把同一修订交给原生保存", async () => {
  const note = { ...target, title: "测试", markdown: "![图](./附件%20A.png)" };
  const calls = vi
    .mocked(invokeCommand)
    .mockResolvedValueOnce({
      notePath: "测试.md",
      attachments: [],
      unavailable: ["Inbox/附件 A.png"],
      revision: "r1",
    })
    .mockResolvedValueOnce("D:/fixture.zip");
  mount(() => h(PortableNoteExport, { note, locked: false }));
  button("预览 Markdown 便携包（ZIP）").click();
  await vi.waitFor(() => expect(document.body.textContent).toContain("Inbox/附件 A.png"));
  const source = calls.mock.calls[0]?.[1]?.source;
  expect(source).toMatchObject({
    markdown: note.markdown,
    rebased: "![图](Inbox/%E9%99%84%E4%BB%B6%20A.png)",
  });
  expect(calls).toHaveBeenCalledTimes(1);
  button("保存 ZIP").click();
  await vi.waitFor(() =>
    expect(calls).toHaveBeenCalledWith("portable_note_save", { source, revision: "r1" }),
  );
});

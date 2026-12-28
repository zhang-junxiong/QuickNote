import { afterEach, expect, it, vi } from "vitest";
import { createApp, nextTick, type App } from "vue";
import { createPinia } from "pinia";
import QuickCaptureView from "@/features/quick-capture/QuickCaptureView.vue";
import { useNoteSessionStore } from "@/stores/note-session";
import { workspaceService } from "@/services/workspace.service";
import { noteService } from "@/services/note.service";
import { recoveryService } from "@/services/recovery.service";
import { systemService } from "@/services/system.service";

const harness = vi.hoisted(() => ({
  onX: undefined as undefined | ((e: { preventDefault: () => void }) => Promise<void>),
}));
vi.mock("vue-router", async (original) => ({
  ...(await original<typeof import("vue-router")>()),
  useRoute: () => ({ query: { workspaceId: "qa" } }),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
  emit: vi.fn(async () => {}),
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    onCloseRequested: async (fn: typeof harness.onX) => {
      harness.onX = fn;
      return () => {};
    },
  }),
}));
vi.mock("@/features/editor/MarkdownEditor.vue", () => ({
  default: {
    props: ["modelValue"],
    template: "<div />",
    methods: {
      focus() {},
      captureMarkdown(this: { modelValue: string }) {
        return this.modelValue;
      },
      getValue(this: { modelValue: string }) {
        return this.modelValue;
      },
      setSelection() {},
    },
  },
}));
let app: App | undefined;
let reset: (() => void) | undefined;
afterEach(() => {
  app?.unmount();
  reset?.();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

async function setup() {
  const pinia = createPinia();
  const session = useNoteSessionStore(pinia);
  reset = session.reset;
  vi.spyOn(workspaceService, "getStatus").mockResolvedValue({
    configured: true,
    exists: true,
    id: "qa",
    root: "C:/fixture",
  });
  const doc = { content: "", revision: "v1", relativePath: "Inbox/甲.md", modifiedAt: null };
  const create = vi
    .spyOn(noteService, "create")
    .mockResolvedValueOnce(doc)
    .mockResolvedValue({ ...doc, relativePath: "Inbox/乙.md" });
  vi.spyOn(noteService, "read").mockImplementation(async (relativePath) => ({
    ...doc,
    relativePath,
  }));
  vi.spyOn(noteService, "markOpened").mockResolvedValue();
  vi.spyOn(recoveryService, "get").mockResolvedValue(null);
  vi.spyOn(recoveryService, "put").mockResolvedValue();
  const close = vi.spyOn(systemService, "closeQuickWindow").mockResolvedValue();
  const write = vi.spyOn(noteService, "write");
  app = createApp(QuickCaptureView).use(pinia);
  app.mount(document.body.appendChild(document.createElement("div")));
  await vi.waitFor(() => expect(session.path).toBe(doc.relativePath));
  const button = (name: string) =>
    [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === name)!;
  return { session, close, create, write, doc, button };
}

it.each(["保存并关闭", "关闭按钮", "保存并继续"])(
  "写入通知迟到期间的追加正文也必须落盘：%s",
  async (action) => {
    const { session, close, create, write, doc, button } = await setup();
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => (release = resolve));
    write
      .mockImplementationOnce(async ({ content }) => {
        await barrier;
        return { ...doc, content, revision: "v2" };
      })
      .mockImplementation(async ({ content }) => ({ ...doc, content, revision: "v3" }));
    session.updateContent("前文");
    await nextTick();
    if (action === "关闭按钮") void harness.onX!({ preventDefault: vi.fn() });
    else button(action).click();
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    session.updateContent("前文与补字");
    expect(close).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledTimes(1);
    release();
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    expect(write.mock.calls[1]?.[0]).toMatchObject({
      content: "前文与补字",
      expectedRevision: "v2",
    });
    await vi.waitFor(() =>
      expect(action === "保存并继续" ? create : close).toHaveBeenCalledTimes(
        action === "保存并继续" ? 2 : 1,
      ),
    );
  },
);
it("输入法组字和写入失败时阻止关闭", async () => {
  const { session, close, write, button } = await setup();
  session.updateContent("保留");
  await nextTick();
  const root = document.querySelector(".quick-capture")!;
  root.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  button("保存并关闭").click();
  await nextTick();
  expect(write).not.toHaveBeenCalled();
  root.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
  write.mockRejectedValueOnce(new Error("test error"));
  button("保存并关闭").click();
  await vi.waitFor(() => expect(session.saveState).toBe("error"));
  expect(close).not.toHaveBeenCalled();
  expect(session.content).toBe("保留");
});

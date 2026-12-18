import { createPinia } from "pinia";
import { createApp, defineComponent, h, nextTick } from "vue";
import { expect, it, vi } from "vitest";
import ExternalDocumentView from "@/features/external/ExternalDocumentView.vue";
import * as ipc from "@/services/ipc";
import { externalService } from "@/services/open-files.service";
import { workspaceService } from "@/services/workspace.service";
import { useToastStore } from "@/stores/toast";
import type { ExternalDocument } from "@/types/api";

vi.mock("vue-router", () => ({ useRoute: () => ({ query: { id: "sample" } }) }));
vi.mock("@/features/editor/MarkdownEditor.vue", () => ({
  default: defineComponent({
    inheritAttrs: false,
    props: { modelValue: String },
    emits: ["update:modelValue"],
    setup(props, { emit, expose }) {
      expose({ focus() {}, captureMarkdown: () => props.modelValue });
      return () =>
        h("textarea", {
          value: props.modelValue,
          onInput: (event: Event) =>
            emit("update:modelValue", (event.target as HTMLTextAreaElement).value),
        });
    },
  }),
}));

it("外部文档保存失败后可安全另存当前缓冲；取消不改原文或保存状态", async () => {
  const original: ExternalDocument = {
    id: "sample",
    path: "sample.md",
    name: "sample.md",
    content: "磁盘原文\r\n",
    revision: "r0",
    modifiedAt: null,
  };
  vi.spyOn(workspaceService, "list").mockResolvedValue([]);
  vi.spyOn(externalService, "read").mockResolvedValue(original);
  vi.spyOn(externalService, "close").mockResolvedValue(undefined);
  vi.spyOn(externalService, "takeReadingActions").mockResolvedValue([]);
  vi.spyOn(externalService, "takeAnchor").mockResolvedValue(null);
  const write = vi.spyOn(externalService, "write").mockRejectedValue(new Error("原路径不可写"));
  const realInvoke = ipc.invokeCommand;
  const copy = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce("D:/temp/copy.md");
  vi.spyOn(ipc, "invokeCommand").mockImplementation((command, args) =>
    command === "document_save_markdown_copy" ? copy(args) : realInvoke(command, args),
  );
  const host = document.body.appendChild(document.createElement("div"));
  const app = createApp(ExternalDocumentView).use(createPinia());
  app.mount(host);
  try {
    await vi.waitFor(() => expect(host.querySelector("textarea")).not.toBeNull());
    host.querySelector<HTMLButtonElement>(".external-mode button[title^=行内]")!.click();
    await nextTick();
    const input = host.querySelector("textarea")!;
    input.value = "仍未保存的正文\n";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await nextTick();
    const shortcut = (shiftKey: boolean) =>
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "s", ctrlKey: true, shiftKey, cancelable: true }),
      );
    shortcut(false);
    await vi.waitFor(() =>
      expect(host.querySelector(".external-save-error")?.textContent).toContain("原路径不可写"),
    );

    host.querySelector<HTMLButtonElement>(".external-save-error button")!.click();
    await vi.waitFor(() => expect(copy).toHaveBeenCalledTimes(1));
    expect(useToastStore().items.some(({ message }) => message.includes("已另存为"))).toBe(false);
    expect(host.querySelector(".external-state")?.textContent).toBe("未保存");

    shortcut(true);
    await vi.waitFor(() => expect(copy).toHaveBeenCalledTimes(2));
    expect(copy).toHaveBeenLastCalledWith({ title: "sample", markdown: "仍未保存的正文\n" });
    expect(useToastStore().items.some(({ message }) => message.includes("D:/temp/copy.md"))).toBe(
      true,
    );
    expect(write).toHaveBeenCalledTimes(1);
    expect(host.querySelector("textarea")?.value).toBe("仍未保存的正文\n");
    expect(host.querySelector(".external-state")?.textContent).toBe("未保存");
  } finally {
    app.unmount();
    host.remove();
  }
});

it.each(["恢复原文", "继续编辑", "首次失败重试"])(
  "首次保存尚未返回时再次手动保存（%s）",
  async (scenario) => {
    const original: ExternalDocument = {
      id: "sample",
      path: "sample.md",
      name: "sample.md",
      content: "原文\n",
      revision: "r0",
      modifiedAt: null,
    };
    vi.spyOn(workspaceService, "list").mockResolvedValue([]);
    vi.spyOn(externalService, "read").mockResolvedValue(original);
    vi.spyOn(externalService, "close").mockResolvedValue(undefined);
    vi.spyOn(externalService, "takeReadingActions").mockResolvedValue([]);
    vi.spyOn(externalService, "takeAnchor").mockResolvedValue(null);
    let acknowledge!: () => void;
    let fail!: (error: Error) => void;
    const first = new Promise<void>((resolve, reject) => {
      acknowledge = resolve;
      fail = reject;
    });
    const write = vi
      .spyOn(externalService, "write")
      .mockImplementationOnce(async (_id, content) => {
        await first;
        return { ...original, content, revision: "r1" };
      })
      .mockImplementation(async (_id, content) => ({ ...original, content, revision: "r2" }));
    const host = document.body.appendChild(document.createElement("div"));
    const app = createApp(ExternalDocumentView).use(createPinia());
    app.mount(host);
    const status = () => host.querySelector(".external-state")?.textContent;
    async function edit(value: string) {
      const input = host.querySelector("textarea")!;
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await nextTick();
    }
    const save = () =>
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "s", ctrlKey: true, cancelable: true }),
      );
    try {
      await vi.waitFor(() => expect(host.querySelector("textarea")?.value).toBe(original.content));
      expect(status()).toBe("只读");
      save();
      expect(write).not.toHaveBeenCalled();
      host.querySelector<HTMLButtonElement>(".external-mode button[title^=行内]")!.click();
      await nextTick();
      expect(status()).toBe("已保存");
      await edit("第一次");
      save();
      expect(write).toHaveBeenCalledWith("sample", "第一次", "r0");
      const requested = scenario === "恢复原文" ? original.content : "第二次";
      await edit(requested);
      if (scenario === "恢复原文") {
        const button = [...host.querySelectorAll("button")].find(
          (item) => item.textContent?.trim() === "保存",
        )!;
        expect(button.disabled).toBe(false);
        button.click();
      } else {
        save();
      }
      if (scenario === "继续编辑") await edit("仍未请求保存的草稿");
      expect(write).toHaveBeenCalledTimes(1);
      if (scenario === "首次失败重试") {
        fail(new Error("写入失败"));
        await vi.waitFor(() =>
          expect(useToastStore().items.some((item) => item.message.includes("保存失败"))).toBe(
            true,
          ),
        );
        expect(write).toHaveBeenCalledTimes(1);
        expect(status()).toBe("未保存");
        save();
      } else {
        acknowledge();
      }
      await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(2));
      expect(write.mock.calls[1]).toEqual([
        "sample",
        requested,
        scenario === "首次失败重试" ? "r0" : "r1",
      ]);
      await vi.waitFor(() => expect(status()).toBe(scenario === "继续编辑" ? "未保存" : "已保存"));
    } finally {
      app.unmount();
      host.remove();
      vi.restoreAllMocks();
    }
  },
);

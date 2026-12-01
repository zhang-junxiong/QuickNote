import { EditorView } from "@codemirror/view";
import { createPinia } from "pinia";
import { createApp, ref, shallowRef } from "vue";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createCodeMirrorAdapter,
  type ImageMetadataRequest,
  type ImageResizeRequest,
} from "@/features/editor/editor-adapter";
import { useLocalImagePicker } from "@/features/editor/local-image-picker";
import { parseNoteImageTag } from "@/features/editor/markdown/note-image";
import { handleLocalImageShortcut, useEditorAssets } from "@/features/editor/use-editor-assets";

const mocks = vi.hoisted(() => ({ pickImages: vi.fn(), finishImagePick: vi.fn() }));
vi.mock("@/services/asset.service", () => ({ assetService: mocks }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => undefined) }));

const originalClientRects = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects");
const cleanup: Array<() => void> = [];

beforeAll(() => {
  if (!originalClientRects) {
    Object.defineProperty(Range.prototype, "getClientRects", {
      configurable: true,
      value: () => [],
    });
  }
});

afterAll(() => {
  if (!originalClientRects) Reflect.deleteProperty(Range.prototype, "getClientRects");
});

beforeEach(() => vi.resetAllMocks());
afterEach(() => cleanup.splice(0).forEach((dispose) => dispose()));

function mountPicker<T>(setupPicker: () => T): T {
  let picker!: T;
  const mount = document.body.appendChild(document.createElement("div"));
  const app = createApp({
    setup() {
      picker = setupPicker();
      return () => null;
    },
  });
  app.use(createPinia());
  app.mount(mount);
  cleanup.push(() => {
    app.unmount();
    mount.remove();
  });
  return picker;
}

function openPicker() {
  const parent = document.body.appendChild(document.createElement("div"));
  const editor = createCodeMirrorAdapter({ parent, initial: "前测试后" });
  const note = ref("项目/计划/原稿.md");
  const workspaceId = ref("workspace-a");
  const workspaceRoot = ref("D:\\synthetic-image-picker");
  const picker = mountPicker(() =>
    useEditorAssets({
      editor: shallowRef(editor),
      workspaceId,
      workspaceRoot,
      notePath: note,
    }),
  );
  editor.setSelection(1, 3);
  cleanup.push(() => {
    editor.destroy();
    parent.remove();
  });
  return { editor, picker, note, workspaceId, workspaceRoot, parent };
}

describe("笔记插入本地图片", () => {
  it("捕获大小写两种 Ctrl+Shift+I，仍允许 Ctrl+I 加斜体", () => {
    const { editor, parent } = openPicker();
    const open = vi.fn();
    parent.addEventListener("keydown", (event) => handleLocalImageShortcut(event, open), true);
    const content = parent.querySelector(".cm-content")!;
    const send = (key: string, options: KeyboardEventInit = {}) => {
      const event = new KeyboardEvent("keydown", {
        key,
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
        ...options,
      });
      content.dispatchEvent(event);
      return event;
    };
    expect(send("i", { shiftKey: true }).defaultPrevented).toBe(true);
    expect(send("I", { shiftKey: true }).defaultPrevented).toBe(true);
    expect(send("i", { shiftKey: true, repeat: true }).defaultPrevented).toBe(true);
    send("i", { shiftKey: true, isComposing: true });
    expect(open).toHaveBeenCalledTimes(2);
    expect(editor.getValue()).toBe("前测试后");
    expect(send("i").defaultPrevented).toBe(true);
    expect(editor.getValue()).toBe("前*测试*后");
  });
  it("通过不透明票据一次插入多张图，使用相对百分号编码且可一次撤销", async () => {
    const { editor, picker, workspaceId, workspaceRoot } = openPicker();
    mocks.pickImages.mockResolvedValueOnce("token-a");
    mocks.finishImagePick.mockResolvedValueOnce([
      { relativePath: "assets/images/有 空格#(图).png" },
      { relativePath: "assets/images/other.jpg" },
    ]);

    await picker.insertLocalImages();

    expect(mocks.pickImages).toHaveBeenCalledWith(workspaceId.value, workspaceRoot.value);
    expect(mocks.finishImagePick.mock.calls).toEqual([
      ["token-a", "import"],
      ["token-a", "commit"],
    ]);
    expect(editor.getValue()).toBe(
      "前\n![](../../assets/images/%E6%9C%89%20%E7%A9%BA%E6%A0%BC%23%28%E5%9B%BE%29.png)\n\n" +
        "![](../../assets/images/other.jpg)\n后",
    );
    editor.undo();
    expect(editor.getValue()).toBe("前测试后");
  });

  it("取消窗口时不导入、不修改内容或选区", async () => {
    const { editor, picker } = openPicker();
    mocks.pickImages.mockResolvedValueOnce(null);
    await picker.insertLocalImages();
    expect(mocks.finishImagePick).not.toHaveBeenCalled();
    expect(editor.getValue()).toBe("前测试后");
    expect(editor.getSelection()).toEqual({ from: 1, to: 3 });
  });

  it("一次撤销多选图片时保留紧邻的键入内容", async () => {
    const { editor, parent, picker } = openPicker();
    const view = EditorView.findFromDOM(parent.querySelector(".cm-editor")!)!;
    view.dispatch({
      changes: { from: 4, insert: "新" },
      selection: { anchor: 5 },
      userEvent: "input.type",
    });
    mocks.pickImages.mockResolvedValueOnce("picked");
    mocks.finishImagePick.mockResolvedValueOnce([{ relativePath: "assets/images/one.png" }]);
    await picker.insertLocalImages();
    expect(editor.getValue()).toContain("one.png");
    editor.undo();
    expect(editor.getValue()).toBe("前测试后新");
    editor.undo();
    expect(editor.getValue()).toBe("前测试后");
  });

  it("开始复制后选区再变化时撤销这批附件且不编辑原笔记", async () => {
    const { editor, picker } = openPicker();
    let resolve!: (images: Array<{ relativePath: string }>) => void;
    mocks.pickImages.mockResolvedValueOnce("copying");
    mocks.finishImagePick
      .mockReturnValueOnce(new Promise((done) => (resolve = done)))
      .mockResolvedValueOnce([]);
    const pending = picker.insertLocalImages();
    await vi.waitFor(() => expect(mocks.finishImagePick).toHaveBeenCalledWith("copying", "import"));
    editor.setSelection(4);
    resolve([{ relativePath: "assets/images/copied.png" }]);
    await pending;
    expect(mocks.finishImagePick.mock.calls).toEqual([
      ["copying", "import"],
      ["copying", "discard"],
    ]);
    expect(editor.getValue()).toBe("前测试后");
  });

  it.each(["selection", "document", "workspace", "note", "readonly", "composition"] as const)(
    "等待选择时 %s 变化会销毁票据，零导入",
    async (change) => {
      const { editor, picker, note, workspaceRoot, parent } = openPicker();
      let resolve!: (ticket: string) => void;
      mocks.pickImages.mockReturnValueOnce(new Promise<string>((done) => (resolve = done)));
      mocks.finishImagePick.mockResolvedValueOnce([]);
      const pending = picker.insertLocalImages();

      if (change === "selection") editor.setSelection(4);
      if (change === "document") editor.setValue("外部更新后");
      if (change === "workspace") workspaceRoot.value += "-moved";
      if (change === "note") note.value = "项目/计划/另一篇.md";
      if (change === "readonly") editor.setReadOnly(true);
      if (change === "composition") {
        const view = EditorView.findFromDOM(parent.querySelector(".cm-editor")!);
        expect(view).not.toBeNull();
        view!.contentDOM.dispatchEvent(new Event("compositionstart", { bubbles: true }));
        expect(editor.prepareInsertion()).toBeNull();
      }
      resolve("stale");
      await pending;

      expect(mocks.finishImagePick).toHaveBeenCalledOnce();
      expect(mocks.finishImagePick).toHaveBeenCalledWith("stale", "discard");
      expect(editor.getValue()).not.toContain("![](");
    },
  );

  it("正在中文组字时提前阻止选择器", async () => {
    const { editor, picker, parent } = openPicker();
    const view = EditorView.findFromDOM(parent.querySelector(".cm-editor")!);
    expect(view).not.toBeNull();
    view!.contentDOM.dispatchEvent(new Event("compositionstart", { bubbles: true }));
    expect(editor.prepareInsertion()).toBeNull();
    await picker.insertLocalImages();
    expect(mocks.pickImages).not.toHaveBeenCalled();
  });
});

function openExternalPicker() {
  const parent = document.body.appendChild(document.createElement("div"));
  const editor = createCodeMirrorAdapter({ parent, initial: "前测试后" });
  const documentId = ref("external-session-a");
  const pick = vi.fn<(id: string) => Promise<string | null>>();
  const finish =
    vi.fn<
      (
        id: string,
        ticket: string,
        action: "import" | "commit" | "discard",
      ) => Promise<{ relativePath: string }[]>
    >();
  const picker = mountPicker(() =>
    useLocalImagePicker({
      capture() {
        const id = documentId.value;
        return {
          insertion: editor.prepareInsertion(),
          current: () => documentId.value === id,
          pick: () => pick(id),
          finish: (ticket, action) => finish(id, ticket, action),
        };
      },
    }),
  );
  editor.setSelection(1, 3);
  cleanup.push(() => {
    editor.destroy();
    parent.remove();
  });
  return { documentId, editor, pick, finish, picker };
}

describe("外部文档本地图片选择", () => {
  it("按实际拖放位置捕获插入点，保留原选区内容并拒绝正文外落点", () => {
    const { editor } = openExternalPicker();
    const view = EditorView.findFromDOM(document.querySelector(".cm-editor")!)!;
    const origin = Object.getOwnPropertyDescriptor(document, "elementFromPoint");
    const hitTest = vi.fn().mockReturnValue(view.contentDOM);
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: hitTest });
    const positionAt = vi.spyOn(view, "posAtCoords").mockReturnValue(4);
    try {
      const point = { x: 150, y: 250 };
      const insertion = editor.prepareInsertion(point);
      expect(hitTest).toHaveBeenCalledWith(point.x, point.y);
      expect(positionAt).toHaveBeenCalledWith(point);
      expect(editor.getSelection()).toEqual({ from: 1, to: 3 });
      expect(insertion?.insert("\n![](拖放.png)\n")).toBe(true);
      expect(editor.getValue()).toBe("前测试后\n![](拖放.png)\n");
      editor.undo();
      expect(editor.getValue()).toBe("前测试后");
      hitTest.mockReturnValue(document.body);
      expect(editor.prepareInsertion(point)).toBeNull();
    } finally {
      positionAt.mockRestore();
      if (origin) Object.defineProperty(document, "elementFromPoint", origin);
      else Reflect.deleteProperty(document, "elementFromPoint");
    }
  });

  it("写入原笔记目录相对路径并提交票据，可在编辑器一次撤销", async () => {
    const { editor, pick, finish, picker } = openExternalPicker();
    pick.mockResolvedValue("external-choice");
    finish
      .mockResolvedValueOnce([
        { relativePath: "原图/合成 #.png" },
        { relativePath: "assets/images/导入(二).webp" },
      ])
      .mockResolvedValueOnce([]);
    await picker.insertLocalImages();

    expect(pick).toHaveBeenCalledExactlyOnceWith("external-session-a");
    expect(finish.mock.calls).toEqual([
      ["external-session-a", "external-choice", "import"],
      ["external-session-a", "external-choice", "commit"],
    ]);
    expect(editor.getValue()).toBe(
      "前\n![](%E5%8E%9F%E5%9B%BE/%E5%90%88%E6%88%90%20%23.png)\n\n" +
        "![](assets/images/%E5%AF%BC%E5%85%A5%28%E4%BA%8C%29.webp)\n后",
    );
    editor.undo();
    expect(editor.getValue()).toBe("前测试后");
  });

  it("取消原生选择零导入并拒绝重复打开选择器", async () => {
    const { editor, pick, finish, picker } = openExternalPicker();
    let cancel!: (value: null) => void;
    pick.mockReturnValueOnce(new Promise((resolve) => (cancel = resolve)));
    const pending = picker.insertLocalImages();
    expect(picker.pickingImage.value).toBe(true);
    await picker.insertLocalImages();
    cancel(null);
    await pending;

    expect(pick).toHaveBeenCalledTimes(1);
    expect(finish).not.toHaveBeenCalled();
    expect(editor.getValue()).toBe("前测试后");
    expect(picker.pickingImage.value).toBe(false);
  });

  it.each(["picker", "import"] as const)(
    "会话在 %s 阶段切换时使用原会话释放票据且保留新草稿",
    async (stage) => {
      const { documentId, editor, pick, finish, picker } = openExternalPicker();
      let choose!: (ticket: string) => void;
      let copied!: (paths: { relativePath: string }[]) => void;
      if (stage === "picker") {
        pick.mockReturnValueOnce(new Promise((resolve) => (choose = resolve)));
        finish.mockResolvedValueOnce([]);
      } else {
        pick.mockResolvedValueOnce("external-choice");
        finish
          .mockReturnValueOnce(new Promise((resolve) => (copied = resolve)))
          .mockResolvedValueOnce([]);
      }
      const pending = picker.insertLocalImages();
      if (stage === "import")
        await vi.waitFor(() =>
          expect(finish).toHaveBeenCalledExactlyOnceWith(
            "external-session-a",
            "external-choice",
            "import",
          ),
        );
      documentId.value = "external-session-b";
      editor.setValue("另一个外部文档的草稿");
      if (stage === "picker") choose("external-choice");
      else copied([{ relativePath: "assets/images/late.png" }]);
      await pending;

      const discard = ["external-session-a", "external-choice", "discard"];
      expect(finish.mock.calls).toEqual(
        stage === "picker"
          ? [discard]
          : [["external-session-a", "external-choice", "import"], discard],
      );
      expect(editor.getValue()).toBe("另一个外部文档的草稿");
      expect(picker.pickingImage.value).toBe(false);
    },
  );
});

it("只调整一个引用式图片并保留共享定义，定义变更后拒绝应用旧对话框", () => {
  const source =
    '# 图像\n\n![第一张][共同图]\n\n![第二张][共同图]\n\n[共同图]: <../附件/a%20%23.png> "共同说明"';
  const container = document.body.appendChild(document.createElement("div"));
  const onImageResize = vi.fn<(request: ImageResizeRequest) => void>();
  const editor = createCodeMirrorAdapter({
    parent: container,
    initial: source,
    notePath: "Inbox/note.md",
    workspaceId: "ws-test",
    onImageResize,
  });
  cleanup.push(() => {
    editor.destroy();
    container.remove();
  });

  function openFirstResize() {
    const widget = container.querySelector(".cm-image-widget")!;
    const image = widget.querySelector("img")!;
    Object.defineProperties(image, { naturalWidth: { value: 400 }, naturalHeight: { value: 200 } });
    image.dispatchEvent(new Event("load"));
    widget.querySelector<HTMLButtonElement>(".cm-image-resize")!.click();
    return onImageResize.mock.lastCall![0];
  }

  expect(container.querySelectorAll(".cm-image-widget img")).toHaveLength(2);
  expect(openFirstResize().apply(160)).toBe(true);
  const updated = editor.getValue();
  const tag = updated.split("\n")[2]!;
  expect(parseNoteImageTag(tag)).toMatchObject({ alt: "第一张", title: "共同说明", width: 160 });
  expect(updated.replace(tag, "![第一张][共同图]")).toBe(source);
  editor.undo();
  expect(editor.getValue()).toBe(source);

  const stale = openFirstResize();
  const replaced = source.replace("a%20%23.png", "b.png");
  editor.setValue(replaced);
  expect(stale.apply(180)).toBe(false);
  expect(editor.getValue()).toBe(replaced);
});

it("链接图片的 Ctrl+点击继续打开链接，查看按钮只打开大图", () => {
  const source = "前文\n\n[![示意图](../assets/local.png)](https://example.test/guide)";
  const parent = document.body.appendChild(document.createElement("div"));
  const onOpenLink = vi.fn();
  const onImageView = vi.fn();
  const editor = createCodeMirrorAdapter({
    parent,
    initial: source,
    notePath: "Inbox/note.md",
    workspaceId: "viewer-workspace",
    onOpenLink,
    onImageView,
  });
  cleanup.push(() => {
    editor.destroy();
    parent.remove();
  });

  const image = parent.querySelector<HTMLImageElement>(".cm-image-widget img")!;
  const control = parent.querySelector<HTMLButtonElement>(".cm-image-view")!;
  const ctrlClick = () =>
    new MouseEvent("mousedown", { bubbles: true, cancelable: true, ctrlKey: true });
  image.dispatchEvent(ctrlClick());
  expect(onOpenLink).toHaveBeenCalledOnce();
  expect(onOpenLink.mock.calls[0]?.[0]).toBe("https://example.test/guide");
  expect(onImageView).not.toHaveBeenCalled();
  control.dispatchEvent(ctrlClick());
  control.click();
  expect(onImageView).toHaveBeenCalledOnce();
  expect(onOpenLink).toHaveBeenCalledOnce();
  expect(editor.getValue()).toBe(source);
});

it("external inline images use their own session, keep display size and can open the existing image viewer", () => {
  const source = [
    "# 外部 Markdown",
    "",
    '![第一张](<./assets/中文%20%23.png> "图片标题")',
    "",
    '<img src="assets/second.webp" alt="第二张" width="180" />',
    "",
    "![禁止](../private.png)",
    "![远程](https://example.test/track.png)",
    "![禁止矢量](assets/unsafe.svg)",
  ].join("\n");
  const parent = document.body.appendChild(document.createElement("div"));
  const onImageView = vi.fn();
  const onImageMetadata = vi.fn();
  const onImageResize = vi.fn<(request: ImageResizeRequest) => void>();
  const editor = createCodeMirrorAdapter({
    parent,
    initial: source,
    notePath: "D:/external/记事.md",
    externalDocumentId: "external-viewer-id",
    onImageView,
    onImageMetadata,
    onImageResize,
  });
  cleanup.push(() => {
    editor.destroy();
    parent.remove();
  });

  const imgs = [...parent.querySelectorAll<HTMLImageElement>(".cm-image-widget img")];
  expect(imgs).toHaveLength(2);
  expect(imgs[0]?.title).toBe("图片标题");
  expect(imgs[1]?.width).toBe(180);
  expect(imgs.map((image) => image.alt)).toEqual(["第一张", "第二张"]);
  expect(
    imgs.map((image) => {
      const query = new URL(image.src).searchParams;
      expect([...query.keys()]).toEqual(["doc", "src"]);
      expect(query.get("doc")).toBe("external-viewer-id");
      return decodeURIComponent(query.get("src")!);
    }),
  ).toEqual(["assets/中文 #.png", "assets/second.webp"]);
  expect(parent.querySelector(".cm-image-details, [data-details-editable]")).toBeNull();
  expect(parent.querySelectorAll(".cm-image-error")).toHaveLength(3);

  const second = imgs[1]!.closest(".cm-image-widget")!;
  second.querySelector<HTMLButtonElement>(".cm-image-view")!.click();
  expect(onImageView).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      initialIndex: 1,
      items: imgs.map((image) => expect.objectContaining({ label: image.alt, url: image.src })),
    }),
  );
  expect(onImageMetadata).not.toHaveBeenCalled();
  expect(editor.getValue()).toBe(source);

  Object.defineProperties(imgs[1]!, {
    naturalWidth: { value: 500 },
    naturalHeight: { value: 250 },
  });
  imgs[1]!.dispatchEvent(new Event("load"));
  second.querySelector<HTMLButtonElement>(".cm-image-resize")!.click();
  expect(onImageResize.mock.lastCall![0].apply(220)).toBe(true);
  expect(parseNoteImageTag(editor.getValue().split("\n")[4]!)).toMatchObject({
    width: 220,
    src: "assets/second.webp",
    alt: "第二张",
  });
  editor.undo();
  expect(editor.getValue()).toBe(source);
});

function openImageMetadata(source: string) {
  const parent = document.body.appendChild(document.createElement("div"));
  const onImageMetadata = vi.fn<(request: ImageMetadataRequest) => void>();
  const editor = createCodeMirrorAdapter({
    parent,
    initial: source,
    notePath: "Inbox/note.md",
    workspaceId: "metadata-workspace",
    onImageMetadata,
  });
  cleanup.push(() => {
    editor.destroy();
    parent.remove();
  });
  const button = parent.querySelector<HTMLButtonElement>(".cm-image-details")!;
  button.click();
  return { editor, parent, request: onImageMetadata.mock.lastCall![0] };
}

function interceptImageDecode() {
  type PendingImage = {
    image: SyntheticImage;
    succeed: () => void;
    fail: () => void;
  };
  const pending: PendingImage[] = [];
  class SyntheticImage {
    src = "";
    naturalWidth = 640;
    naturalHeight = 480;

    decode() {
      return new Promise<void>((resolve, reject) => {
        pending.push({ image: this, succeed: resolve, fail: () => reject(new Error("decode")) });
      });
    }

    removeAttribute(name: string) {
      if (name === "src") this.src = "";
    }
  }
  vi.stubGlobal("Image", SyntheticImage);
  cleanup.push(() => vi.unstubAllGlobals());
  return pending;
}

it("编辑链接图片只更新一个引用，目标图片读通后提交并可撤销", async () => {
  const pending = interceptImageDecode();
  const source = [
    "保留选区",
    "",
    '[![旧说明][图]](https://example.test/guide "链接标题")',
    "![另一处][图]",
    "",
    '[图]: <../assets/原%20图.png> "原图标题"',
  ].join("\n");
  const { editor, parent, request } = openImageMetadata(source);
  expect(request.fields).toEqual({ alt: "旧说明", title: "原图标题", path: "../assets/原 图.png" });

  const controller = new AbortController();
  const applying = request.apply(
    { alt: "新说明", title: "新标题", path: "../assets/新 #1.png" },
    controller.signal,
  );
  expect(pending).toHaveLength(1);
  const url = new URL(pending[0]!.image.src);
  expect(url.hostname).toBe("qnasset.localhost");
  expect(url.searchParams.get("note")).toBe("Inbox/note.md");
  expect(url.searchParams.get("ws")).toBe("metadata-workspace");
  expect(decodeURIComponent(url.searchParams.get("src")!)).toBe("../assets/新 #1.png");
  expect(editor.getValue()).toBe(source);
  pending[0]!.succeed();
  expect(await applying).toBe("ok");

  const changed = editor.getValue();
  expect(changed.split("\n")[2]).toContain('](https://example.test/guide "链接标题")');
  expect(changed.split("\n")[2]).toContain("![新说明]");
  expect(changed.split("\n").slice(3)).toEqual(source.split("\n").slice(3));
  expect(
    parent.querySelector('.cm-md-link[data-href="https://example.test/guide"]'),
  ).not.toBeNull();
  editor.undo();
  expect(editor.getValue()).toBe(source);
});

it("取消、无法解码或文档变化期间不会提交新的图片路径", async () => {
  const pending = interceptImageDecode();
  const source = "前文\n\n![原图](../assets/a.png)";
  const { editor, request } = openImageMetadata(source);
  const replacing = { ...request.fields, path: "../assets/b.png" };

  const canceled = new AbortController();
  const first = request.apply(replacing, canceled.signal);
  canceled.abort();
  expect(await first).toBe("stale");
  expect(pending[0]!.image.src).toBe("");
  pending[0]!.succeed();
  await Promise.resolve();
  expect(editor.getValue()).toBe(source);

  const retry = new AbortController();
  const failed = request.apply(replacing, retry.signal);
  pending[1]!.fail();
  expect(await failed).toBe("missing-image");
  expect(editor.getValue()).toBe(source);

  const stale = request.apply(replacing, retry.signal);
  editor.setValue(source + "\n\n新正文");
  pending[2]!.succeed();
  expect(await stale).toBe("stale");
  expect(editor.getValue()).toBe(source + "\n\n新正文");
});

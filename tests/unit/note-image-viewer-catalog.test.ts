import { expect, it } from "vitest";
import { createEditorState } from "@/features/editor/editor-adapter";
import { noteImageViewerItems } from "@/features/editor/markdown/note-image-viewer";

const notePath = "Inbox/检查记录.md";
const workspaceId = "viewer-fixture";

it("按正文顺序收录可查看的图片，包含视区外、引用式、HTML 和表格图片", () => {
  const markdown = [
    "![截图](../assets/截图%20%23.png)",
    "",
    '<img src="../assets/long.webp" alt="长图" width="220" />',
    "",
    ...Array.from({ length: 600 }, (_, row) => `第 ${row + 1} 行正文\n`),
    "![引用][image]",
    "",
    "| 名称 | 图片 |",
    "| --- | --- |",
    "| 示意 | ![表格图](../assets/table.gif) |",
    "",
    "[image]: ../assets/reference.jpeg",
  ].join("\n");
  const items = noteImageViewerItems(createEditorState(markdown), notePath, workspaceId);
  expect(items.map(({ label }) => label)).toEqual(["截图", "长图", "引用", "表格图"]);
  expect(items.map(({ from }) => from)).toEqual(
    ["![截图]", "<img", "![引用]", "![表格图]"].map((start) => markdown.indexOf(start)),
  );
  for (const { url } of items) {
    const parsed = new URL(url);
    expect(parsed.hostname).toBe("qnasset.localhost");
    expect(parsed.searchParams.get("ws")).toBe(workspaceId);
    expect(parsed.searchParams.get("note")).toBe(notePath);
  }
});

it("不会把代码、公式、YAML、远程或越界路径当作可查看的本地图片", () => {
  const markdown = [
    "---",
    'cover: "![元数据](../assets/front.png)"',
    "---",
    "",
    "```md",
    "![代码](../assets/fence.png)",
    "```",
    "",
    String.raw`$x+\text{![行内公式](../assets/inline.png)}$`,
    "",
    "$$",
    "![公式块](../assets/math.png)",
    "$$",
    "",
    "![远程](https://example.test/remote.png)",
    "![绝对](/absolute.png)",
    "![越界](../../outside.png)",
    "![越界编码](%2e%2e/%2e%2e/outside.png)",
    "![私有](../.quicknote/secret.png)",
    "![非光栅](../assets/vector.svg)",
    "![实际图片](../assets/valid.bmp)",
  ].join("\n");
  const state = createEditorState(markdown);
  expect(noteImageViewerItems(state, notePath, workspaceId).map(({ label }) => label)).toEqual([
    "实际图片",
  ]);
  expect(noteImageViewerItems(state, notePath, null)).toEqual([]);
});

it("external catalogs use their document session and exclude escaped or non-raster paths", () => {
  const markdown = [
    "![直属](./assets/合成%20%23.png)",
    "",
    '<img src="images/宽图.webp" alt="宽图" width="240" />',
    "",
    "![引用][external]",
    "![父目录](../outside.png)",
    "![编码父目录](pictures/%2e%2e/hidden.png)",
    "![编码分隔符](pictures%2fescaped.png)",
    "![绝对地址](/outside.png)",
    "![网络图](https://example.test/track.png)",
    "![伪造协议](http://qnasset.localhost/?doc=other)",
    "![隐藏目录](.git/inside.png)",
    "![Windows 保留名称](AUX.png)",
    "![矢量](images/vector.svg)",
    "",
    "[external]: ./assets/referenced.bmp",
  ].join("\n");
  const state = createEditorState(markdown);
  const path = "D:\\outside\\未导入.md";
  const items = noteImageViewerItems(state, path, null, "external id&scope");
  expect(items.map(({ label }) => label)).toEqual(["直属", "宽图", "引用"]);
  expect(
    items.map(({ url }) => {
      const target = new URL(url);
      expect(target.origin).toBe("http://qnasset.localhost");
      expect([...target.searchParams.keys()]).toEqual(["doc", "src"]);
      expect(target.searchParams.get("doc")).toBe("external id&scope");
      return decodeURIComponent(target.searchParams.get("src")!);
    }),
  ).toEqual(["assets/合成 #.png", "images/宽图.webp", "assets/referenced.bmp"]);
  expect(noteImageViewerItems(state, path, null)).toEqual([]);
});

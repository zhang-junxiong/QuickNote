// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderMermaidDiagram } from "@/features/editor/markdown/diagram-render";
import {
  renderReferenceDocument,
  type ReferenceDocument,
} from "@/features/editor/reference-document";

vi.mock("@/features/editor/markdown/diagram-render", () => ({ renderMermaidDiagram: vi.fn() }));

const png =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRuoAAAAASUVORK5CYII=";

const diagram =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><text>本地图表</text></svg>';
const diagramData = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(diagram)}`;

async function fragment(
  markdown: string,
  options: Partial<Omit<ReferenceDocument, "markdown">> = {},
) {
  const html = await renderReferenceDocument({
    key: "workspace:test/guide/reference.md",
    title: "参照标题",
    notePath: "guide/reference.md",
    markdown,
    ...options,
  });
  const template = document.createElement("template");
  template.innerHTML = html;
  return { html, content: template.content };
}

function destinations(content: DocumentFragment) {
  return Object.fromEntries(
    Array.from(content.querySelectorAll("a[href]"), (link) => [
      link.textContent,
      link.getAttribute("href"),
    ]),
  );
}

beforeEach(() => vi.clearAllMocks());

describe("reference Markdown fragment", () => {
  it("renders the reusable body with hierarchical headings, anchors, lists, tables, math and an inert Mermaid image", async () => {
    vi.mocked(renderMermaidDiagram).mockResolvedValueOnce({
      ok: true,
      svg: diagram,
      dataUrl: diagramData,
    });
    const { html, content } = await fragment(
      [
        "# 主节",
        "[TOC]",
        "## 下级",
        '<a id="manual-anchor"></a>',
        "1. 父级\n   1. 子级",
        "| 甲 | 乙 |\n| --- | --- |\n| 一 | 二 |",
        "$x^2$",
        "```mermaid\nflowchart LR\n  A --> B\n```",
        "标记[^一]\n\n[^一]: 注释内容",
      ].join("\n\n"),
      { includeHeadingNumbers: true },
    );
    expect(html).not.toMatch(/<!doctype|<(?:html|head|body|style|script|iframe)(?=\s|>)/i);
    expect(content.querySelector("h1 [data-heading-number]")?.textContent).toBe("1");
    expect(content.querySelector("h2 [data-heading-number]")?.textContent).toBe("1.1");
    expect(content.querySelector("nav a")?.getAttribute("href")).toBe("#%E4%B8%BB%E8%8A%82");
    expect(content.querySelector("span#manual-anchor")).not.toBeNull();
    expect(content.querySelector("ol ol li")?.textContent).toContain("子级");
    expect(content.querySelector("table tbody td")?.textContent).toBe("一");
    expect(content.querySelector("math")).not.toBeNull();
    expect(content.querySelector("figure img")?.getAttribute("src")).toBe(diagramData);
    expect(content.querySelector("svg")).toBeNull();
    expect(content.querySelector('[role="doc-endnotes"]')?.textContent).toContain("注释内容");
  });

  it("admits only guarded resource links and escapes active raw HTML", async () => {
    const readImage = vi.fn(async () => png);
    const { content } = await fragment(
      [
        '<a id="manual"></a>',
        "[本页](#manual) [同页](./reference.md#manual) [文档](../其他.md#第二节) [省略](../target) [附件](../assets/%E6%89%8B%E5%86%8C.pdf) [网页](https://example.test/page)",
        "[脚本](javascript:execute) [数据](data:text/html,code) [文件](file:///D:/notes/secret.md) [远程](//origin.invalid/folder.md) [越界](../../outside.md) [编码越界](..%2Fsecret.md)",
        "<script>attemptScript()</script>",
        '<style>@import "https://origin.invalid/style";</style>',
        '<iframe src="https://origin.invalid/frame"></iframe>',
        '<img src="https://origin.invalid/raw.png" onerror="attemptEvent()">',
        '<svg onload="attemptSvg()"></svg>',
        "![本地图](./assets/图%23%25.png) ![远程图片](https://origin.invalid/image.png) ![越界图片](../../outside.png) ![伪装](./assets/unsafe.svg)",
      ].join("\n\n"),
      { readImage },
    );
    expect(destinations(content)).toEqual({
      本页: "#manual",
      同页: "#manual",
      文档: "../%E5%85%B6%E4%BB%96.md#%E7%AC%AC%E4%BA%8C%E8%8A%82",
      省略: "../target",
      附件: "../assets/%E6%89%8B%E5%86%8C.pdf",
      网页: "https://example.test/page",
    });
    expect(
      content.querySelector("script, style, iframe, svg, [onload], [onerror], [srcset]"),
    ).toBeNull();
    expect(content.textContent).toContain("attemptScript()");
    expect(content.textContent).toContain('<iframe src="https://origin.invalid/frame">');
    expect(content.querySelectorAll("img")).toHaveLength(1);
    expect(content.querySelector("img")?.getAttribute("src")).toBe(png);
    expect(readImage.mock.calls).toEqual([["assets/%E5%9B%BE%23%25.png"]]);
  });

  it("preserves only supported external note links and uses its bound image reader for descendants", async () => {
    const readImage = vi.fn(async () => png);
    const { content } = await fragment(
      [
        '<a id="section"></a>',
        "[自身](./reference.md#section) [上一级笔记](../guide.md#part) [附近附件](docs/manual.pdf) [越界附件](../manual.pdf) [绝对文件](file:///C:/secret.md)",
        "![图](./images/图.png) ![上级图片](../outside.png)",
      ].join("\n\n"),
      { notePath: "C:\\isolated\\reference.md", readImage },
    );
    expect(destinations(content)).toEqual({
      自身: "#section",
      上一级笔记: "../guide.md#part",
      附近附件: "docs/manual.pdf",
    });
    expect(readImage.mock.calls).toEqual([["images/%E5%9B%BE.png"]]);
    expect(content.querySelectorAll("img")).toHaveLength(1);
  });

  it("limits per-render image reads and rejects non-raster data returned by the reader", async () => {
    const readImage = vi.fn(async (href: string) => (href === "0.png" ? diagramData : png));
    const source = Array.from({ length: 67 }, (_, index) => `![图 ${index}](${index}.png)`).join(
      "\n\n",
    );
    const { content } = await fragment(source, { readImage });
    expect(readImage).toHaveBeenCalledTimes(64);
    expect(content.querySelectorAll("img")).toHaveLength(63);
    expect(content.querySelectorAll(".qn-image-missing")).toHaveLength(4);
    expect(content.querySelector(`img[src^="data:image/svg+xml"]`)).toBeNull();
  });
});

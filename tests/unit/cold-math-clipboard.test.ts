// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { mathRendererReady } from "@/features/editor/markdown/math-render";
import { tableClipboardPayload } from "@/features/editor/markdown/table-clipboard";
import {
  markdownToClipboardHtml,
  clipboardHtmlToMarkdown,
} from "@/features/editor/markdown/rich-clipboard";
const runtime = vi.hoisted(() => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { gate, release };
});
vi.mock("@/features/editor/markdown/math-runtime", async (original) => {
  await runtime.gate;
  return original();
});
it("round-trips synchronous cold clipboard formulas without losing or doubling backslashes", async () => {
  expect(mathRendererReady()).toBe(false);
  const formula = String.raw`$\frac{x}{y}$`;
  const table = tableClipboardPayload(
    [
      ["标题", formula],
      ["内容", "左\\|右"],
    ],
    true,
    {},
  );
  expect(clipboardHtmlToMarkdown(table.html, document)).toBe(
    `| 标题 | ${formula} |\n| --- | --- |\n| 内容 | 左\\|右 |`,
  );
  const source = `正文 ${formula}\n\n$$\n\\sqrt{x}\n$$\n\n脚注[^f]\n\n[^f]: ${formula}`;
  const html = markdownToClipboardHtml(source);
  expect(clipboardHtmlToMarkdown(html, document)).toBe(source);
  expect(mathRendererReady()).toBe(false);
  const quoted = String.raw`$\text{<img src=x onerror=alert(1)> & " '}$`;
  const fragment = new DOMParser().parseFromString(markdownToClipboardHtml(quoted), "text/html");
  expect(fragment.querySelector("img,script,[onerror]")).toBeNull();
  expect(fragment.querySelector('annotation[encoding="application/x-tex"]')?.textContent).toBe(
    quoted.slice(1, -1),
  );
  runtime.release();
  const { loadMathRenderer } = await import("@/features/editor/markdown/math-render");
  expect(await loadMathRenderer()).toBe(true);
});

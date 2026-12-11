// @vitest-environment jsdom

import { beforeAll, expect, it } from "vitest";
import { loadMathRenderer, renderMath } from "@/features/editor/markdown/math-render";
beforeAll(async () => {
  expect(await loadMathRenderer()).toBe(true);
});
import {
  displayMathAt,
  inlineMathAt,
  scanMarkdownMath,
} from "@/features/editor/markdown/math-syntax";

it("uses source offsets for multiple inline formulas without swallowing currency or escapes", () => {
  const source = [
    "费用 $20,000 和 $30,000，数学 $2+2$。",
    "字面 \\$x\\$ 和 $ x$、 $x $ 及 $x$5。",
    "比较 $\\text{价格\\$20}$ 和 $\\alpha+\\beta$。",
    "跨行 $x\ny$ 不参与行内渲染。",
  ].join("\n");
  const math = scanMarkdownMath(source);
  expect(math.map(({ tex }) => tex)).toEqual(["2+2", "\\text{价格\\$20}", "\\alpha+\\beta"]);
  for (const { from, to, bodyFrom, bodyTo, tex, display } of math) {
    expect(display).toBe(false);
    expect(source.slice(from, to)).toBe("$" + tex + "$");
    expect(source.slice(bodyFrom, bodyTo)).toBe(tex);
  }
  expect(inlineMathAt("$x$", 0, 2)).toBeNull();
});

it("locates standalone display formulas with CRLF, indentation and an exact range", () => {
  const source = "标题\r\n  $$ \r\n  \\frac{a}{b}\r\n  + c\r\n  $$\r\n尾部";
  const open = source.indexOf("  $$");
  const formula = displayMathAt(source, open)!;
  expect(formula.display).toBe(true);
  expect(source.slice(formula.from, formula.to)).toBe("  $$ \r\n  \\frac{a}{b}\r\n  + c\r\n  $$");
  expect(source.slice(formula.bodyFrom, formula.bodyTo)).toBe("  \\frac{a}{b}\r\n  + c");
  expect(formula.tex).toBe("\\frac{a}{b}\r\n  + c");
  expect(scanMarkdownMath(source)).toEqual([formula]);
  expect(displayMathAt(source, open, formula.bodyTo)).toBeNull();
  expect(displayMathAt("$$\n\n$$", 0)).toBeNull();
  expect(displayMathAt("$$\nx\n\ny\n$$", 0)).toBeNull();
  expect(displayMathAt("$$x$$", 0)).toBeNull();
});

it("does not read formulas from Markdown fences, code spans, link metadata, or raw HTML", () => {
  const source = [
    "# $标题$",
    "",
    "`$inline-code$` $visible$.",
    "",
    "```md",
    "$fenced$",
    "$$",
    "y",
    "$$",
    "```",
    "",
    "    $indented$",
    "",
    '[$label$](https://example.test/$url$ "$linktitle$")',
    "",
    "[src]: https://example.test/$reference$",
    "",
    "<https://example.test/$autolink$>",
    "",
    "<!-- $hidden$ -->",
    "",
    "<div>",
    "$html$",
    "</div>",
    "",
    "匹配 $x$ 跨过 `$not-TeX$` 后的 $y$。",
  ].join("\n");
  expect(scanMarkdownMath(source).map(({ tex }) => tex)).toEqual([
    "标题",
    "visible",
    "label",
    "x",
    "y",
  ]);
});

it("does not replace whole lines inside a list or quote, while preserving their inline math", () => {
  expect(
    scanMarkdownMath(
      [
        "- 引用 $list$",
        "  $$",
        "  nested",
        "  $$",
        "",
        "> $quote$",
        "> $$",
        "> nested",
        "> $$",
        "",
        "$$",
        "outside",
        "$$",
      ].join("\n"),
    ).map(({ tex, display }) => [tex, display]),
  ).toEqual([
    ["list", false],
    ["quote", false],
    ["outside", true],
  ]);
});

it("gives an already-open display formula precedence over its Markdown-looking TeX text", () => {
  const source = [
    "$$",
    "\\text{<A>} + \\text{`code-looking`}",
    "$$",
    "",
    "`$still literal$` and $y$",
  ].join("\n");
  expect(scanMarkdownMath(source).map(({ tex, display }) => [tex, display])).toEqual([
    ["\\text{<A>} + \\text{`code-looking`}", true],
    ["y", false],
  ]);
});

function parseMath(html: string) {
  return new DOMParser().parseFromString(html, "text/html");
}

it("emits real nested MathML with Chinese text and an accessible inline editor form", () => {
  const tex = String.raw`\frac{1}{\frac{2}{x}}+\text{中文样本}`;
  const display = parseMath(renderMath(tex, true, "mathml")!);
  expect(display.querySelector("math")?.getAttribute("display")).toBe("block");
  expect(display.querySelectorAll("mfrac")).toHaveLength(2);
  expect(display.querySelector("mtext")?.textContent).toBe("中文样本");
  expect(display.querySelector(".katex-html")).toBeNull();
  const inline = parseMath(renderMath(tex, false)!);
  expect(inline.querySelector("math")).not.toBeNull();
  expect(inline.querySelector(".katex-html")?.getAttribute("aria-hidden")).toBe("true");
});

it("keeps TeX macros local and rejects unbounded, invalid or empty expressions", () => {
  expect(renderMath(String.raw`\gdef\quicknoteMacro{x}\quicknoteMacro`, false)).not.toBeNull();
  expect(renderMath(String.raw`\quicknoteMacro`, false)).toBeNull();
  expect(renderMath(String.raw`\def\X{\X}\X`, false)).toBeNull();
  expect(renderMath(String.raw`\frac{1}{`, false)).toBeNull();
  expect(renderMath(" ", false)).toBeNull();
  expect(renderMath("x+".repeat(9000), false)).toBeNull();
});

it("untrusted TeX cannot create live links, external resources, or arbitrary HTML attributes", () => {
  const html = renderMath(
    String.raw`\href{javascript:alert(1)}{x}+\includegraphics{https://example.test/pixel.png}+\htmlClass{custom-math-class}{y}`,
    false,
  );
  if (!html) return;
  const result = parseMath(html);
  expect(
    result.querySelector("script, iframe, object, img, [href], [src], .custom-math-class"),
  ).toBeNull();
});

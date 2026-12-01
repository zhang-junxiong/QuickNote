import { GFM, parser } from "@lezer/markdown";
import MarkdownIt from "markdown-it";
import { describe, expect, it } from "vitest";
import { useMarkdownFootnotes } from "@/features/editor/markdown/markdown-it-footnotes";
import { useMarkdownMath } from "@/features/editor/markdown/markdown-it-math";
import {
  scriptSpanAt,
  typographicNodeTags,
  typographicSyntaxExtension,
  useMarkdownTypography,
} from "@/features/editor/markdown/typographic-syntax";

const syntax = parser.configure([GFM, typographicSyntaxExtension]);
const html = new MarkdownIt({ html: false });
useMarkdownTypography(html);
useMarkdownMath(html);
useMarkdownFootnotes(html);

function typedSpans(source: string) {
  const spans: Array<{ name: string; source: string; marks: string[] }> = [];
  syntax.parse(source).iterate({
    enter({ name, from, to, node }) {
      if (Object.hasOwn(typographicNodeTags, name)) {
        spans.push({
          name,
          source: source.slice(from, to),
          marks: node
            .getChildren("TypographicMark")
            .map((mark) => source.slice(mark.from, mark.to)),
        });
      }
    },
  });
  return spans;
}

describe("shared typographic markup", () => {
  it("retains semantic nested Markdown and exact Unicode source offsets", () => {
    const source = "前缀😀 ==**重点**与<u>下划线</u>==，H~2~O、x^2^ 和 ~~划掉~~。";
    expect(typedSpans(source)).toEqual([
      { name: "Highlight", source: "==**重点**与<u>下划线</u>==", marks: ["==", "=="] },
      { name: "Underline", source: "<u>下划线</u>", marks: ["<u>", "</u>"] },
      { name: "Subscript", source: "~2~", marks: ["~", "~"] },
      { name: "Superscript", source: "^2^", marks: ["^", "^"] },
    ]);
    expect(html.renderInline(source)).toBe(
      "前缀😀 <mark><strong>重点</strong>与<u>下划线</u></mark>，H<sub>2</sub>O、x<sup>2</sup> 和 <s>划掉</s>。",
    );
  });

  it("supports Typora’s escaped spaces and does not alter ordinary backslash text", () => {
    const source = String.raw`段落 X~长\ 名\~称~和 Y^**2**\ 项^、\ 文本`;
    const escapes: string[] = [];
    syntax.parse(source).iterate({
      enter({ name, from, to }) {
        if (name === "TypographicEscape") escapes.push(source.slice(from, to));
      },
    });
    expect(escapes).toEqual(["\\", "\\", "\\"]);
    expect(html.renderInline(source)).toBe(
      "段落 X<sub>长 名~称</sub>和 Y<sup><strong>2</strong> 项</sup>、\\ 文本",
    );
    expect(scriptSpanAt("x^raw space^", 1)).toBeNull();
    expect(scriptSpanAt("x^last^", 1, 6)).toBeNull();
  });

  it("keeps code, URLs, escaped and malformed delimiters available as literal text", () => {
    const source =
      String.raw`\==escaped==，===runs===，^^twice^^，\~literal\~、\^literal\^，` +
      "`~code~ ==sample== <u>x</u>`，[链接](<notes.md?x=~x~&h===x==>)，~word space~";
    expect(typedSpans(source)).toEqual([]);
    const output = html.renderInline(source);
    expect(output).toContain("<code>~code~ ==sample== &lt;u&gt;x&lt;/u&gt;</code>");
    expect(output).toContain('href="notes.md?x=~x~&amp;h===x=="');
    expect(output).not.toMatch(/<(?:mark|u|sub|sup|s)>/u);
    const labeled = "[==强调== <u>字</u>](note.md)";
    expect(html.renderInline(labeled)).toBe('<a href="note.md"><mark>强调</mark> <u>字</u></a>');
    expect(typedSpans(labeled).map(({ name }) => name)).toEqual(["Highlight", "Underline"]);
  });

  it("only converts attribute-free whitelisted tags and preserves unmatched pairs", () => {
    const source =
      "<mark>甲</mark> <SUB>乙</sub> <sup>丙</SUP> <ins>丁</ins> " +
      '<u onmouseover="x()">属性</u> <u>错配</ins> <script>危险</script>';
    expect(typedSpans(source).map(({ name }) => name)).toEqual([
      "Highlight",
      "Subscript",
      "Superscript",
      "Underline",
    ]);
    const output = html.renderInline(source);
    expect(output).toContain("<mark>甲</mark> <sub>乙</sub> <sup>丙</sup> <u>丁</u>");
    expect(output).toContain("&lt;u onmouseover=&quot;x()&quot;&gt;属性&lt;/u&gt;");
    expect(output).toContain("&lt;u&gt;错配&lt;/ins&gt; &lt;script&gt;危险&lt;/script&gt;");
  });

  it("does not steal the footnote caret or consume neighboring formula and strike delimiters", () => {
    const source = "正文[^注] x^2^ $x^2+1$ ~~strike~~ 和 [^带^号]。\n\n[^注]: 脚注内容";
    expect(typedSpans(source)).toEqual([{ name: "Superscript", source: "^2^", marks: ["^", "^"] }]);
    const output = html.render(source);
    expect(output).toContain('role="doc-noteref"');
    expect(output).toContain("<sup>2</sup>");
    expect(output).toContain("<math");
    expect(output).toContain("<s>strike</s>");
    expect(output).toContain("[^带^号]");
  });
});

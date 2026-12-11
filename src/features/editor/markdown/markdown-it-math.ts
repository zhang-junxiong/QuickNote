import type MarkdownIt from "markdown-it";
import { mathRendererReady, renderMath, renderMathSource } from "./math-render";
import { inlineMathToken, blockMathToken, useMarkdownMathSyntax } from "./markdown-it-math-syntax";
export { inlineMathToken, containsMathTokens } from "./markdown-it-math-syntax";

/** Add rendering to the shared, worker-safe formula grammar. */
export function useMarkdownMath(parser: InstanceType<typeof MarkdownIt>) {
  useMarkdownMathSyntax(parser);
  const escape = parser.utils.escapeHtml;
  parser.renderer.rules[inlineMathToken] = (tokens, index) => {
    const tex = tokens[index]!.content;
    const math = renderMath(tex, false, "mathml");
    return (
      math ??
      (!mathRendererReady() ? renderMathSource(tex, false) : `<code>${escape(`$${tex}$`)}</code>`)
    );
  };
  parser.renderer.rules[blockMathToken] = (tokens, index) => {
    const tex = tokens[index]!.content;
    const math =
      renderMath(tex, true, "mathml") ??
      (!mathRendererReady() ? renderMathSource(tex, true) : null);
    return math
      ? `<div class="qn-math-block">${math}</div>\n`
      : `<pre><code>${escape(`$$\n${tex}\n$$`)}</code></pre>\n`;
  };
}

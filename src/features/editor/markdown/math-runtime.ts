import katex from "katex";
import "katex/dist/katex.min.css";

export type MathOutput = "htmlAndMathml" | "mathml";

const maxTexLength = 16 * 1024;

/** Render LaTeX offline. The caller keeps the original Markdown when preview is unavailable. */
export function renderMath(
  tex: string,
  display: boolean,
  output: MathOutput = "htmlAndMathml",
): string | null {
  if (tex.length > maxTexLength || !tex.trim()) return null;
  try {
    return katex.renderToString(tex, {
      displayMode: display,
      output,
      throwOnError: true,
      // Allow text such as \text{样本} without enabling HTML or network commands.
      strict: "ignore",
      trust: false,
      maxSize: 40,
      maxExpand: 1000,
      macros: {},
    });
  } catch {
    // Parser errors may include raw TeX. Keep the original source visible and private.
    return null;
  }
}

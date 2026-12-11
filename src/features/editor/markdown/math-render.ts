export type MathOutput = "htmlAndMathml" | "mathml";
type Renderer = typeof import("./math-runtime").renderMath;
let renderer: Renderer | undefined;
let loading: Promise<boolean> | undefined;

/** No runtime or fonts are loaded until a document actually needs formula rendering. */
export function loadMathRenderer(): Promise<boolean> {
  if (renderer) return Promise.resolve(true);
  return (loading ??= import("./math-runtime")
    .then((module) => {
      renderer = module.renderMath;
      return true;
    })
    .catch(() => false)
    .finally(() => {
      loading = undefined;
    }));
}

export function mathRendererReady() {
  return renderer !== undefined;
}

/** Synchronous clipboard/parsers retain source while the visible preview is loading. */
export function renderMath(
  tex: string,
  display: boolean,
  output: MathOutput = "htmlAndMathml",
): string | null {
  if (tex.length > 16 * 1024 || !tex.trim()) return null;
  if (!renderer) {
    void loadMathRenderer();
    return null;
  }
  return renderer(tex, display, output);
}

export async function renderMathAsync(
  tex: string,
  display: boolean,
  output: MathOutput = "htmlAndMathml",
) {
  if (tex.length > 16 * 1024 || !tex.trim()) return null;
  return (await loadMathRenderer()) ? renderMath(tex, display, output) : null;
}

/** Preserve TeX semantics in synchronous clipboard HTML while the optional renderer loads. */
export function renderMathSource(tex: string, display: boolean): string {
  const escaped = tex.replace(
    /[&<>"']/g,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!,
  );
  return `<math xmlns="http://www.w3.org/1998/Math/MathML"${display ? ' display="block"' : ""}><semantics><mtext>${escaped}</mtext><annotation encoding="application/x-tex">${escaped}</annotation></semantics></math>`;
}

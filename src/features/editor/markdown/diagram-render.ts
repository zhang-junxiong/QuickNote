import mermaidScript from "@mermaid-js/tiny/dist/mermaid.tiny.js?url&no-inline";
import frameScript from "./diagram-frame.js?url&no-inline";
import { sanitizeMermaidSvg } from "./diagram-svg";

export type MermaidDiagramResult =
  { ok: true; svg: string; dataUrl: string } | { ok: false; message: string };

type FrameReply = { ready?: boolean; svg?: string };

const frameProtocol = "quicknote-mermaid";
const responseTimeout = 12_000;
const unavailable = "图表渲染暂不可用。";
let diagramFrame: { element: HTMLIFrameElement; ready: Promise<FrameReply | null> } | undefined;
let requestId = 0;

function waitForFrame(frame: HTMLIFrameElement, id: number): Promise<FrameReply | null> {
  return new Promise((resolve) => {
    const timeout = window.setTimeout(() => complete(null), responseTimeout);
    function complete(reply: FrameReply | null) {
      window.removeEventListener("message", receive);
      window.clearTimeout(timeout);
      resolve(reply);
    }
    function receive(event: MessageEvent) {
      if (
        event.origin === window.location.origin &&
        event.source === frame.contentWindow &&
        event.data?.protocol === frameProtocol &&
        event.data.id === id
      ) {
        complete(event.data as FrameReply);
      }
    }
    window.addEventListener("message", receive);
  });
}

function createDiagramFrame() {
  const frame = document.createElement("iframe");
  const renderer = new URL(mermaidScript, document.baseURI);
  const bridge = new URL(frameScript, document.baseURI);
  // Mermaid's renderers query their own document. The frame loads only packaged scripts,
  // blocks all external resources, and cannot navigate the application or open popups.
  frame.setAttribute("sandbox", "allow-scripts allow-same-origin");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  frame.title = "Mermaid";
  frame.style.cssText =
    "position:fixed;top:0;left:-20000px;width:1200px;height:800px;visibility:hidden;";
  const scriptSources = [renderer, bridge].map((url) => `${url.origin}${url.pathname}`).join(" ");
  const csp = `default-src 'none'; script-src ${scriptSources}; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'`;
  const escapeAttribute = (value: string) =>
    value.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
  frame.srcdoc = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${escapeAttribute(csp)}"></head><body><script src="${escapeAttribute(renderer.href)}"></script><script src="${escapeAttribute(bridge.href)}"></script></body></html>`;
  const ready = waitForFrame(frame, 0);
  document.body.append(frame);
  return { element: frame, ready };
}

/** Exclude Mermaid features that can override renderer settings or request external resources. */
export function mermaidSourceProblem(source: string): string | null {
  if (source.length > 16 * 1024 || source.split("\n").length > 150) {
    return "图表内容太长，请拆分后重试。";
  }
  if (
    /^---\s*$/m.test(source) ||
    /%%\s*\{/.test(source) ||
    /(?:^|[;\n])\s*(?:click|links?)\s+/i.test(source) ||
    /@\s*\{[^}]*\b(?:img|icon)\s*:/is.test(source) ||
    /<\s*(?:img|image|link|object|iframe|script|style)\b|\burl\s*\(|@import\b/i.test(source)
  ) {
    return "Mermaid 图表不支持自定义配置、外部资源或交互链接。";
  }
  const firstLine = source
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line && !line.startsWith("%%"));
  if (!firstLine || !/^(?:flowchart|graph|sequenceDiagram)(?=\s|;|$)/.test(firstLine)) {
    return "支持流程图（flowchart、graph）和时序图（sequenceDiagram）。";
  }
  return null;
}

/** Render a Markdown Mermaid block as a standalone, inert SVG image. */
export async function renderMermaidDiagram(markdown: string): Promise<MermaidDiagramResult> {
  const source = markdown.replace(/\r\n?/g, "\n").trim();
  const problem = mermaidSourceProblem(source);
  if (problem) return { ok: false, message: problem };

  try {
    const frame = (diagramFrame ??= createDiagramFrame());
    if (!(await frame.ready)?.ready || !frame.element.contentWindow) {
      frame.element.remove();
      if (diagramFrame === frame) diagramFrame = undefined;
      return { ok: false, message: unavailable };
    }

    const id = ++requestId;
    const pending = waitForFrame(frame.element, id);
    frame.element.contentWindow.postMessage(
      { protocol: frameProtocol, id, source },
      window.location.origin,
    );
    const reply = await pending;
    if (!reply) return { ok: false, message: unavailable };
    if (typeof reply.svg !== "string") {
      return { ok: false, message: "无法渲染图表，请检查 Mermaid 语法。" };
    }

    const svg = sanitizeMermaidSvg(reply.svg);
    if (!svg) return { ok: false, message: "无法生成图表预览。" };
    return {
      ok: true,
      svg,
      dataUrl: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`,
    };
  } catch {
    return { ok: false, message: unavailable };
  }
}

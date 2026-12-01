// A classic script loaded only inside the isolated diagram frame.
const parentOrigin = new URL(document.baseURI).origin;
const protocol = "quicknote-mermaid";
const diagramEngine = globalThis.mermaid;

if (diagramEngine) {
  diagramEngine.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    htmlLabels: false,
    suppressErrorRendering: true,
    fontFamily: '"Segoe UI", "Microsoft YaHei", sans-serif',
    maxTextSize: 16 * 1024,
    maxEdges: 150,
    theme: "default",
    flowchart: { useMaxWidth: false },
    sequence: { useMaxWidth: false },
  });

  window.addEventListener("message", async (event) => {
    const request = event.data;
    if (
      event.source !== window.parent ||
      event.origin !== parentOrigin ||
      request?.protocol !== protocol ||
      !Number.isSafeInteger(request.id) ||
      typeof request.source !== "string"
    ) {
      return;
    }

    let svg;
    try {
      ({ svg } = await diagramEngine.render(`qn-diagram-${request.id}`, request.source));
    } catch {
      // Mermaid errors can include user source. Send only the render status.
    }
    window.parent.postMessage({ protocol, id: request.id, svg }, parentOrigin);
  });
}

window.parent.postMessage({ protocol, id: 0, ready: Boolean(diagramEngine) }, parentOrigin);

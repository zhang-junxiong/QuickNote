import { describe, expect, it } from "vitest";
import {
  mermaidSourceProblem,
  renderMermaidDiagram,
} from "@/features/editor/markdown/diagram-render";
import { sanitizeMermaidSvg } from "@/features/editor/markdown/diagram-svg";

describe("Mermaid source preflight", () => {
  it.each([
    'flowchart LR\n  A["开始"] --> B["结束"]',
    "%% 普通注释\ngraph TD; A --> B",
    "sequenceDiagram\n  甲->>乙: 你好",
  ])("allows supported diagram types", (source) => {
    expect(mermaidSourceProblem(source)).toBeNull();
  });

  it.each([
    "---\nconfig:\n  securityLevel: loose\n---\nflowchart LR\nA --> B",
    '%%{init: {"securityLevel": "loose"}}%%\nflowchart LR\nA --> B',
    'graph LR; A --> B; click A "https://example.invalid/"',
    "sequenceDiagram\nparticipant A\nlink A: Web @ https://example.invalid/",
    'flowchart LR\nA@{ img: "https://example.invalid/example.png" }',
    'flowchart LR\nA["<img src=\\"https://example.invalid/example.png\\">"]',
    "flowchart LR\nA --> B\nclassDef remote fill:url(https://example.invalid/image)",
    "mindmap\n  root",
    `flowchart LR\n${"A[节点]\n".repeat(151)}`,
    `flowchart LR\nA[${"字".repeat(16 * 1024)}]`,
  ])("rejects blocked or oversized diagrams before creating a renderer", async (source) => {
    const frameCount = document.querySelectorAll("iframe").length;
    await expect(renderMermaidDiagram(source)).resolves.toMatchObject({ ok: false });
    expect(document.querySelectorAll("iframe")).toHaveLength(frameCount);
  });
});

describe("standalone diagram SVG safety", () => {
  const svgNamespace = "http://www.w3.org/2000/svg";

  it("preserves local geometry, Chinese labels, markers and scoped styles", () => {
    const result =
      sanitizeMermaidSvg(`<svg xmlns="${svgNamespace}" id="diagram" viewBox="0 0 100 100">
      <style>#diagram .node { fill: rgb(51, 72, 103); stroke: url(#stroke); }</style>
      <defs><marker id="arrow" orient="auto"><path d="M0 0L4 4"/></marker></defs>
      <path marker-end="url(#arrow)" d="M0 0L100 100"/>
      <text x="10" y="12">开始 → 完成</text>
    </svg>`);
    expect(result).toContain("开始 → 完成");
    expect(result).toContain('marker-end="url(#arrow)"');
    expect(result).toContain("#diagram .node");
    expect(result).toMatch(/url\(["']?#stroke["']?\)/);
  });

  it("removes active markup, CSS loads, unscoped rules and external references", () => {
    const result = sanitizeMermaidSvg(`<svg xmlns="${svgNamespace}" id="diagram" onload="evil()">
      <style>
        @keyframes move { from { opacity: 0; } to { opacity: 1; } }
        .outside, #diagram .inside { opacity: 0; }
        #diagram .safe { fill: red; }
        #diagram .unsafe { fill: url(https://example.invalid/paint); }
        #diagram .unsafe2 { background: image-set("https://example.invalid/image" 1x); }
      </style>
      <style>@import "https://example.invalid/style";</style>
      <script>evil()</script><foreignObject><div onclick="evil()">hidden</div></foreignObject>
      <image href="https://example.invalid/image"/>
      <use href="https://example.invalid/shape#id"/>
      <use href="#local"/>
      <rect fill="url(https://example.invalid/paint)" style="background-image: url(https://example.invalid/image)"/>
      <text>保留</text>
    </svg>`);
    expect(result).toContain("保留");
    expect(result).toContain("#diagram .safe");
    expect(result).toContain('href="#local"');
    expect(result).not.toMatch(
      /example\.invalid|onload|evil|foreignObject|<image|@keyframes|\.outside/,
    );
  });

  it("rejects malformed, oversized or non-SVG results", () => {
    expect(sanitizeMermaidSvg(`<svg xmlns="${svgNamespace}"><text>`)).toBeNull();
    expect(sanitizeMermaidSvg("<!DOCTYPE svg><svg></svg>")).toBeNull();
    expect(sanitizeMermaidSvg("<svg></svg>")).toBeNull();
    expect(sanitizeMermaidSvg("A".repeat(2_000_001))).toBeNull();
  });
});

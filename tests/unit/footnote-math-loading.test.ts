// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { renderDocumentBody } from "@/features/export/document-export";
const runtime = vi.hoisted(() => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { gate, release, loads: 0 };
});
vi.mock("@/features/editor/markdown/math-runtime", async (original) => {
  runtime.loads++;
  await runtime.gate;
  return original();
});
it("awaits the first formula renderer for footnote-only formulas in every output mode", async () => {
  const markdown = "正文[^f]\n\n[^f]: $\\frac{x}{y}$";
  let completed = 0;
  const pending = (["html", "pdf", "docx", "reference"] as const).map((format) =>
    renderDocumentBody({ markdown, format, notePath: "test.md" }).then((html) => {
      completed++;
      return html;
    }),
  );
  await vi.waitFor(() => expect(runtime.loads).toBe(1));
  expect(completed).toBe(0);
  runtime.release();
  for (const html of await Promise.all(pending)) {
    const parsed = new DOMParser().parseFromString(html, "text/html");
    expect(parsed.querySelector(".qn-export-footnotes math mfrac")).not.toBeNull();
    expect(parsed.querySelector(".qn-export-footnotes code")).toBeNull();
  }
  expect(runtime.loads).toBe(1);
});

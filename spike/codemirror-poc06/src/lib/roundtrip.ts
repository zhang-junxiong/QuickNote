import type { Fixture } from "./fixtures";

export interface RoundTripResult {
  id: string;
  name: string;
  category: string;
  passed: boolean;
  exact: boolean;
  eolOnly: boolean;
  originalLength: number;
  actualLength: number;
  firstDiffLine: number;
  originalSnippet: string;
  actualSnippet: string;
  missingTokens: string[];
  markerDelta: string[];
  actual: string;
}

function normalizeEol(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

function tokens(text: string): Map<string, number> {
  // 同时保留普通文本与代码内容；只去掉 Markdown 标记符号，避免把围栏语法差异误判为内容丢失
  const cleaned = text.replace(/[#>*_`~\-[\]()!|]/g, " ").replace(/\s+/g, " ");
  const map = new Map<string, number>();
  for (const token of cleaned.split(" ")) {
    if (!token) continue;
    map.set(token, (map.get(token) ?? 0) + 1);
  }
  return map;
}

function countMarkers(text: string) {
  return {
    headings: (text.match(/^#{1,6}\s/gm) ?? []).length,
    listItems: (text.match(/^\s*(?:[-*+]|\d+\.)\s/gm) ?? []).length,
    taskItems: (text.match(/^\s*[-*+]\s\[[ xX]\]/gm) ?? []).length,
    tableRows: (text.match(/^\s*\|.*\|\s*$/gm) ?? []).length,
    fences: (text.match(/^\s*(```|~~~)/gm) ?? []).length,
    links: (text.match(/\[[^\]]*\]\([^)]*\)/g) ?? []).length,
    images: (text.match(/!\[[^\]]*\]\([^)]*\)/g) ?? []).length,
    quotes: (text.match(/^\s*>/gm) ?? []).length,
  };
}

export function analyzeFixture(fixture: Fixture, actualRaw: string): RoundTripResult {
  const original = normalizeEol(fixture.markdown);
  const actual = normalizeEol(actualRaw);
  const exact = original === actual;
  const eolOnly = !exact && original.trimEnd() === actual.trimEnd();

  const originalLines = original.split("\n");
  const actualLines = actual.split("\n");
  let firstDiffLine = -1;
  for (let i = 0; i < Math.max(originalLines.length, actualLines.length); i += 1) {
    if ((originalLines[i] ?? "") !== (actualLines[i] ?? "")) {
      firstDiffLine = i;
      break;
    }
  }

  const originalTokens = tokens(original);
  const actualTokens = tokens(actual);
  const missingTokens: string[] = [];
  for (const [token, count] of originalTokens) {
    if ((actualTokens.get(token) ?? 0) < count) {
      missingTokens.push(token);
    }
  }

  const before = countMarkers(original);
  const after = countMarkers(actual);
  const markerDelta: string[] = [];
  (Object.keys(before) as Array<keyof typeof before>).forEach((key) => {
    if (before[key] !== after[key]) {
      markerDelta.push(`${key}: ${before[key]} → ${after[key]}`);
    }
  });

  return {
    id: fixture.id,
    name: fixture.name,
    category: fixture.category,
    passed: exact || eolOnly,
    exact,
    eolOnly,
    originalLength: original.length,
    actualLength: actual.length,
    firstDiffLine,
    originalSnippet: firstDiffLine >= 0 ? (originalLines[firstDiffLine] ?? "") : "",
    actualSnippet: firstDiffLine >= 0 ? (actualLines[firstDiffLine] ?? "") : "",
    missingTokens: missingTokens.slice(0, 12),
    markerDelta,
    actual,
  };
}

export function summarize(results: RoundTripResult[]) {
  const total = results.length;
  const exact = results.filter((r) => r.exact).length;
  const eolOnly = results.filter((r) => !r.exact && r.eolOnly).length;
  const changed = total - exact - eolOnly;
  return {
    total,
    exact,
    eolOnly,
    changed,
    passRate: ((exact + eolOnly) / total) * 100,
  };
}

export function toMarkdownReport(mode: string, results: RoundTripResult[]): string {
  const stats = summarize(results);
  const lines: string[] = [
    `# Markdown 往返测试报告（${mode}）`,
    "",
    `- 时间：${new Date().toISOString()}`,
    `- 样本数：${stats.total}`,
    `- 完全一致：${stats.exact}`,
    `- 仅行尾空白差异：${stats.eolOnly}`,
    `- 内容被改写：${stats.changed}`,
    `- 通过率（严格）：${((stats.exact / stats.total) * 100).toFixed(1)}%`,
    "",
    "| ID | 用例 | 结果 | 首次差异行 | 差异说明 | 丢失 token | 标记变化 |",
    "|---|---|---|---|---|---|---|",
  ];
  for (const r of results) {
    const verdict = r.exact ? "完全一致" : r.eolOnly ? "仅尾部空白" : "被改写";
    lines.push(
      `| ${r.id} | ${r.name} | ${verdict} | ${r.firstDiffLine + 1} | ${
        r.firstDiffLine >= 0
          ? `原文 \`${r.originalSnippet.slice(0, 60).replace(/\|/g, "\\|")}\` → 回读 \`${r.actualSnippet
              .slice(0, 60)
              .replace(/\|/g, "\\|")}\``
          : ""
      } | ${r.missingTokens.join(" / ")} | ${r.markerDelta.join("; ")} |`,
    );
  }
  lines.push("", "## 回读后的完整内容", "");
  for (const r of results) {
    lines.push(`### ${r.id} ${r.name}`, "", "```markdown", r.actual.trimEnd(), "```", "");
  }
  return lines.join("\n");
}

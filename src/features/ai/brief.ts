import type { BriefFinding, BriefPlan } from "@/services/ai.service";

// Source links come from the local plan; model output stays literal Markdown text.
function plain(s: string) {
  return s.replace(/([\\`*_{}[\]()<>#+.!|~$=-])/g, "\\$1");
}
function href(path: string) {
  return path
    .split("/")
    .map((p) => encodeURIComponent(p).replaceAll("(", "%28").replaceAll(")", "%29"))
    .join("/");
}
export function assembleBrief(title: string, plan: BriefPlan, findings: BriefFinding[]) {
  const lines = ["# " + plain(title.trim()), ""];
  if (findings.length) {
    for (const category of ["记录事实", "待验证推测", "后续行动"]) {
      const rows = findings.filter((f) => f.category === category);
      if (!rows.length) continue;
      lines.push("## " + category, "");
      for (const item of rows) {
        const tags = item.sources.map((i) => {
          const source = plan.sources[i - 1];
          if (!source) throw new Error("来源编号已失效");
          return "[来源 " + i + "](" + href(source.path) + ")";
        });
        lines.push("- " + plain(item.text) + "　" + tags.join(" "));
      }
      lines.push("");
    }
  }
  lines.push(findings.length ? "## 来源" : "## 原文摘录", "");
  for (const [i, item] of plan.sources.entries()) {
    lines.push(
      "### " + (i + 1) + ". [" + plain(item.path) + "](" + href(item.path) + ")",
      "",
      "第 1–" + item.lastLine + " 行" + (item.partial ? "（部分摘录）" : ""),
      "",
    );
    if (!findings.length)
      lines.push(...item.excerpt.split("\n").map((line) => "> " + plain(line)), "");
  }
  return lines.join("\n");
}

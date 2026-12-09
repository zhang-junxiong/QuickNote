import { expect, it } from "vitest";
import {
  incomingNotes,
  planOrganization,
  type OrganizeSnapshot,
} from "@/features/notes/organization";
function fixture(notes: Record<string, string>): OrganizeSnapshot {
  return {
    token: "token",
    folders: ["old", "dest", "dest/nested"],
    files: [...Object.keys(notes), "old/image.png"],
    notes: Object.entries(notes).map(([relativePath, content]) => ({
      relativePath,
      content,
      revision: "rev",
      modifiedAt: null,
    })),
  };
}
it("previews incoming references and only rewrites parsed local destinations", () => {
  const source = "old/甲 #.markdown";
  const target = "old/%E7%94%B2%20%23.markdown#section";
  const ref = "[ref]: " + target;
  const snapshots = fixture({
    [source]: "[self](%E7%94%B2%20%23.markdown) ![pic](image.png)",
    "index.md": "[go](" + target + ")\n\n[again][ref]\n\n" + ref,
    "old/code.md": "`[false](%E7%94%B2%20%23.markdown)`\n\n[web](https://example.com)",
  });
  expect(incomingNotes(snapshots, source)).toEqual(["index.md"]);
  const plan = planOrganization(snapshots, { mode: "move", paths: [source] }, "dest/nested");
  expect(plan.edits.map((e) => e.from)).toEqual([source, "index.md"]);
  expect(plan.edits[0]!.content).toContain("![pic](../../old/image.png)");
  expect(plan.edits[1]!.content).toBe(
    snapshots.notes[1]!.content.replaceAll(target, target.replace("old/", "dest/nested/")),
  );
});
it("renames a folder, preserves internal relative links and rewrites links to attachments", () => {
  const s = fixture({
    "old/a.md": "![x](image.png) [b](b.md)",
    "old/b.md": "",
    "other.md": "![a](old/image.png) [b](old/b#f) [outside](older/b.md)",
  });
  const p = planOrganization(s, { mode: "folder", paths: ["old"] }, "new");
  expect(p.edits).toEqual([
    { from: "other.md", content: "![a](new/image.png) [b](new/b.md#f) [outside](older/b.md)" },
  ]);
});
it("handles batch cross-references, rejects target collisions and ambiguous extensionless links", () => {
  const s = fixture({
    "old/a.md": "[b](../b)",
    "b.md": "[a](old/a.md)",
    "index.md": "[a](old/a.md)",
  });
  const p = planOrganization(s, { mode: "move", paths: ["old/a.md", "b.md"] }, "dest");
  expect(p.edits.map((e) => e.content)).toEqual(["[b](b.md)", "[a](a.md)", "[a](dest/a.md)"]);
  expect(() =>
    planOrganization(
      fixture({ "old/a.md": "", "a.md": "" }),
      { mode: "move", paths: ["old/a.md", "a.md"] },
      "dest",
    ),
  ).toThrow("目标已存在");
  expect(() =>
    planOrganization(
      fixture({ "old/a.md": "[self](a)", "old/a.markdown": "" }),
      { mode: "rename", paths: ["old/a.md"] },
      "new",
    ),
  ).toThrow("无法唯一");
});

it("shows a backlink only when a document actually uses its reference definition", () => {
  const s = fixture({
    "a.md": "",
    "unused.md": "[unused]: a.md",
    "image.md": "![pic][a]\n\n[a]: a.md",
    "both.md": "[read][a] ![pic][a]\n\n[a]: a.md",
    "dup.md": "[read][id]\n\n[id]: b.md\n[id]: a.md",
  });
  expect(incomingNotes(s, "A.MD")).toEqual(["both.md"]);
});

// @vitest-environment jsdom

import { afterEach, expect, it, vi } from "vitest";
import { createApp, type App } from "vue";
import DocumentTabs from "@/features/editor/DocumentTabs.vue";
import { tabWorkspaceLabels } from "@/features/editor/tab-labels";
import type { EditorTab } from "@/features/editor/use-editor-document-tabs";

let app: App | undefined;
afterEach(() => {
  app?.unmount();
  document.body.replaceChildren();
});

function note(workspaceName: string, folder = "工作"): EditorTab {
  return {
    key: `${workspaceName}/${folder}`,
    label: "周报",
    workspaceName,
    workspaceId: workspaceName,
    relativePath: `${folder}/周报.md`,
    absolutePath: null,
    externalId: null,
    kind: "workspace",
    active: false,
    dirty: false,
  };
}

function render(tabs: EditorTab[]) {
  const close = vi.fn();
  app = createApp(DocumentTabs, { tabs, canReopen: false, locked: false, onClose: close });
  app.mount(document.body.appendChild(document.createElement("div")));
  return close;
}

it("keeps long workspace badges distinct and identifies the exact file on both buttons", () => {
  const prefix = "研发项目组共享资料库";
  const a = { ...note(prefix + "甲"), dirty: true, tabPinned: true };
  const b = { ...note(prefix + "乙"), active: true };
  const close = render([a, b]);
  const badges = [...document.querySelectorAll(".doc-tab-ws")].map((el) => el.textContent);
  expect(badges).toEqual([expect.stringMatching(/….*甲$/), expect.stringMatching(/….*乙$/)]);
  for (const [index, tab] of [a, b].entries()) {
    const item = document.querySelectorAll(".doc-tab-item")[index]!;
    for (const button of item.querySelectorAll("button")) {
      expect(button.title).toContain(`${tab.workspaceName} · ${tab.relativePath}`);
      expect(button.getAttribute("aria-label")).toBe(button.title);
      expect(button.title.includes("未保存")).toBe(tab.dirty);
      expect(button.title.includes("已固定")).toBe(!!tab.tabPinned);
    }
    item.querySelector<HTMLButtonElement>(".doc-tab-close")!.click();
    expect(close).toHaveBeenLastCalledWith(tab);
  }
});

it("keeps a difference in the middle of long names and leaves short names intact", () => {
  render([note("研发项目组甲共享资料库"), note("研发项目组乙共享资料库"), note("个人")]);
  const badges = [...document.querySelectorAll(".doc-tab-ws")].map((el) => el.textContent);
  expect(badges).toEqual([expect.stringContaining("甲"), expect.stringContaining("乙"), "个人"]);
});

it("keeps both group and region visible when the same abbreviation occurs twice", () => {
  const tabs = ["甲", "乙"].flatMap((group) =>
    ["东", "西"].map((region) => note(`研发项目${group}组资料库-${region}区-文档`)),
  );
  const labels = tabWorkspaceLabels(tabs);
  expect(new Set(labels.values()).size).toBe(4);
  expect(tabWorkspaceLabels([...tabs].reverse())).toEqual(labels);
  for (const [name, label] of labels) {
    expect(label).toContain(name.includes("甲") ? "甲" : "乙");
    expect(label).toContain(name.includes("东") ? "东" : "西");
    expect(label.length).toBeLessThanOrEqual(7);
  }
});

it("reserves literal short names and never splits graphemes in a fallback badge", () => {
  const emoji = "👩‍💻";
  const tabs = [note("…开头" + emoji + "结尾…"), note("个人")];
  const long = ["研发", "资料"].map((head) => note(head + "库开头" + emoji + "结尾共享文档"));
  const more = long.map((tab) => note(tab.workspaceName.replace(emoji, "👨‍💻")));
  const all = [...tabs, ...long, ...more];
  const labels = tabWorkspaceLabels(all);
  expect(labels.get(tabs[0]!.workspaceName)).toBe(tabs[0]!.workspaceName);
  expect(labels.get("个人")).toBe("个人");
  expect(new Set(labels.values()).size).toBe(all.length);
  expect(tabWorkspaceLabels([...all].reverse())).toEqual(labels);
  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  for (const [name, label] of labels) {
    expect([...segmenter.segment(label)].length).toBeLessThanOrEqual(7);
    if (name.includes(emoji)) expect(label).toContain(emoji);
    if (name.includes("👨‍💻")) expect(label).toContain("👨‍💻");
  }
});

it("keeps parent folder hints for duplicate names inside a single workspace", () => {
  render([note("个人"), note("个人", "阅读")]);
  expect(document.querySelector(".doc-tab-ws")).toBeNull();
  expect([...document.querySelectorAll(".doc-tab-context")].map((el) => el.textContent)).toEqual([
    "工作 /",
    "阅读 /",
  ]);
});

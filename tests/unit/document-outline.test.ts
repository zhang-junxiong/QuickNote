// @vitest-environment jsdom

import { createApp, h, nextTick, reactive, ref, type App } from "vue";
import { createPinia } from "pinia";
import { afterEach, expect, it, vi } from "vitest";
import DocumentOutline from "@/features/notes/DocumentOutline.vue";
import {
  documentHeadingAnchors,
  documentHeadings,
  numberDocumentHeadings,
  type DocumentHeading,
} from "@/features/notes/document-outline";
import { useAppStore } from "@/stores/app";

let app: App | undefined;

const headings: DocumentHeading[] = [
  { position: 0, level: 1, text: "前言" },
  { position: 8, level: 2, text: "Audio 测试" },
  { position: 22, level: 1, text: "附录" },
  { position: 29, level: 3, text: "Audio 测试" },
];

afterEach(() => {
  app?.unmount();
  app = undefined;
  document.body.replaceChildren();
});

function mountOutline(initialHeadings = headings) {
  const state = reactive({
    headings: initialHeadings,
    activePosition: null as number | null,
    documentKey: "a",
    collapsedByDocument: new Map<string, Set<string>>(),
    displayMode: "tree" as "tree" | "flat",
    markdown: undefined as string | undefined,
    sectionSiblings: undefined as ReadonlyMap<number, readonly number[]> | undefined,
  });
  const visible = ref(true);
  const onJump = vi.fn();
  const onClose = vi.fn();
  const onMoveSection = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  app = createApp({
    render: () =>
      visible.value
        ? h(DocumentOutline, {
            ...state,
            onJump,
            onClose,
            onMoveSection,
            "onUpdate:displayMode": (mode) => (state.displayMode = mode),
          })
        : null,
  });
  const pinia = createPinia();
  app.use(pinia);
  const preferences = useAppStore(pinia);
  app.mount(container);
  return { state, visible, onJump, onClose, onMoveSection, preferences };
}

function filterBox() {
  return document.querySelector<HTMLInputElement>('[aria-label="筛选大纲标题"]')!;
}

async function filterHeadings(value: string) {
  const input = filterBox();
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await nextTick();
}

function rows() {
  return Array.from(document.querySelectorAll<HTMLButtonElement>(".heading-button"));
}

function rowTitles() {
  return rows().map((row) => row.title);
}

function buttonText(text: string) {
  return Array.from(document.querySelectorAll("button")).find(
    (button) => button.textContent?.trim() === text,
  )!;
}

function branch(title: string) {
  return rows()
    .find((row) => row.title === title)!
    .parentElement!.querySelector<HTMLButtonElement>(".branch-toggle")!;
}

function key(target: Element, name: string, extra?: KeyboardEventInit) {
  return target.dispatchEvent(
    new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...extra }),
  );
}

it("numbers actual ancestors across missing levels, root changes and duplicate titles without rewriting anchors", () => {
  const source = [
    "## 根分支",
    "#### 重复",
    "##### 子分支",
    "### 同层",
    "## 另一个根",
    "###### 重复",
    "# 正式一级",
    "### 跳级子分支",
    "# 结束",
  ].join("\n\n");
  const parsed = documentHeadings(source);
  const anchors = documentHeadingAnchors(source);
  const numbers = numberDocumentHeadings(parsed);
  expect([...numbers]).toEqual(
    parsed.map(({ position }, index) => [
      position,
      ["1", "1.1", "1.1.1", "1.2", "2", "2.1", "3", "3.1", "4"][index],
    ]),
  );
  expect(documentHeadings(source)).toEqual(parsed);
  expect(documentHeadingAnchors(source)).toEqual(anchors);
  expect(
    [...anchors.values()].filter((anchor) => decodeURIComponent(anchor).startsWith("#重复")),
  ).toEqual(["#" + encodeURIComponent("重复-1"), "#" + encodeURIComponent("重复-2")]);
});

it("keeps display-only numbering stable across folds and filtering, with live setting changes", async () => {
  const { preferences, onJump } = mountOutline();
  const labels = () =>
    rows().map((row) => row.querySelector(".outline-heading-number")?.textContent);
  expect(labels()).toEqual([undefined, undefined, undefined, undefined]);
  preferences.editorHeadingNumbering = true;
  await nextTick();
  expect(labels()).toEqual(["1", "1.1", "2", "2.1"]);
  expect(rowTitles()).toEqual(["前言", "Audio 测试", "附录", "Audio 测试"]);
  expect(rows()[3]!.getAttribute("aria-label")).toContain("2.1 Audio 测试");
  branch("前言").click();
  await nextTick();
  expect(labels()).toEqual(["1", "2", "2.1"]);
  await filterHeadings("Audio");
  expect(labels()).toEqual(["1.1", "2.1"]);
  rows()[1]!.click();
  expect(onJump).toHaveBeenCalledExactlyOnceWith(3);
  preferences.editorHeadingNumbering = false;
  await nextTick();
  expect(labels()).toEqual([undefined, undefined]);
  expect(rowTitles()).toEqual(["Audio 测试", "Audio 测试"]);
});

it("moves only eligible outline siblings and passes the exact note snapshot to the editor", async () => {
  const { state, onMoveSection, onJump } = mountOutline();
  const markdown = "# 前言\n\n## Audio 测试\n\n# 附录\n\n### Audio 测试";
  state.markdown = markdown;
  state.sectionSiblings = new Map([
    [0, [0, 22]],
    [22, [0, 22]],
  ]);
  await nextTick();
  const [preface, child, appendix] = rows();
  expect(preface?.draggable).toBe(true);
  expect(child?.draggable).toBe(false);
  expect(key(appendix!, "ArrowUp", { altKey: true })).toBe(false);
  expect(onMoveSection).toHaveBeenCalledExactlyOnceWith(
    { source: 22, target: 0, placement: "before" },
    markdown,
    "a",
  );
  expect(onJump).not.toHaveBeenCalled();
  expect(key(preface!, "ArrowUp", { altKey: true })).toBe(false);
  expect(onMoveSection).toHaveBeenCalledTimes(1);
  await filterHeadings("前言");
  expect(rows()[0]?.draggable).toBe(false);
  expect(key(rows()[0]!, "ArrowDown", { altKey: true })).toBe(true);
  expect(onMoveSection).toHaveBeenCalledTimes(1);
});

it("drops a dragged section into an indicated slot and rejects a drag from old document text", async () => {
  const { state, onMoveSection } = mountOutline();
  state.markdown = "原文档";
  state.sectionSiblings = new Map([
    [0, [0, 22]],
    [22, [0, 22]],
  ]);
  await nextTick();
  const [preface, child, appendix] = rows();
  const dataTransfer = { setData: vi.fn(), effectAllowed: "none", dropEffect: "none" };
  const drag = (target: Element, type: string) => {
    const event = new MouseEvent(type, { clientY: 1, bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
    return target.dispatchEvent(event);
  };

  drag(preface!, "dragstart");
  expect(dataTransfer.setData).toHaveBeenCalledWith(
    "application/x-quicknote-outline-section",
    "section",
  );
  expect(drag(child!, "dragover")).toBe(true);
  expect(drag(appendix!, "dragover")).toBe(false);
  await nextTick();
  expect(appendix?.parentElement?.classList.contains("section-drop-after")).toBe(true);
  drag(appendix!, "drop");
  expect(onMoveSection).toHaveBeenCalledExactlyOnceWith(
    { source: 0, target: 22, placement: "after" },
    "原文档",
    "a",
  );

  drag(preface!, "dragstart");
  state.markdown = "编辑后的新文档";
  await nextTick();
  expect(drag(appendix!, "dragover")).toBe(true);
  drag(appendix!, "drop");
  expect(onMoveSection).toHaveBeenCalledTimes(1);

  drag(preface!, "dragstart");
  state.documentKey = "same-markdown-different-note";
  await nextTick();
  expect(drag(appendix!, "dragover")).toBe(true);
  drag(appendix!, "drop");
  expect(onMoveSection).toHaveBeenCalledTimes(1);
});

it("filters headings while retaining original jump targets, hierarchy, and active duplicate", async () => {
  const { state, onJump } = mountOutline();
  state.activePosition = 29;
  await filterHeadings("  aUDIO 测试  ");

  const [first, second] = rows();
  expect(rows()).toHaveLength(2);
  expect(first!.textContent).toContain("前言");
  expect(first!.getAttribute("aria-label")).toContain("2 级标题，前言 · 同名标题 1");
  expect(second!.textContent).toContain("附录");
  expect(second!.getAttribute("aria-label")).toContain("3 级标题，附录 · 同名标题 2");
  expect(first!.hasAttribute("aria-current")).toBe(false);
  expect(second!.getAttribute("aria-current")).toBe("location");
  first!.click();
  second!.click();
  expect(onJump.mock.calls).toEqual([[1], [3]]);
});

it("supports keyboard access, clears a filter on Escape, and resets it for another document", async () => {
  const { state, onClose } = mountOutline();
  const input = filterBox();
  input.focus();
  await filterHeadings("Audio");

  expect(key(input, "ArrowDown")).toBe(false);
  expect(document.activeElement).toBe(rows()[0]);
  key(rows()[0]!, "Escape", { isComposing: true });
  await nextTick();
  expect(filterBox().value).toBe("Audio");
  expect(key(rows()[0]!, "Escape")).toBe(false);
  await nextTick();
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe("");
  expect(rows()).toHaveLength(4);

  await filterHeadings("不存在");
  expect(document.querySelector('[role="status"]')?.textContent).toContain("没有匹配的标题");
  state.documentKey = "b";
  await nextTick();
  expect(input.value).toBe("");
  expect(rows()).toHaveLength(4);
  document.querySelector<HTMLButtonElement>('button[aria-label="返回文件夹"]')!.click();
  expect(onClose).toHaveBeenCalledOnce();
});

it("scrolls only the outline and never repositions it while filtering or focused", async () => {
  const { state } = mountOutline();
  const list = document.querySelector<HTMLUListElement>(".heading-list")!;
  vi.spyOn(list, "clientHeight", "get").mockReturnValue(100);
  vi.spyOn(list, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 100));

  await filterHeadings("Audio");
  state.activePosition = 29;
  await nextTick();
  expect(list.scrollTop).toBe(0);

  filterBox().focus();
  await filterHeadings("");
  expect(list.scrollTop).toBe(0);
  expect(document.activeElement).toBe(filterBox());

  filterBox().blur();
  vi.spyOn(rows()[3]!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 110, 90, 20));
  state.activePosition = 8;
  await nextTick();
  state.activePosition = 29;
  await nextTick();
  expect(list.scrollTop).toBe(30);
});

it("collapses only the selected branch and can list or filter hidden duplicate headings", async () => {
  const { state, onJump } = mountOutline();
  expect(rows()[1]!.closest("ul")).toHaveProperty("className", "heading-children");
  branch("前言").click();
  await nextTick();
  expect(branch("前言").getAttribute("aria-expanded")).toBe("false");
  expect(rowTitles()).toEqual(["前言", "附录", "Audio 测试"]);
  expect(onJump).not.toHaveBeenCalled();

  buttonText("列表").click();
  await nextTick();
  expect(state.displayMode).toBe("flat");
  expect(buttonText("列表").getAttribute("aria-pressed")).toBe("true");
  expect(document.querySelector(".branch-toggle")).toBeNull();
  expect(rowTitles()).toEqual(["前言", "Audio 测试", "附录", "Audio 测试"]);
  buttonText("树形").click();
  await nextTick();
  expect(branch("前言").getAttribute("aria-expanded")).toBe("false");

  await filterHeadings("Audio");
  expect(rowTitles()).toEqual(["Audio 测试", "Audio 测试"]);
  rows()[0]!.click();
  expect(onJump).toHaveBeenCalledExactlyOnceWith(1);
  await filterHeadings("");
  expect(branch("前言").getAttribute("aria-expanded")).toBe("false");
});

it("keeps each document’s collapse choices across remounts and body edits shifting offsets", async () => {
  const { state, visible } = mountOutline();
  branch("前言").click();
  state.documentKey = "b";
  await nextTick();
  expect(branch("前言").getAttribute("aria-expanded")).toBe("true");
  branch("附录").click();
  state.documentKey = "a";
  await nextTick();
  expect(branch("前言").getAttribute("aria-expanded")).toBe("false");
  expect(branch("附录").getAttribute("aria-expanded")).toBe("true");

  visible.value = false;
  await nextTick();
  state.headings = headings.map((heading) => ({ ...heading, position: heading.position + 10 }));
  visible.value = true;
  await nextTick();
  expect(branch("前言").getAttribute("aria-expanded")).toBe("false");
  state.documentKey = "b";
  await nextTick();
  expect(branch("附录").getAttribute("aria-expanded")).toBe("false");
});

it("resets duplicate branch folds when same-title siblings are inserted or reordered", async () => {
  function duplicateHeadings(order: string[]): DocumentHeading[] {
    const sections = [
      ...order.map((text) => [
        { level: 1, text: "同名章节" },
        { level: 2, text },
      ]),
      [
        { level: 1, text: "附录" },
        { level: 2, text: "附件" },
      ],
    ];
    return sections.flat().map((heading, index) => ({ ...heading, position: index * 20 }));
  }
  const duplicateBranches = () =>
    Array.from(
      document.querySelectorAll<HTMLButtonElement>('.branch-toggle[aria-label*="同名章节"]'),
    );
  const foldedDuplicates = () =>
    duplicateBranches().filter((button) => button.getAttribute("aria-expanded") === "false");
  const { state } = mountOutline(duplicateHeadings(["第一节", "原第二节"]));
  duplicateBranches()[1]!.click();
  branch("附录").click();
  await nextTick();
  expect(rowTitles()).not.toContain("原第二节");
  state.headings = state.headings.map((heading) => ({
    ...heading,
    position: heading.position + 5,
  }));
  await nextTick();
  expect(foldedDuplicates()).toHaveLength(1);
  expect(rowTitles()).not.toContain("原第二节");

  state.headings = duplicateHeadings(["新第一节", "第一节", "原第二节"]);
  await nextTick();
  expect(foldedDuplicates()).toHaveLength(0);
  expect(rowTitles()).toEqual([
    "同名章节",
    "新第一节",
    "同名章节",
    "第一节",
    "同名章节",
    "原第二节",
    "附录",
  ]);
  duplicateBranches()[2]!.click();
  await nextTick();
  state.headings = duplicateHeadings(["原第二节", "第一节", "新第一节"]);
  await nextTick();
  expect(foldedDuplicates()).toHaveLength(0);
  expect(branch("附录").getAttribute("aria-expanded")).toBe("false");

  state.headings = duplicateHeadings(["第一节", "原第二节"]);
  await nextTick();
  expect(foldedDuplicates()).toHaveLength(0);
  expect(state.collapsedByDocument.get("a")?.size).toBe(1);
});

it("reveals the hidden current title only on request and leaves unrelated branches collapsed", async () => {
  const nestedHeadings = [
    { position: 0, level: 1, text: "前言" },
    { position: 9, level: 3, text: "测试" },
    { position: 19, level: 5, text: "当前章节" },
    { position: 28, level: 1, text: "附录" },
    { position: 35, level: 2, text: "额外案例" },
  ];
  const { state, onJump } = mountOutline(nestedHeadings);
  branch("测试").click();
  branch("前言").click();
  branch("附录").click();
  state.activePosition = 19;
  await nextTick();
  expect(branch("前言").getAttribute("aria-expanded")).toBe("false");
  expect(branch("前言").getAttribute("aria-label")).toContain("含当前标题");
  expect(rowTitles()).toEqual(["前言", "附录"]);

  await filterHeadings("附录");
  buttonText("定位当前标题").click();
  await nextTick();
  expect(filterBox().value).toBe("");
  expect(branch("前言").getAttribute("aria-expanded")).toBe("true");
  expect(branch("测试").getAttribute("aria-expanded")).toBe("true");
  expect(branch("附录").getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement?.getAttribute("title")).toBe("当前章节");
  expect(document.activeElement?.getAttribute("aria-current")).toBe("location");
  expect(onJump).not.toHaveBeenCalled();
});

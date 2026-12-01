// @vitest-environment jsdom

import { afterEach, expect, it, vi } from "vitest";
import { createApp, defineComponent, h, nextTick, ref, type App } from "vue";
import ReferenceSplit from "@/features/editor/ReferenceSplit.vue";
import {
  renderReferenceDocument,
  type ReferenceDocument,
} from "@/features/editor/reference-document";

vi.mock("@/features/editor/reference-document", () => ({ renderReferenceDocument: vi.fn() }));
const render = vi.mocked(renderReferenceDocument);
const choices = [
  { path: "Inbox/甲.md", title: "笔记甲" },
  { path: "Inbox/乙.md", title: "笔记乙" },
];
let app: App | undefined;

afterEach(() => {
  app?.unmount();
  app = undefined;
  document.body.replaceChildren();
  render.mockReset();
});

function example(index: number, markdown: string): ReferenceDocument {
  const { path, title } = choices[index]!;
  return { key: path, title, notePath: path, markdown };
}

function mount(initial: ReferenceDocument, initiallyOpen = true) {
  const note = ref<ReferenceDocument | null>(initial);
  const open = ref(initiallyOpen);
  const selected = ref("");
  const fragment = ref<string | null>(null);
  const loading = ref(false);
  const error = ref("");
  const choose = vi.fn();
  const refresh = vi.fn();
  const openLink = vi.fn();
  const host = document.body.appendChild(document.createElement("div"));
  app = createApp(
    defineComponent({
      setup: () => () =>
        h(
          ReferenceSplit,
          {
            open: open.value,
            document: note.value,
            selected: selected.value,
            fragment: fragment.value,
            loading: loading.value,
            error: error.value,
            choices,
            onChoose: choose,
            onRefresh: refresh,
            onOpenLink: openLink,
            onClose: () => (open.value = false),
          },
          () =>
            h("textarea", { id: "重复标题", "aria-label": "主编辑器", defaultValue: "当前草稿" }),
        ),
    }),
  );
  app.mount(host);
  const primary = host.querySelector<HTMLTextAreaElement>("textarea")!;
  const shadow = () => host.querySelector<HTMLDivElement>(".reference-shadow")?.shadowRoot ?? null;
  const scroll = () => host.querySelector<HTMLDivElement>(".reference-scroll")!;
  return {
    host,
    primary,
    note,
    open,
    selected,
    fragment,
    loading,
    error,
    choose,
    refresh,
    openLink,
    shadow,
    scroll,
  };
}

function link(anchor: HTMLAnchorElement, type = "click", button = 0) {
  const event = new MouseEvent(type, { bubbles: true, composed: true, cancelable: true, button });
  anchor.dispatchEvent(event);
  return event.defaultPrevented;
}

it("切换参考栏保留主编辑器实例和草稿，标题 ID 只存在于各自树内", async () => {
  render.mockResolvedValue('<h1 id="重复标题">参考标题</h1>');
  const { host, open, primary, shadow } = mount(example(0, "内容"), false);
  primary.value = "尚未保存的表格草稿";
  primary.focus();
  const prior = host.querySelector(".reference-primary");
  expect(shadow()).toBeNull();
  open.value = true;
  await vi.waitFor(() =>
    expect(shadow()?.getElementById("重复标题")?.textContent).toBe("参考标题"),
  );
  expect(host.querySelector(".reference-primary")).toBe(prior);
  expect(document.getElementById("重复标题")).toBe(primary);
  expect(document.activeElement).toBe(primary);
  expect(primary.value).toBe("尚未保存的表格草稿");
  host.querySelector<HTMLButtonElement>('[aria-label="关闭参考"]')!.click();
  await nextTick();
  expect(shadow()).toBeNull();
  expect(host.querySelector("textarea")).toBe(primary);
  expect(primary.value).toBe("尚未保存的表格草稿");
});

it("切换笔记立即清掉旧内容，忽略晚到的旧渲染和关闭后的回调", async () => {
  render.mockImplementation(async ({ markdown }) => `<p>${markdown}</p>`);
  const { host, note, open, selected, shadow, choose } = mount(example(0, "甲原文"));
  await vi.waitFor(() => expect(shadow()?.querySelector("article")?.textContent).toBe("甲原文"));
  let finishOld: (html: string) => void = () => {};
  render.mockImplementationOnce(() => new Promise((resolve) => (finishOld = resolve)));
  note.value = example(0, "更新中的甲");
  await vi.waitFor(() => expect(render).toHaveBeenCalledTimes(2));

  const select = host.querySelector<HTMLSelectElement>('[aria-label="参考笔记"]')!;
  expect(select.value).toBe("");
  select.value = choices[1]!.path;
  select.dispatchEvent(new Event("change", { bubbles: true }));
  expect(choose).toHaveBeenCalledExactlyOnceWith(choices[1]!.path);
  selected.value = choices[1]!.path;
  await nextTick();
  expect(shadow()?.querySelector("article")?.textContent).toBe("");
  note.value = example(1, "乙原文");
  await vi.waitFor(() => expect(shadow()?.querySelector("article")?.textContent).toBe("乙原文"));
  finishOld("<p>甲不应再出现</p>");
  await nextTick();
  expect(shadow()?.querySelector("article")?.textContent).toBe("乙原文");

  let finishClosed: (html: string) => void = () => {};
  render.mockImplementationOnce(() => new Promise((resolve) => (finishClosed = resolve)));
  note.value = example(1, "乙即将更新");
  await vi.waitFor(() => expect(render).toHaveBeenCalledTimes(4));
  open.value = false;
  await nextTick();
  finishClosed("<p>已退休的预览</p>");
  await nextTick();
  expect(shadow()).toBeNull();
  open.value = true;
  await vi.waitFor(() =>
    expect(shadow()?.querySelector("article")?.textContent).toBe("乙即将更新"),
  );
});

it("同一笔记编辑和手动刷新保留最后阅读滚动位置与编辑焦点", async () => {
  render.mockImplementation(async ({ markdown }) => `<p>${markdown}</p>`);
  const { host, primary, note, scroll, shadow, refresh } = mount(example(0, "初始内容"));
  await vi.waitFor(() => expect(shadow()?.querySelector("p")?.textContent).toBe("初始内容"));
  primary.focus();
  const viewport = scroll();
  viewport.scrollTop = 64;
  let finishEdit: (html: string) => void = () => {};
  render.mockImplementationOnce(() => new Promise((resolve) => (finishEdit = resolve)));
  note.value!.markdown = "当前笔记实时更新";
  await vi.waitFor(() => expect(render).toHaveBeenCalledTimes(2));
  expect(shadow()?.querySelector("p")?.textContent).toBe("初始内容");
  viewport.scrollTop = 120;
  finishEdit("<p>已更新</p>");
  await vi.waitFor(() => expect(shadow()?.querySelector("p")?.textContent).toBe("已更新"));
  expect(viewport.scrollTop).toBe(120);
  expect(document.activeElement).toBe(primary);

  host.querySelector<HTMLButtonElement>('[aria-label="刷新参考"]')!.click();
  expect(refresh).toHaveBeenCalledOnce();
  await vi.waitFor(() =>
    expect(shadow()?.querySelector("p")?.textContent).toBe("当前笔记实时更新"),
  );
  expect(viewport.scrollTop).toBe(120);
  expect(document.activeElement).toBe(primary);
});

it("同一笔记的连续输入只渲染最后快照，失效渲染停止继续读取图片", async () => {
  let finishRead: (result: string | null) => void = () => {};
  const readImage = vi.fn(() => new Promise<string | null>((resolve) => (finishRead = resolve)));
  const retiredRender = vi.fn();
  render.mockImplementation(async (snapshot) => {
    if (snapshot.markdown === "带图的快照") {
      expect(await snapshot.readImage?.("first.png")).toBeNull();
      expect(await snapshot.readImage?.("second.png")).toBeNull();
      retiredRender();
    }
    return `<p>${snapshot.markdown}</p>`;
  });
  const { note, shadow } = mount(example(0, "原文"));
  await vi.waitFor(() => expect(shadow()?.querySelector("p")?.textContent).toBe("原文"));
  for (const markdown of ["首个按键", "第二个按键", "最后一个按键"]) {
    note.value!.markdown = markdown;
    await nextTick();
  }
  expect(render).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(shadow()?.querySelector("p")?.textContent).toBe("最后一个按键"));
  expect(render.mock.calls.map(([snapshot]) => snapshot.markdown)).toEqual([
    "原文",
    "最后一个按键",
  ]);

  note.value = { ...example(0, "带图的快照"), readImage };
  await vi.waitFor(() => expect(readImage).toHaveBeenCalledExactlyOnceWith("first.png"));
  note.value = example(1, "新笔记");
  await vi.waitFor(() => expect(shadow()?.querySelector("p")?.textContent).toBe("新笔记"));
  finishRead("data:image/png;base64,aGVsbG8=");
  await vi.waitFor(() => expect(retiredRender).toHaveBeenCalledOnce());
  expect(readImage).toHaveBeenCalledExactlyOnceWith("first.png");
  expect(shadow()?.querySelector("p")?.textContent).toBe("新笔记");
});

it("页内跳转只滚动参考栏，其他正常点击交给宿主并阻止浏览器导航", async () => {
  render.mockResolvedValue(
    '<h2 id="目标">目标</h2><a id="local" href="#%E7%9B%AE%E6%A0%87">章节</a>' +
      '<a id="broken" href="#%ZZ">错误编码</a><a id="other" href="./乙.md#片段">另一篇</a>',
  );
  const { primary, fragment, shadow, scroll, openLink } = mount(example(0, "链接"));
  const root = await vi.waitFor(() => {
    expect(shadow()?.getElementById("目标")).toBeTruthy();
    return shadow()!;
  });
  const viewport = scroll();
  root.getElementById("目标")!.getBoundingClientRect = () => new DOMRect(0, 140, 10, 10);
  viewport.getBoundingClientRect = () => new DOMRect(0, 30, 200, 120);
  primary.focus();
  viewport.scrollTop = 50;
  const local = root.getElementById("local") as HTMLAnchorElement;
  const broken = root.getElementById("broken") as HTMLAnchorElement;
  const other = root.getElementById("other") as HTMLAnchorElement;
  expect(link(local)).toBe(true);
  expect(viewport.scrollTop).toBe(148);
  expect(document.activeElement).toBe(primary);
  expect(link(broken)).toBe(true);
  expect(viewport.scrollTop).toBe(148);
  expect(link(other, "auxclick", 1)).toBe(true);
  expect(link(other, "contextmenu", 2)).toBe(true);
  expect(openLink).not.toHaveBeenCalled();
  expect(link(other)).toBe(true);
  expect(openLink).toHaveBeenCalledExactlyOnceWith("./乙.md#片段");
  fragment.value = "";
  await nextTick();
  expect(viewport.scrollTop).toBe(0);
  expect(document.activeElement).toBe(primary);
});

it("错误和加载状态可读，刷新可重新渲染当前参考", async () => {
  render.mockRejectedValueOnce("无法生成参考内容").mockResolvedValueOnce("<p>已恢复</p>");
  const { host, loading, error, shadow } = mount(example(0, "内容"));
  await vi.waitFor(() =>
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("无法生成参考内容"),
  );
  expect(shadow()?.querySelector("article")?.textContent).toBe("");
  host.querySelector<HTMLButtonElement>('[aria-label="刷新参考"]')!.click();
  await vi.waitFor(() => expect(shadow()?.querySelector("p")?.textContent).toBe("已恢复"));
  loading.value = true;
  await nextTick();
  expect(host.querySelector('[role="status"]')?.textContent).toContain("正在读取参考笔记");
  expect(shadow()?.querySelector("article")?.textContent).toBe("");
  loading.value = false;
  error.value = "无法读取选择的笔记";
  await nextTick();
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("无法读取选择的笔记");
});

import { invoke } from "@tauri-apps/api/core";
import { createPinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, nextTick, type App, type SetupContext } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import MainWindow from "@/features/notes/MainWindow.vue";
import { documentHeadings } from "@/features/notes/document-outline";
import { rankQuickOpenNotes } from "@/features/notes/quick-open";
import { useAppStore } from "@/stores/app";
import { systemService } from "@/services/system.service";
import { useNoteSessionStore } from "@/stores/note-session";
import { useWorkspaceStore } from "@/stores/workspace";
import type { NoteSummary, SearchOptions } from "@/types/api";

const editor = vi.hoisted(() => ({
  focus: vi.fn(),
  jumpToHeading: vi.fn(),
  openSearch: vi.fn(),
  revealSearchMatch: vi.fn(),
  prepareHeadingNavigation: vi.fn(),
}));
const flushTable = vi.hoisted(() => vi.fn(() => true));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@/features/editor/markdown/table-widget", () => ({ flushActiveTableEdit: flushTable }));
vi.mock("@/features/editor/EditorPane.vue", async () => {
  const { h } = await import("vue");
  return {
    default: {
      setup(_props: unknown, { expose }: SetupContext) {
        expose(editor);
        return () => h("div", { class: "test-editor" });
      },
    },
  };
});

function note(relativePath: string, lastOpenedAt: string | null = null): NoteSummary {
  return {
    relativePath,
    title: "正文标题",
    modifiedAt: null,
    size: 2,
    pinned: false,
    lastOpenedAt,
  };
}

const first = note("项目/会议安排.md", "2026-11-27T10:00:00+08:00");
const second = note("资料/API 手册.markdown", "2026-11-25T10:00:00+08:00");
const documentContent = "# 第一层\r\n正文 😀\r\n### 第二标题 ###\r\n";
const searchMatch = { from: 6, to: 11, text: "正文 😀" };
const regexQuery = "正文\\s+.";

it("快速打开按文件名和路径匹配，空搜索按最近打开排序", () => {
  const notes = [second, first];
  expect(rankQuickOpenNotes(notes, "")).toEqual([first, second]);
  expect(rankQuickOpenNotes(notes, "ＡｐＩ")).toEqual([second]);
  expect(rankQuickOpenNotes(notes, "会安")).toEqual([first]);
  expect(rankQuickOpenNotes(notes, "资料\\api")).toEqual([second]);
  expect(rankQuickOpenNotes(notes, "正文标题")).toEqual([]);
});

it("大纲使用 Markdown 标题，排除代码块内容并正确定位 CRLF 文档", () => {
  const content = [
    "简介",
    "====",
    "",
    "~~~markdown",
    "# 不是标题",
    "~~~",
    "",
    "## 标题 😀 ###",
  ].join("\r\n");
  expect(documentHeadings(content)).toEqual([
    { position: 0, level: 1, text: "简介" },
    { position: content.replace(/\r\n/g, "\n").indexOf("## 标题"), level: 2, text: "标题 😀" },
  ]);
});

function key(target: EventTarget, key: string, options: KeyboardEventInit = {}) {
  target.dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options }),
  );
}

function quickOpenInput() {
  const input = document.querySelector<HTMLInputElement>('[aria-label="按文件名或路径查找笔记"]');
  if (!input) throw new Error("没有打开快速打开窗口");
  return input;
}

describe("工作区导航快捷键", () => {
  let app: App;
  let appStore: ReturnType<typeof useAppStore>;
  let workspace: ReturnType<typeof useWorkspaceStore>;
  let session: ReturnType<typeof useNoteSessionStore>;
  let router: ReturnType<typeof createRouter>;
  let noteReadHold: Promise<void> | undefined;

  beforeEach(async () => {
    noteReadHold = undefined;
    flushTable.mockReturnValue(true);
    editor.revealSearchMatch.mockReset().mockReturnValue(true);
    editor.prepareHeadingNavigation.mockReset().mockReturnValue(null);
    vi.mocked(invoke).mockReset();
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      switch (command) {
        case "workspace_get_status":
          return { configured: true, root: "C:/notes", id: "ws-a", exists: true };
        case "note_list":
          return [first, second];
        case "sync_local_overview":
          return { kind: "unbound", lastSuccess: null, failed: false };
        case "note_templates_list":
        case "workspace_list":
        case "trash_list":
        case "recovery_list":
          return [];
        case "workspace_scan":
          return {
            root: "C:/notes",
            entries: ["项目", "项目/子文件夹", "资料"].map((relativePath) => ({
              relativePath,
              name: relativePath.split("/").at(-1),
              isDir: true,
              size: 0,
              modifiedAt: null,
            })),
            truncated: false,
            warnings: [],
          };
        case "config_update":
          return {
            theme: "light",
            editorFontSize: 15,
            sidebarCollapsed: false,
            quickCaptureShortcut: "Ctrl+Shift+N",
          };
        case "search_query":
          if (
            args &&
            "query" in args &&
            args.query === regexQuery &&
            (args.options as SearchOptions | undefined)?.regexp
          ) {
            return [
              {
                ...first,
                title: "联络 正文 甲",
                titleMatch: { from: 3, to: 7 },
                snippet: "前 😀 正文 😀 后",
                snippetMatch: { from: 5, to: 10 },
                matchInTitle: true,
                contentMatch: searchMatch,
              },
            ];
          }
          return args && "query" in args && args.query === "正文"
            ? [{ ...first, snippet: "İ 正文 😀", matchInTitle: false, contentMatch: searchMatch }]
            : [{ ...first, snippet: "会议纪要", matchInTitle: true }];
        case "note_read":
          await noteReadHold;
          return {
            relativePath: args && "relativePath" in args ? args.relativePath : "",
            content: documentContent,
            revision: "rev1",
            modifiedAt: null,
          };
        case "note_preview_prefix":
          return "# 同名标题\n\n磁盘预览正文";
        default:
          return undefined;
      }
    });
    const pinia = createPinia();
    router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/", component: MainWindow },
        { path: "/workspaces", component: { template: "<div>工作区与数据</div>" } },
        { path: "/sync", component: { template: "<div>同步</div>" } },
        { path: "/settings", component: { template: "<div>设置</div>" } },
        { path: "/wiki", component: { template: "<div>Wiki</div>" } },
      ],
    });
    await router.push("/");
    const host = document.createElement("div");
    document.body.append(host);
    app = createApp(MainWindow).use(pinia).use(router);
    appStore = useAppStore(pinia);
    workspace = useWorkspaceStore(pinia);
    session = useNoteSessionStore(pinia);
    app.mount(host);
    await vi.waitFor(() => expect(workspace.notes).toHaveLength(2));
  });

  afterEach(() => {
    session.reset();
    app.unmount();
    document.body.replaceChildren();
  });

  it.each([
    ["whole", true, "上次同步失败"],
    ["paused", true, "同步已暂停"],
    ["disabled", false, "同步已关闭"],
    ["team", false, "上次同步 12/18 09:15"],
    ["team", true, "上次同步失败"],
  ] as const)("状态栏分开显示本地保存和 %s 同步状态", async (kind, failed, expected) => {
    const originalInvoke = vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke)
      .mockClear()
      .mockImplementation(async (command, args) =>
        command === "sync_local_overview"
          ? { kind, failed, lastSuccess: "2026-12-18T09:15:00" }
          : originalInvoke(command, args),
      );
    workspace.status = { ...workspace.status!, id: "ws-b", root: "D:/notes" };
    await session.open(first.relativePath, "ws-b");
    await nextTick();
    const badge = document.querySelector<HTMLAnchorElement>(".statusbar .sync-badge")!;
    expect(document.querySelector(".save-badge")?.textContent).toContain("已保存到本机");
    expect(badge.textContent?.trim()).toBe(expected);
    expect(badge.getAttribute("aria-label")).toContain(expected);
    expect(badge.title).toContain("工作区上次成功");
    expect(badge.title).toContain("本篇同步范围待检查");
    expect(badge.title).toContain(expected + "。未自动检查远端");
    expect(badge.getAttribute("href")).toBe(kind === "team" ? "/sync?tab=team-directory" : "/sync");
    expect(badge.classList.contains("failed")).toBe(
      (kind === "whole" || kind === "team") && failed,
    );
    expect(badge.querySelector(".sync-time")?.textContent?.trim()).toBe(
      kind === "team" && !failed ? "09:15" : undefined,
    );
    const commands = vi.mocked(invoke).mock.calls.map(([command]) => command);
    expect([...new Set(commands.filter((name) => /^(team_)?sync_/.test(name)))]).toEqual([
      "sync_local_overview",
    ]);
    expect(vi.mocked(invoke)).toHaveBeenCalledWith(
      "sync_local_overview",
      expect.objectContaining({ workspaceId: "ws-b", notePath: first.relativePath }),
    );
  });

  it.each([
    [true, false, "上次预览失败"],
    [false, true, "上次同步已取消"],
  ])(
    "团队预览和取消均不能当作成功，范围外笔记单独提示 %s / %s",
    async (previewFailed, cancelled, label) => {
      const originalInvoke = vi.mocked(invoke).getMockImplementation()!;
      vi.mocked(invoke)
        .mockClear()
        .mockImplementation(async (command, args) =>
          command === "sync_local_overview"
            ? {
                kind: "team",
                failed: previewFailed,
                previewFailed,
                cancelled,
                fileIncluded: false,
                lastSuccess: "2026-12-01T10:15:00",
                lastAttempt: "2026-12-20T09:21:00",
              }
            : originalInvoke(command, args),
        );
      workspace.status = { ...workspace.status!, id: "ws-b", root: "D:/notes" };
      await session.open(first.relativePath, "ws-b");
      const badge = document.querySelector<HTMLAnchorElement>(".statusbar .sync-badge")!;
      await vi.waitFor(() => expect(badge.textContent).toContain(label));
      expect(badge.title).toContain("09:21");
      expect(badge.title).toContain("10:15");
      expect(badge.title).toContain("本篇不在同步范围内");
      expect(badge.classList.contains("failed")).toBe(previewFailed);
      expect(
        vi
          .mocked(invoke)
          .mock.calls.filter(([name]) => /^(team_sync_|cloud_|sync_(?!local_overview))/.test(name)),
      ).toHaveLength(0);
    },
  );

  it("进入 Wiki 前保留未提交表格和保存失败的笔记", async () => {
    const openWiki = async () => {
      document.querySelector<HTMLButtonElement>('.topbar button[aria-label="工具"]')!.click();
      await nextTick();
      document
        .querySelector<HTMLButtonElement>('.topbar [role="menu"] button[title="打开 Wiki"]')!
        .click();
    };
    const flush = vi.spyOn(session, "flushUntilClean").mockResolvedValue(false);
    flushTable.mockReturnValue(false);
    await openWiki();
    await nextTick();
    expect(flush).not.toHaveBeenCalled();
    expect(router.currentRoute.value.path).toBe("/");
    flushTable.mockReturnValue(true);
    await openWiki();
    await nextTick();
    expect(flush).toHaveBeenCalledOnce();
    expect(router.currentRoute.value.path).toBe("/");
    flush.mockResolvedValue(true);
    await openWiki();
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe("/wiki"));
  });

  it("打开和切换目录集中到左侧，根笔记和子目录文件按文件名显示并能直接打开", async () => {
    const rootNote = note("根说明.md");
    workspace.notes.push(rootNote);
    await nextTick();
    expect(document.querySelector('.topbar select, .topbar [aria-label="打开文件夹"]')).toBeNull();
    expect(document.querySelector('.sidebar [aria-label="打开文件夹"]')).not.toBeNull();
    expect(document.querySelector('.sidebar [aria-label="切换已打开的文件夹"]')).not.toBeNull();
    expect(document.querySelector<HTMLSelectElement>(".folder-picker")!.title).toBe("C:/notes");
    const treeNote = (path: string) =>
      document.querySelector<HTMLButtonElement>(`.tree-note[title="${path}"]`)!;
    expect(treeNote(second.relativePath).textContent).toContain("API 手册.markdown");
    treeNote(first.relativePath).click();
    await vi.waitFor(() => expect(workspace.selectedPath).toBe(first.relativePath));
    expect(session.workspaceId).toBe("ws-a");
    expect(workspace.selectedFolder).toBe("项目");
    expect(invoke).toHaveBeenCalledWith("note_read", {
      relativePath: first.relativePath,
      workspaceId: "ws-a",
    });
    treeNote(rootNote.relativePath).click();
    await vi.waitFor(() => expect(workspace.selectedPath).toBe(rootNote.relativePath));
    expect(workspace.selectedFolder).toBeNull();
    key(window, "3", { ctrlKey: true, shiftKey: true });
    await vi.waitFor(() => expect(document.activeElement).toBe(treeNote(rootNote.relativePath)));
  });

  it("树中打开失败不会改变现有笔记和目录筛选，未提交表格阻止打开", async () => {
    await session.open(first.relativePath);
    workspace.selectNote(first.relativePath);
    workspace.selectFolder("项目");
    session.updateContent("尚未保存的文字");
    const open = vi.spyOn(session, "open").mockResolvedValue(false);
    const button = document.querySelector<HTMLButtonElement>(
      `.tree-note[title="${second.relativePath}"]`,
    )!;
    flushTable.mockReturnValue(false);
    button.click();
    await nextTick();
    expect(open).not.toHaveBeenCalled();
    flushTable.mockReturnValue(true);
    button.click();
    await nextTick();
    expect(open).toHaveBeenCalledWith(second.relativePath, "ws-a");
    expect(workspace.selectedPath).toBe(first.relativePath);
    expect(workspace.selectedFolder).toBe("项目");
    expect(session.content).toBe("尚未保存的文字");
  });

  it.each(["switch", "relocate"])(
    "树中打开等待期间 %s 后，旧回报不会选择新库中的同名路径",
    async (change) => {
      let resolveOpen!: (opened: boolean) => void;
      vi.spyOn(session, "open").mockImplementation(
        () =>
          new Promise<boolean>((resolve) => {
            resolveOpen = resolve;
          }),
      );
      document
        .querySelector<HTMLButtonElement>(`.tree-note[title="${first.relativePath}"]`)!
        .click();
      await nextTick();
      expect(document.querySelector<HTMLButtonElement>('[aria-label="打开文件夹"]')!.disabled).toBe(
        true,
      );
      workspace.status = {
        ...workspace.status!,
        id: change === "switch" ? "ws-b" : "ws-a",
        root: "D:/other",
      };
      workspace.selectNote(second.relativePath);
      workspace.selectFolder("资料");
      resolveOpen(true);
      await nextTick();
      expect(workspace.selectedPath).toBe(second.relativePath);
      expect(workspace.selectedFolder).toBe("资料");
    },
  );

  it("左侧切换目录保留原有保存门禁，失败恢复选择框，不把相同名称当成相同目录", async () => {
    workspace.workspaces = ["a", "b"].map((id) => ({
      id: `ws-${id}`,
      root: `C:/notes-${id}`,
      name: "笔记",
      state: "active",
      lineageId: null,
      lastOpenedAt: null,
      isCurrent: id === "a",
    }));
    const switchRoot = vi.spyOn(workspace, "switchWorkspace").mockResolvedValue(false);
    await nextTick();
    const select = document.querySelector<HTMLSelectElement>(".folder-picker")!;
    expect(select.options[0]!.textContent).toContain("C:/notes-a");
    expect(select.options[1]!.textContent).toContain("C:/notes-b");
    const change = () => {
      select.value = "ws-b";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    };
    flushTable.mockReturnValue(false);
    change();
    await nextTick();
    expect(switchRoot).not.toHaveBeenCalled();
    expect(select.value).toBe("ws-a");
    flushTable.mockReturnValue(true);
    change();
    await nextTick();
    expect(switchRoot).toHaveBeenCalledWith("ws-b");
    expect(select.value).toBe("ws-a");
  });

  it("左侧打开目录走原目录选择流程；退出锁期间禁止切换和打开", async () => {
    const choose = vi.spyOn(workspace, "chooseRoot").mockResolvedValue(false);
    const button = document.querySelector<HTMLButtonElement>('[aria-label="打开文件夹"]')!;
    flushTable.mockReturnValue(false);
    button.click();
    await nextTick();
    expect(choose).not.toHaveBeenCalled();
    flushTable.mockReturnValue(true);
    button.click();
    await nextTick();
    expect(choose).toHaveBeenCalledOnce();
    await session.open(first.relativePath);
    session.updateContent("退出期间保存");
    let finishWrite!: (value: unknown) => void;
    const originalInvoke = vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation((command, args) =>
      command === "note_write"
        ? new Promise((resolve) => {
            finishWrite = resolve;
          })
        : originalInvoke(command, args),
    );
    const exit = session.prepareExit();
    await vi.waitFor(() => expect(session.exitLocked).toBe(true));
    expect(button.disabled).toBe(true);
    expect(document.querySelector<HTMLSelectElement>(".folder-picker")!.disabled).toBe(true);
    expect(document.querySelector(".folder-list")!.hasAttribute("inert")).toBe(true);
    finishWrite({
      relativePath: first.relativePath,
      content: "退出期间保存",
      revision: "rev2",
      modifiedAt: null,
    });
    await exit;
    await nextTick();
    expect(button.disabled).toBe(false);
  });

  it("树笔记等待草稿时切换到其他标签，迟到结果不能覆盖选择或抢焦点", async () => {
    let finishRecovery!: () => void;
    const hold = new Promise<void>((resolve) => {
      finishRecovery = resolve;
    });
    const originalInvoke = vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (
        command === "recovery_get" &&
        args &&
        "relativePath" in args &&
        args.relativePath === first.relativePath
      ) {
        await hold;
        return null;
      }
      return originalInvoke(command, args);
    });
    document.querySelector<HTMLButtonElement>(`.tree-note[title="${first.relativePath}"]`)!.click();
    await vi.waitFor(() => expect(session.path).toBe(first.relativePath));
    expect(session.loading).toBe(false);
    await session.open(second.relativePath);
    workspace.selectNote(second.relativePath);
    workspace.selectFolder("资料");
    editor.focus.mockClear();
    finishRecovery();
    await vi.waitFor(() =>
      expect(document.querySelector<HTMLButtonElement>('[aria-label="打开文件夹"]')!.disabled).toBe(
        false,
      ),
    );
    expect(session.path).toBe(second.relativePath);
    expect(workspace.selectedPath).toBe(second.relativePath);
    expect(workspace.selectedFolder).toBe("资料");
    expect(editor.focus).not.toHaveBeenCalled();
  });

  it("笔记列表先出现时 Ctrl+P 不等待系统提示和事件订阅", async () => {
    app.unmount();
    let ready!: (value: boolean) => void;
    const prompt = vi.spyOn(systemService, "defaultAppsPrompt").mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          ready = resolve;
        }),
    );
    const pinia = createPinia();
    app = createApp(MainWindow).use(pinia).use(router);
    workspace = useWorkspaceStore(pinia);
    session = useNoteSessionStore(pinia);
    app.mount(document.body.appendChild(document.createElement("div")));
    try {
      await vi.waitFor(() => expect(workspace.notes).toHaveLength(2));
      expect(prompt).toHaveBeenCalledOnce();
      key(window, "p", { ctrlKey: true });
      await nextTick();
      expect(quickOpenInput()).toBeTruthy();
    } finally {
      ready(false);
      prompt.mockRestore();
    }
  });

  it("Ctrl+P 跳转使用本次打开时的编辑器正文和标题位置", async () => {
    expect(await session.open(first.relativePath)).toBe(true);
    workspace.selectNote(first.relativePath);
    await nextTick();
    const markdown = "# 编辑器中的新标题\n\n## 另一个标题";
    const jump = vi.fn(() => true);
    editor.prepareHeadingNavigation.mockReturnValue({ markdown, jump, restoreFocus: vi.fn() });
    key(window, "p", { ctrlKey: true });
    await vi.waitFor(() => expect(document.activeElement).toBe(quickOpenInput()));
    const input = quickOpenInput();
    input.value = "@另一个";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await nextTick();
    expect(input.getAttribute("aria-label")).toBe("搜索当前文档标题");
    key(input, "Enter");
    expect(jump).toHaveBeenCalledExactlyOnceWith(markdown.indexOf("## 另一个标题"));
    await nextTick();
    expect(session.path).toBe(first.relativePath);
    expect(session.content).toBe(documentContent);
    await vi.waitFor(() =>
      expect(document.querySelector('[aria-label="搜索当前文档标题"]')).toBeNull(),
    );
  });

  it("Ctrl+P 跨目录打开时定位所在文件夹，新建位置跟随当前笔记", async () => {
    workspace.selectFolder("项目");
    key(window, "p", { ctrlKey: true });
    await vi.waitFor(() => expect(document.activeElement).toBe(quickOpenInput()));
    const input = quickOpenInput();
    key(input, "ArrowDown");
    await nextTick();
    expect(input.getAttribute("aria-activedescendant")).toBe("quick-open-option-1");
    key(input, "Enter");
    await vi.waitFor(() => expect(workspace.selectedPath).toBe(second.relativePath));
    expect(session.workspaceId).toBe("ws-a");
    expect(workspace.selectedFolder).toBe("资料");
    workspace.selectFolder("项目");
    key(window, "n", { ctrlKey: true });
    await nextTick();
    expect(document.querySelector<HTMLSelectElement>("#create-note-form select")?.value).toBe(
      "资料",
    );
    expect(invoke).not.toHaveBeenCalledWith("search_query", expect.anything());
    expect(editor.focus).toHaveBeenCalledOnce();
  });

  it("Ctrl+P 就地预览草稿，箭头仅向当前工作区请求高亮笔记，Esc 保留编辑会话", async () => {
    expect(await session.open(first.relativePath)).toBe(true);
    session.updateContent("# 标题\n\n尚未保存的会议内容");
    key(window, "p", { ctrlKey: true });
    await vi.waitFor(() => expect(document.activeElement).toBe(quickOpenInput()));
    const preview = () => document.querySelector("#quick-open-preview")?.textContent;
    expect(preview()).toContain("尚未保存的会议内容");
    expect(preview()).toContain("含未保存编辑");
    expect(invoke).not.toHaveBeenCalledWith("note_preview_prefix", expect.anything());
    key(quickOpenInput(), "ArrowDown");
    await vi.waitFor(() => expect(preview()).toContain("磁盘预览正文"));
    expect(preview()).toContain("资料");
    expect(preview()).not.toContain("尚未保存");
    expect(invoke).toHaveBeenCalledWith("note_preview_prefix", {
      relativePath: second.relativePath,
      workspaceId: "ws-a",
      expectedWorkspaceRoot: "C:/notes",
    });
    expect(invoke).not.toHaveBeenCalledWith(
      "note_read",
      expect.objectContaining({ relativePath: second.relativePath }),
    );
    key(quickOpenInput(), "Escape");
    await vi.waitFor(() => expect(preview()).toBeUndefined());
    expect(session.path).toBe(first.relativePath);
    expect(session.content).toContain("尚未保存的会议内容");
  });

  it("输入法组合期间 Esc 和 Enter 由输入法处理，结束后 Esc 恢复焦点", async () => {
    const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="快速打开笔记"]')!;
    trigger.focus();
    trigger.click();
    await vi.waitFor(() => expect(document.activeElement).toBe(quickOpenInput()));
    const input = quickOpenInput();
    input.dispatchEvent(new CompositionEvent("compositionstart"));
    key(input, "Enter");
    key(input, "Escape");
    await nextTick();
    expect(document.activeElement).toBe(input);
    expect(session.path).toBeNull();
    input.dispatchEvent(new CompositionEvent("compositionend"));
    key(input, "Escape");
    await vi.waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it("跨笔记快捷键搜索整个工作区，正文查找从侧栏打开", async () => {
    expect(await session.open(first.relativePath)).toBe(true);
    workspace.selectFolder("项目");
    const target = document.querySelector(".test-editor")!;
    const editorKeymap = vi.fn((event: Event) => event.preventDefault());
    target.addEventListener("keydown", editorKeymap);
    key(target, "f", { ctrlKey: true, shiftKey: true });
    await vi.waitFor(() =>
      expect(document.activeElement?.getAttribute("aria-label")).toBe("搜索标题与正文"),
    );
    expect(editorKeymap).not.toHaveBeenCalled();
    expect(workspace.selectedFolder).toBeNull();
    key(document.activeElement!, "f", { ctrlKey: true });
    expect(editor.openSearch).not.toHaveBeenCalled();
    const sidebar = document.querySelector(".sidebar")!;
    key(sidebar, "f", { ctrlKey: true });
    expect(editor.openSearch).toHaveBeenCalledWith(false);
    key(sidebar, "h", { ctrlKey: true });
    expect(editor.openSearch).toHaveBeenCalledWith(true);
  });

  it.each(["点击", "回车"])("跨笔记搜索用%s打开结果时定位正文，并保留搜索", async (action) => {
    const input = document.querySelector<HTMLInputElement>('[aria-label="搜索标题与正文"]')!;
    input.value = "正文";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    if (action === "回车") key(input, "Enter");
    else {
      await vi.waitFor(() =>
        expect(document.querySelector(".note-snippet mark")?.textContent).toBe("正文"),
      );
      expect(document.querySelector(".note-snippet")?.textContent).toBe("İ 正文 😀");
      document.querySelector<HTMLButtonElement>(".note-item")!.click();
    }
    await vi.waitFor(() =>
      expect(editor.revealSearchMatch).toHaveBeenCalledExactlyOnceWith(searchMatch),
    );
    expect(session.path).toBe(first.relativePath);
    expect(workspace.searchQuery).toBe("正文");
  });

  it("仅匹配文件名时打开笔记并保留其正文选区", async () => {
    const search = document.querySelector<HTMLInputElement>('[aria-label="搜索标题与正文"]')!;
    search.value = "会议";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    key(search, "Enter");
    await vi.waitFor(() => expect(session.path).toBe(first.relativePath));
    await nextTick();
    expect(editor.revealSearchMatch).not.toHaveBeenCalled();
  });

  it("正则搜索使用服务端的预览范围与正文位置", async () => {
    key(window, "f", { ctrlKey: true, shiftKey: true });
    const input = document.querySelector<HTMLInputElement>('[aria-label="搜索标题与正文"]')!;
    await vi.waitFor(() => expect(document.activeElement).toBe(input));
    const toggle = document.querySelector<HTMLButtonElement>('[aria-label="正则表达式"]')!;
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    input.value = regexQuery;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    toggle.click();

    await vi.waitFor(() => {
      expect(toggle.getAttribute("aria-pressed")).toBe("true");
      expect(document.querySelector(".note-title mark")?.textContent).toBe("正文 甲");
      expect(document.querySelector(".note-snippet mark")?.textContent).toBe("正文 😀");
    });
    expect(document.querySelector(".note-snippet")?.textContent).toBe("前 😀 正文 😀 后");
    expect(invoke).toHaveBeenCalledWith(
      "search_query",
      expect.objectContaining({
        query: regexQuery,
        options: { caseSensitive: false, wholeWord: false, regexp: true },
      }),
    );
    key(input, "Enter");
    await vi.waitFor(() =>
      expect(editor.revealSearchMatch).toHaveBeenCalledExactlyOnceWith(searchMatch),
    );
    const clear = document.querySelector<HTMLButtonElement>('[aria-label="清空搜索"]')!;
    clear.focus();
    clear.click();
    await nextTick();
    expect(input.value).toBe("");
    expect(document.activeElement).toBe(input);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
  });

  it("等待打开笔记时更改搜索选项不会定位旧结果", async () => {
    const input = document.querySelector<HTMLInputElement>('[aria-label="搜索标题与正文"]')!;
    input.value = "正文";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(document.querySelector(".note-snippet mark")).not.toBeNull());
    let finishRead!: () => void;
    noteReadHold = new Promise<void>((resolve) => {
      finishRead = resolve;
    });
    try {
      document.querySelector<HTMLButtonElement>(".note-item")!.click();
      await vi.waitFor(() => expect(session.loading).toBe(true));
      const toggle = document.querySelector<HTMLButtonElement>('[aria-label="区分大小写"]')!;
      toggle.click();
      await vi.waitFor(() => expect(toggle.getAttribute("aria-pressed")).toBe("true"));
    } finally {
      finishRead();
    }
    await vi.waitFor(() => expect(session.path).toBe(first.relativePath));
    await nextTick();
    expect(editor.revealSearchMatch).not.toHaveBeenCalled();
  });

  it("Ctrl+Shift+1 打开大纲，点击标题跳转到编辑器中的正确位置", async () => {
    expect(await session.open(first.relativePath)).toBe(true);
    key(window, "!", { code: "Digit1", ctrlKey: true, shiftKey: true });
    await nextTick();
    const outline = document.querySelector('[aria-label="文档大纲"]');
    expect(outline?.textContent).toContain("第二标题");
    const headings = outline?.querySelectorAll<HTMLButtonElement>(".heading-button");
    headings?.[1]?.click();
    expect(editor.jumpToHeading).toHaveBeenCalledWith(
      documentContent.replace(/\r\n/g, "\n").indexOf("### 第二标题"),
    );
    key(window, "!", { code: "Digit1", ctrlKey: true, shiftKey: true });
    await nextTick();
    expect(document.querySelector('[aria-label="文档大纲"]')).toBeNull();
  });

  it("独立收起笔记列表时保留编辑内容、树导航和列表筛选，展开时恢复原列表", async () => {
    await session.open(first.relativePath);
    session.updateContent("未保存的修改");
    workspace.selectFolder("项目");
    const toggle = document.querySelector<HTMLButtonElement>(".note-list-toggle")!;
    const list = document.querySelector<HTMLElement>("#note-list")!;
    toggle.click();
    await nextTick();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(list.style.display).toBe("none");
    expect(document.querySelector(".sidebar.collapsed")).toBeNull();
    document.querySelector<HTMLButtonElement>('.folder-select[title="资料"]')!.click();
    await nextTick();
    expect(workspace.selectedFolder).toBe("资料");
    expect(list.style.display).toBe("none");
    expect(session.content).toBe("未保存的修改");
    expect(session.dirty).toBe(true);
    toggle.click();
    await nextTick();
    expect(document.querySelector("#note-list")).toBe(list);
    expect(list.style.display).not.toBe("none");
    expect(list.querySelector(".pane-title")?.textContent).toContain("资料");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(workspace.selectedFolder).toBe("资料");
  });

  it("列表收起时，回收站、恢复中心、收藏及搜索均能临时显示，回到树后恢复折叠", async () => {
    appStore.noteListCollapsed = true;
    await nextTick();
    const list = document.querySelector<HTMLElement>("#note-list")!;
    for (const label of ["回收站", "恢复中心", "置顶笔记", "最近打开", "全部笔记"]) {
      if (label === "回收站" || label === "恢复中心") {
        document
          .querySelector<HTMLButtonElement>('.sidebar-nav button[aria-label="更多"]')!
          .click();
        await nextTick();
        expect(
          document.querySelector(`.sidebar-nav [role="menu"] [title="${label}"]`),
        ).not.toBeNull();
      }
      document.querySelector<HTMLButtonElement>(`.sidebar [title="${label}"]`)!.click();
      await nextTick();
      expect(list.style.display).not.toBe("none");
      expect(appStore.noteListCollapsed).toBe(true);
      document.querySelector<HTMLButtonElement>(".note-list-toggle")!.click();
      await nextTick();
      expect(list.style.display).toBe("none");
    }
    key(window, "f", { ctrlKey: true, shiftKey: true });
    await vi.waitFor(() => expect(document.activeElement).toBe(list.querySelector("input")));
    expect(list.style.display).not.toBe("none");
    document.querySelector<HTMLButtonElement>(`.tree-note[title="${first.relativePath}"]`)!.click();
    await vi.waitFor(() => expect(workspace.selectedPath).toBe(first.relativePath));
    expect(list.style.display).toBe("none");
    expect(appStore.noteListCollapsed).toBe(true);
    expect(invoke).not.toHaveBeenCalledWith("config_update", expect.anything());
  });

  it("Ctrl+Shift+2 聚焦笔记列表并保留当前搜索和文件夹筛选", async () => {
    expect(await session.open(first.relativePath)).toBe(true);
    workspace.selectNote(first.relativePath);
    workspace.selectFolder("项目");
    await nextTick();
    const search = document.querySelector<HTMLInputElement>(
      '[aria-label="搜索当前文件夹的标题与正文"]',
    )!;
    search.value = "会议";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(workspace.searchHits).toHaveLength(1));
    appStore.noteListCollapsed = true;
    key(window, "!", { code: "Digit1", ctrlKey: true, shiftKey: true });
    await nextTick();
    expect(document.querySelector<HTMLElement>("#note-list")!.style.display).toBe("none");

    key(window, "@", { code: "Digit2", ctrlKey: true, shiftKey: true });
    await vi.waitFor(() => expect(document.activeElement?.matches(".note-item.active")).toBe(true));
    expect(document.querySelector<HTMLElement>("#note-list")!.style.display).not.toBe("none");
    expect(appStore.noteListCollapsed).toBe(true);
    expect(document.querySelector('.outline-dock [aria-label="文档大纲"]')).not.toBeNull();
    expect(document.querySelector('.sidebar [aria-label="文件夹树"]')).not.toBeNull();
    expect(search.value).toBe("会议");
    expect(workspace.viewMode).toBe("search");
    expect(workspace.searchQuery).toBe("会议");
    expect(workspace.selectedFolder).toBe("项目");
    expect(session.path).toBe(first.relativePath);
  });

  it("Ctrl+Shift+3 展开文件夹树并聚焦已选目录，不打开其他笔记", async () => {
    expect(await session.open(first.relativePath)).toBe(true);
    workspace.selectNote(first.relativePath);
    workspace.selectFolder("项目/子文件夹");
    appStore.sidebarCollapsed = true;
    await nextTick();
    expect(document.querySelector(".sidebar")?.classList.contains("collapsed")).toBe(true);

    key(window, "#", { code: "Digit3", ctrlKey: true, shiftKey: true });
    await vi.waitFor(() =>
      expect(document.activeElement?.getAttribute("title")).toBe("项目/子文件夹"),
    );
    expect(document.querySelector(".sidebar")?.classList.contains("collapsed")).toBe(false);
    expect(workspace.currentWorkspaceId).toBe("ws-a");
    expect(workspace.selectedFolder).toBe("项目/子文件夹");
    expect(session.path).toBe(first.relativePath);
    expect(invoke).toHaveBeenCalledWith("config_update", { patch: { sidebarCollapsed: false } });
  });

  it("Ctrl+Shift+3 重新展开已选目录手动折叠的父目录", async () => {
    const selectedFolder = "项目/子文件夹";
    const folderButton = () =>
      document.querySelector<HTMLButtonElement>(`.folder-select[title="${selectedFolder}"]`);
    folderButton()!.click();
    workspace.selectNote(first.relativePath);
    await nextTick();
    const parentToggle = document
      .querySelector('.folder-select[title="项目"]')!
      .parentElement!.querySelector<HTMLButtonElement>(".chevron")!;
    parentToggle.click();
    await nextTick();
    expect(folderButton()).toBeNull();
    expect(workspace.selectedFolder).toBe(selectedFolder);

    key(window, "#", { code: "Digit3", ctrlKey: true, shiftKey: true });
    await vi.waitFor(() => expect(parentToggle.getAttribute("aria-expanded")).toBe("true"));
    expect(document.activeElement).toBe(folderButton());
    expect(workspace.selectedFolder).toBe(selectedFolder);
  });

  it("组字或模态框活动时，笔记列表和文件夹树快捷键不会移动焦点", async () => {
    appStore.sidebarCollapsed = true;
    const button = document.querySelector<HTMLButtonElement>('button[aria-label="快速打开笔记"]')!;
    button.focus();
    key(button, "@", { code: "Digit2", ctrlKey: true, shiftKey: true, isComposing: true });
    expect(document.activeElement).toBe(button);

    button.click();
    await vi.waitFor(() => expect(document.activeElement).toBe(quickOpenInput()));
    key(quickOpenInput(), "#", { code: "Digit3", ctrlKey: true, shiftKey: true });
    await nextTick();
    expect(appStore.sidebarCollapsed).toBe(true);
    expect(document.activeElement).toBe(quickOpenInput());
  });

  it("未提交的表格输入阻止快速打开、跨笔记搜索和大纲跳转", async () => {
    expect(await session.open(first.relativePath)).toBe(true);
    key(window, "!", { code: "Digit1", ctrlKey: true, shiftKey: true });
    await nextTick();
    const heading = document.querySelector<HTMLButtonElement>(".heading-button")!;
    flushTable.mockReturnValue(false);

    key(window, "p", { ctrlKey: true });
    key(window, "F", { ctrlKey: true, shiftKey: true });
    key(window, "@", { code: "Digit2", ctrlKey: true, shiftKey: true });
    key(window, "#", { code: "Digit3", ctrlKey: true, shiftKey: true });
    heading.click();
    await nextTick();
    expect(document.querySelector('[aria-label="按文件名或路径查找笔记"]')).toBeNull();
    expect(document.activeElement?.getAttribute("aria-label")).not.toBe("搜索标题与正文");
    expect(document.querySelector('[aria-label="文档大纲"]')).not.toBeNull();
    expect(editor.jumpToHeading).not.toHaveBeenCalled();
    expect(session.path).toBe(first.relativePath);
  });
});

// @vitest-environment jsdom

import { invoke } from "@tauri-apps/api/core";
import { createPinia } from "pinia";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp, nextTick, type App } from "vue";
import EditorPane from "@/features/editor/EditorPane.vue";
import {
  recordNoteNavigation,
  type NoteNavigationLocation,
} from "@/features/editor/note-navigation";
import { useNoteSessionStore } from "@/stores/note-session";
import { useOpenFilesStore } from "@/stores/open-files";
import { useToastStore } from "@/stores/toast";
import { useWorkspaceStore } from "@/stores/workspace";

const editor = vi.hoisted(() => ({
  href: "",
  linkOrigin: undefined as { tableCell: { sourceOffset: number } } | undefined,
  captureMarkdown: vi.fn(() => ""),
  capturePosition: vi.fn(() => null),
  captureNavigationPosition: vi.fn(() => ({ anchor: 2, head: 1, scrollTop: 0, scrollLeft: 0 })),
  restoreNavigationPosition: vi.fn(() => true),
  focus: vi.fn(),
  jumpToAnchor: vi.fn(() => true),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@/app/router", () => ({ router: { currentRoute: { value: { path: "/" } } } }));
vi.mock("@/features/editor/MarkdownEditor.vue", async () => {
  const { defineComponent, h } = await import("vue");
  return {
    default: defineComponent({
      inheritAttrs: false,
      props: { readOnly: Boolean },
      emits: ["openLink"],
      setup(_props, { emit, expose }) {
        expose(editor);
        return () =>
          h("button", {
            class: "follow-test-link",
            "data-readonly": String(_props.readOnly),
            onClick: () => emit("openLink", editor.href, editor.linkOrigin),
          });
      },
    }),
  };
});

const root = "D:/Synthetic/Links";
const originPath = "Inbox/来源.md";
const targetPath = "资料/新笔记.markdown";
const input = {
  workspaceId: "ws-links",
  expectedWorkspaceRoot: root,
  relativePath: targetPath,
  inferMarkdownExtension: false,
};
const preview = { relativePath: targetPath, parentIdentity: "test-parent" };
let app: App | undefined;
let workspace: ReturnType<typeof useWorkspaceStore>;
let session: ReturnType<typeof useNoteSessionStore>;
let toast: ReturnType<typeof useToastStore>;
type TestIpc = (args: unknown) => Promise<unknown>;
const prepare = vi.fn<TestIpc>();
const create = vi.fn<TestIpc>();
const prepareOutbound = vi.fn<TestIpc>();
const confirmOutbound = vi.fn<TestIpc>();
const resolveFile = vi.fn<TestIpc>();
const takeNoteLinks = vi.fn();
const traverseReading = vi.fn();
const otherWorkspace = {
  id: "ws-sibling",
  root: "D:/Synthetic/Sibling",
  configured: true,
  exists: true,
};
const sourceWorkspace = { id: input.workspaceId, root, configured: true, exists: true };
const outboundHref = "../../Sibling/Inbox/来源.md#";
const outboundPath = `${otherWorkspace.root}/${originPath}`;

function note(relativePath: string) {
  return { relativePath, content: "", revision: `revision:${relativePath}`, modifiedAt: null };
}

function dialog() {
  return document.querySelector('[role="dialog"][aria-label="创建链接目标"]');
}

function outboundDialog() {
  return document.querySelector('[role="dialog"][aria-label="打开工作区外的链接"]');
}

function clickLink() {
  document.querySelector<HTMLButtonElement>(".follow-test-link")!.click();
}

async function button(label: string) {
  await vi.waitFor(() => expect(dialog()).not.toBeNull());
  return [...dialog()!.querySelectorAll("button")].find(
    (element) => element.textContent?.trim() === label,
  )!;
}

async function outboundButton(label: string) {
  await vi.waitFor(() => expect(outboundDialog()).not.toBeNull());
  return [...outboundDialog()!.querySelectorAll("button")].find(
    (element) => element.textContent?.trim() === label,
  )!;
}

beforeEach(async () => {
  vi.clearAllMocks();
  editor.href = "../资料/新笔记.markdown#后续";
  editor.linkOrigin = undefined;
  prepare.mockReset().mockResolvedValue(preview);
  create.mockReset().mockResolvedValue(note(targetPath));
  prepareOutbound
    .mockReset()
    .mockResolvedValue({ token: "native-preview", path: outboundPath, workspaceName: null });
  confirmOutbound.mockReset().mockResolvedValue({ kind: "external" });
  resolveFile.mockReset().mockRejectedValue({ code: "WORKSPACE_NOT_FOUND", message: "文件不存在" });
  takeNoteLinks.mockReset().mockResolvedValue([]);
  traverseReading.mockReset().mockResolvedValue(true);
  let registeredCurrent = sourceWorkspace;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    switch (command) {
      case "note_read":
        return note(String((args as { relativePath: string }).relativePath));
      case "workspace_resolve_file":
        return resolveFile(args);
      case "workspace_prepare_relative_link":
        return prepareOutbound(args);
      case "workspace_confirm_relative_link":
        return confirmOutbound(args);
      case "workspace_switch":
        registeredCurrent =
          (args as { workspaceId: string }).workspaceId === otherWorkspace.id
            ? otherWorkspace
            : sourceWorkspace;
        return registeredCurrent;
      case "workspace_get_status":
        return registeredCurrent;
      case "workspace_list":
        return [sourceWorkspace, otherWorkspace];
      case "open_files_take":
        return [];
      case "open_note_links_take":
        return takeNoteLinks();
      case "external_traverse_reading":
        return traverseReading(args);
      case "note_prepare_link_target":
        return prepare(args);
      case "note_create_link_target":
        return create(args);
      case "note_list":
        return [originPath, targetPath].map((relativePath) => ({
          relativePath,
          title: relativePath,
          modifiedAt: null,
          size: 0,
          pinned: false,
          lastOpenedAt: null,
        }));
      default:
        return null;
    }
  });
  const pinia = createPinia();
  workspace = useWorkspaceStore(pinia);
  session = useNoteSessionStore(pinia);
  toast = useToastStore(pinia);
  workspace.status = { configured: true, root, id: input.workspaceId, exists: true };
  expect(await session.open(originPath, input.workspaceId)).toBe(true);
  workspace.selectNote(originPath);
  app = createApp(EditorPane).use(pinia);
  app.mount(document.body.appendChild(document.createElement("div")));
  await nextTick();
});

it("closes the selected header tab through its own button without activating it", async () => {
  expect(await session.open(targetPath, input.workspaceId)).toBe(true);
  await nextTick();
  const background = document.querySelector<HTMLButtonElement>('button[aria-label="关闭 来源"]')!;
  expect(background.previousElementSibling?.getAttribute("role")).toBe("tab");
  background.click();
  await vi.waitFor(() => expect(document.body.contains(background)).toBe(false));
  expect(session.path).toBe(targetPath);
  expect(session.openSessions).toHaveLength(1);

  const last = document.querySelector<HTMLButtonElement>(
    'button[aria-label="关闭 新笔记.markdown"]',
  )!;
  last.click();
  await vi.waitFor(() => expect(session.path).toBeNull());
  expect(session.openSessions).toHaveLength(0);
  expect(session.canReopenTab).toBe(true);
});

it("shares the reading-navigation lock with tab activation until its preview completes", async () => {
  expect(await session.open(targetPath, input.workspaceId)).toBe(true);
  expect(await session.open(originPath, input.workspaceId)).toBe(true);
  workspace.selectNote(originPath);
  await nextTick();
  let finishPreview = () => {};
  prepareOutbound.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishPreview = () =>
          resolve({ token: "delayed-preview", path: outboundPath, workspaceName: null });
      }),
  );
  editor.href = outboundHref;
  clickLink();
  await vi.waitFor(() => expect(prepareOutbound).toHaveBeenCalledOnce());
  const targetTab = document.querySelector<HTMLButtonElement>(
    'button[aria-label="关闭 新笔记.markdown"]',
  )!.previousElementSibling as HTMLButtonElement;
  targetTab.click();
  await nextTick();
  expect(session.path).toBe(originPath);
  expect(workspace.selectedPath).toBe(originPath);

  finishPreview();
  (await outboundButton("取消")).click();
  await vi.waitFor(() => expect(outboundDialog()).toBeNull());
  targetTab.click();
  await vi.waitFor(() => expect(session.path).toBe(targetPath));
  expect(workspace.selectedPath).toBe(targetPath);
});

it("shows the exact outbound file before opening and restores the source on cancel", async () => {
  editor.href = outboundHref;
  const point = editor.captureNavigationPosition();
  clickLink();

  const cancel = await outboundButton("取消");
  expect(outboundDialog()?.textContent).toContain(outboundPath);
  expect(document.activeElement).toBe(cancel);
  expect(prepareOutbound).toHaveBeenCalledExactlyOnceWith({
    workspaceId: input.workspaceId,
    expectedWorkspaceRoot: root,
    sourcePath: originPath,
    href: outboundHref,
  });
  cancel.click();
  await vi.waitFor(() => expect(outboundDialog()).toBeNull());

  expect(session.path).toBe(originPath);
  expect(session.navigationHistory.back).toHaveLength(0);
  expect(editor.restoreNavigationPosition).toHaveBeenCalledWith(point);
  expect(confirmOutbound).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
});

it("does not open a missing or changed outbound target or create a note for it", async () => {
  editor.href = outboundHref;
  prepareOutbound.mockRejectedValueOnce({ code: "NOTE_NOT_FOUND", message: "找不到链接的笔记" });
  clickLink();
  await vi.waitFor(() => expect(toast.items.at(-1)?.message).toContain("找不到链接的笔记"));
  expect(outboundDialog()).toBeNull();
  expect(prepare).not.toHaveBeenCalled();

  confirmOutbound.mockResolvedValueOnce({
    kind: "workspace",
    workspaceId: otherWorkspace.id,
    workspaceRoot: otherWorkspace.root,
    relativePath: originPath,
    fragment: "",
  });
  clickLink();
  (await outboundButton("打开链接")).click();
  await vi.waitFor(() =>
    expect(outboundDialog()?.querySelector('[role="alert"]')?.textContent).toContain(
      "链接目标已变化",
    ),
  );
  expect(session.path).toBe(originPath);
  expect(workspace.currentWorkspaceId).toBe(input.workspaceId);
  expect(create).not.toHaveBeenCalled();
  const request = confirmOutbound.mock.calls[0]![0] as { originPoint: string };
  expect(session.peekReadingPoint(request.originPoint)).toBeUndefined();
});

it("keeps the workspace origin token for reciprocal Back after an external open", async () => {
  editor.href = outboundHref;
  const point = editor.captureNavigationPosition();
  const match = {
    workspaceId: input.workspaceId,
    workspaceRoot: root,
    path: originPath,
    position: point as unknown as NoteNavigationLocation["position"],
  };
  session.navigationHistory = { back: [], forward: [match] };
  clickLink();
  (await outboundButton("打开链接")).click();
  await vi.waitFor(() => expect(outboundDialog()).toBeNull());

  const request = confirmOutbound.mock.calls[0]![0] as { originPoint: string };
  expect(request).toMatchObject({ token: "native-preview" });
  expect(session.peekReadingPoint(request.originPoint)).toMatchObject(match);
  expect(session.navigationHistory.forward).toEqual([]);
  expect(session.path).toBe(originPath);
});

it("records a literal leave-and-reenter path as local history after confirmation", async () => {
  editor.href = "../../Links/资料/新笔记.markdown#后续";
  prepareOutbound.mockResolvedValue({
    token: "native-preview",
    path: `${root}/${targetPath}`,
    workspaceName: "Links",
  });
  confirmOutbound.mockResolvedValue({
    kind: "workspace",
    workspaceId: input.workspaceId,
    workspaceRoot: root,
    relativePath: targetPath,
    fragment: "后续",
  });

  clickLink();
  (await outboundButton("打开链接")).click();

  await vi.waitFor(() => expect(editor.jumpToAnchor).toHaveBeenCalledWith("后续"));
  expect(session.navigationHistory.back.at(-1)).toMatchObject({ path: originPath });
  expect(workspace.currentWorkspaceId).toBe(input.workspaceId);
  expect(vi.mocked(invoke).mock.calls.some(([command]) => command === "workspace_switch")).toBe(
    false,
  );
});

it("links to a sibling workspace, traverses both ways, and retains the earlier local history", async () => {
  editor.href = outboundHref;
  prepareOutbound.mockResolvedValue({
    token: "native-preview",
    path: outboundPath,
    workspaceName: "Sibling",
  });
  confirmOutbound.mockResolvedValue({
    kind: "workspace",
    workspaceId: otherWorkspace.id,
    workspaceRoot: otherWorkspace.root,
    relativePath: originPath,
    fragment: "",
  });
  resolveFile.mockImplementation(async (args) => ({
    kind: "workspace",
    relativePath: originPath,
    workspaceId:
      (args as { path: string }).path === outboundPath ? otherWorkspace.id : input.workspaceId,
  }));
  const saved = editor.captureNavigationPosition();
  const earlier: NoteNavigationLocation = {
    workspaceId: input.workspaceId,
    workspaceRoot: root,
    path: targetPath,
    position: saved as unknown as NoteNavigationLocation["position"],
  };
  session.navigationHistory = recordNoteNavigation(session.navigationHistory, earlier);
  clickLink();
  (await outboundButton("打开链接")).click();

  await vi.waitFor(() => expect(editor.jumpToAnchor).toHaveBeenCalledWith(""));
  expect(workspace.currentWorkspaceId).toBe(otherWorkspace.id);
  expect(session.navigationHistory.back.at(-1)).toMatchObject({
    kind: "workspace",
    workspaceId: otherWorkspace.id,
    location: { workspaceId: input.workspaceId, path: originPath },
  });

  document.querySelector<HTMLButtonElement>('[aria-label="返回阅读位置"]')!.click();
  await vi.waitFor(() =>
    expect(session.navigationHistory.forward.at(-1)).toMatchObject({
      kind: "workspace",
      workspaceId: input.workspaceId,
    }),
  );
  expect(workspace.currentWorkspaceId).toBe(input.workspaceId);
  expect(editor.restoreNavigationPosition).toHaveBeenCalledWith(saved);
  expect(session.navigationHistory.back).toEqual([earlier]);

  document.querySelector<HTMLButtonElement>('[aria-label="前往阅读位置"]')!.click();
  await vi.waitFor(() =>
    expect(session.navigationHistory.back.at(-1)).toMatchObject({
      kind: "workspace",
      workspaceId: otherWorkspace.id,
    }),
  );
  expect(workspace.currentWorkspaceId).toBe(otherWorkspace.id);
  expect(session.navigationHistory.forward).toEqual([]);
  expect(session.path).toBe(originPath);

  expect(await workspace.switchWorkspace(input.workspaceId)).toBe(true);
  await nextTick();
  expect(session.navigationHistory).toEqual({ back: [], forward: [] });
});

afterEach(() => {
  app?.unmount();
  session.reset();
  document.body.replaceChildren();
});

it("offers the exact path, then cancels without creating or navigating", async () => {
  clickLink();
  const cancel = await button("取消");
  expect(dialog()?.textContent).toContain(targetPath);
  expect(prepare).toHaveBeenCalledWith({ input });
  expect(create).not.toHaveBeenCalled();
  cancel.click();
  await vi.waitFor(() => expect(dialog()).toBeNull());
  expect(session.path).toBe(originPath);
  expect(session.navigationHistory.back).toHaveLength(0);
  expect(editor.restoreNavigationPosition).toHaveBeenCalled();
});

it("creates only the confirmed preview and opens the new note with reading history", async () => {
  clickLink();
  (await button("创建并打开")).click();
  await vi.waitFor(() => expect(workspace.selectedPath).toBe(targetPath));
  expect(create).toHaveBeenCalledOnce();
  expect(create).toHaveBeenCalledWith({ input, preview });
  expect(session.path).toBe(targetPath);
  expect(session.navigationHistory.back.at(-1)).toMatchObject({ path: originPath });
  expect(editor.jumpToAnchor).not.toHaveBeenCalled();
});

it("keeps the source and dialog open when the candidate appeared after preview", async () => {
  create.mockRejectedValue({ code: "NOTE_ALREADY_EXISTS", message: "目标已存在，请重新打开链接" });
  clickLink();
  (await button("创建并打开")).click();
  await vi.waitFor(() => expect(dialog()?.querySelector('[role="alert"]')).not.toBeNull());
  expect(dialog()?.textContent).toContain("目标已存在");
  expect(session.path).toBe(originPath);
  expect(session.navigationHistory.back).toHaveLength(0);
});

it("drops a delayed preview after the origin or workspace changes", async () => {
  let finish!: (value: typeof preview) => void;
  prepare.mockReturnValue(new Promise<typeof preview>((resolve) => (finish = resolve)));
  clickLink();
  await vi.waitFor(() => expect(prepare).toHaveBeenCalledOnce());
  workspace.status = { configured: true, id: "another", root: "D:/Synthetic/Other", exists: true };
  finish(preview);
  await nextTick();
  expect(dialog()).toBeNull();
  expect(create).not.toHaveBeenCalled();
});

it("does not open a confirmed file in a newly selected workspace after a delayed reply", async () => {
  let finish!: (value: ReturnType<typeof note>) => void;
  create.mockReturnValue(new Promise<ReturnType<typeof note>>((resolve) => (finish = resolve)));
  clickLink();
  (await button("创建并打开")).click();
  await vi.waitFor(() => expect(create).toHaveBeenCalledOnce());
  workspace.status = { configured: true, id: "another", root: "D:/Synthetic/Other", exists: true };
  await vi.waitFor(() => expect(dialog()).toBeNull());
  finish(note(targetPath));
  await nextTick();
  expect(invoke).not.toHaveBeenCalledWith(
    "note_read",
    expect.objectContaining({
      relativePath: targetPath,
    }),
  );
  expect(session.navigationHistory.back).toHaveLength(0);
});

it("releases the provisional editing lock before placing the destination viewport", async () => {
  resolveFile.mockResolvedValue({
    kind: "workspace",
    workspaceId: input.workspaceId,
    relativePath: targetPath,
  });
  let atJump: string | null | undefined;
  editor.jumpToAnchor.mockImplementationOnce(() => {
    atJump = document.querySelector(".follow-test-link")?.getAttribute("data-readonly");
    return true;
  });
  clickLink();
  await vi.waitFor(() => expect(atJump).toBe("false"));
  expect(workspace.selectedPath).toBe(targetPath);
});

it("opens an existing link and passes its fragment without entering creation", async () => {
  resolveFile.mockResolvedValue({
    kind: "workspace",
    workspaceId: input.workspaceId,
    relativePath: targetPath,
  });
  editor.linkOrigin = { tableCell: { sourceOffset: 15 } };
  clickLink();
  await vi.waitFor(() => expect(editor.jumpToAnchor).toHaveBeenCalledWith("后续"));
  expect(prepare).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
  expect(editor.captureNavigationPosition).not.toHaveBeenCalled();
  expect(session.navigationHistory.back.at(-1)).toMatchObject({ position: editor.linkOrigin });
  expect(workspace.selectedPath).toBe(targetPath);
});

it("pairs a missing-heading link with workspace Back and the reciprocal external Forward", async () => {
  const origin = { id: "external-id", point: "external-position" };
  const openFiles = useOpenFilesStore();
  const position = editor.captureNavigationPosition();
  const path = `${root}/${originPath}`;
  resolveFile.mockResolvedValue({
    kind: "workspace",
    workspaceId: input.workspaceId,
    relativePath: originPath,
    absolutePath: path,
  });
  editor.jumpToAnchor.mockReturnValueOnce(false);
  takeNoteLinks.mockResolvedValueOnce([
    { kind: "link", path, workspaceId: input.workspaceId, fragment: "missing", origin },
  ]);

  await openFiles.drain();
  expect(editor.jumpToAnchor).toHaveBeenCalledWith("missing");
  expect(session.navigationHistory.back.at(-1)).toMatchObject({ kind: "external", target: origin });

  document.querySelector<HTMLButtonElement>('[aria-label="返回阅读位置"]')!.click();
  await vi.waitFor(() => expect(traverseReading).toHaveBeenCalledOnce());
  const transfer = traverseReading.mock.calls[0]![0] as { originPoint: string };
  expect(transfer).toMatchObject({
    id: null,
    target: { kind: "external", ...origin },
    direction: "back",
  });
  await vi.waitFor(() => expect(session.navigationHistory.back).toHaveLength(0));
  expect(session.peekReadingPoint(transfer.originPoint)).toMatchObject({
    path: originPath,
    position,
  });

  const reciprocal = { id: origin.id, point: "later-position" };
  takeNoteLinks.mockResolvedValueOnce([
    { kind: "restore", point: transfer.originPoint, direction: "forward", origin: reciprocal },
  ]);
  await openFiles.drain();
  expect(editor.restoreNavigationPosition).toHaveBeenCalledWith(position);
  expect(session.peekReadingPoint(transfer.originPoint)).toBeUndefined();
  expect(session.navigationHistory.back.at(-1)).toMatchObject({
    kind: "external",
    target: reciprocal,
  });
});

it("waits for IME input and rechecks the native table dialog after resolving a handoff", async () => {
  const origin = { id: "external-id", point: "external-position" };
  const openFiles = useOpenFilesStore();
  const path = `${root}/${originPath}`;
  const route = {
    kind: "workspace",
    workspaceId: input.workspaceId,
    relativePath: originPath,
    absolutePath: path,
  };
  const host = document.querySelector(".follow-test-link")!;
  const nativeDialog = document.createElement("dialog");
  nativeDialog.className = "qn-table-insert";
  let resolveOpening!: (value: typeof route) => void;
  resolveFile
    .mockReturnValueOnce(new Promise<typeof route>((resolve) => (resolveOpening = resolve)))
    .mockResolvedValue(route);
  takeNoteLinks.mockResolvedValueOnce([
    { kind: "link", path, workspaceId: input.workspaceId, fragment: "", origin },
  ]);

  host.dispatchEvent(new Event("compositionstart", { bubbles: true }));
  await openFiles.drain();
  expect(resolveFile).not.toHaveBeenCalled();

  host.dispatchEvent(new Event("compositionend", { bubbles: true }));
  await vi.waitFor(() => expect(resolveFile).toHaveBeenCalledOnce());
  nativeDialog.setAttribute("open", "");
  document.body.appendChild(nativeDialog);
  resolveOpening(route);
  await vi.waitFor(() => expect(openFiles.draining).toBe(false));
  expect(editor.jumpToAnchor).not.toHaveBeenCalled();
  expect(session.navigationHistory.back).toHaveLength(0);

  nativeDialog.removeAttribute("open");
  nativeDialog.dispatchEvent(new Event("close"));
  await vi.waitFor(() => expect(editor.jumpToAnchor).toHaveBeenCalledExactlyOnceWith(""));
  expect(resolveFile).toHaveBeenCalledTimes(2);
  expect(session.navigationHistory.back.at(-1)).toMatchObject({ kind: "external", target: origin });
});

it("opens a decoded attachment in the bound workspace without navigating to a note", async () => {
  editor.href = "../资料/参考%20%231.PDF";
  clickLink();
  await vi.waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("system_open_workspace_attachment", {
      input: {
        workspaceId: input.workspaceId,
        expectedWorkspaceRoot: root,
        sourceRelativePath: originPath,
        relativePath: "资料/参考 #1.PDF",
      },
    }),
  );
  expect(resolveFile).not.toHaveBeenCalled();
  expect(prepare).not.toHaveBeenCalled();
  expect(session.path).toBe(originPath);
  expect(session.navigationHistory.back).toHaveLength(0);
});

it.each(["../../库外.pdf", "../资料/快捷方式.lnk", "file:///D:/Synthetic/报告.pdf"])(
  "keeps unsupported attachment link %s from the system opener",
  async (href) => {
    editor.href = href;
    clickLink();
    await vi.waitFor(() => expect(toast.items.some(({ kind }) => kind === "error")).toBe(true));
    expect(invoke).not.toHaveBeenCalledWith("system_open_workspace_attachment", expect.anything());
    expect(invoke).not.toHaveBeenCalledWith("system_open_url", expect.anything());
    expect(prepare).not.toHaveBeenCalled();
  },
);

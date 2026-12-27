import { createPinia } from "pinia";
import { createApp, h, nextTick, type App, type VNode } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";
import FolderTreeItem from "@/features/notes/FolderTreeItem.vue";
import NoteTreeItem from "@/features/notes/NoteTreeItem.vue";
import { useWorkspaceStore, type FolderNode } from "@/stores/workspace";
import type { NoteSummary } from "@/types/api";

let app: App | undefined;
let workspace: ReturnType<typeof useWorkspaceStore>;

afterEach(() => {
  app?.unmount();
  document.body.replaceChildren();
});

function note(relativePath: string): NoteSummary {
  return {
    relativePath,
    title: "正文标题与实际文件名不同",
    modifiedAt: null,
    size: 12,
    pinned: false,
    lastOpenedAt: null,
  };
}

function folder(path: string, children: FolderNode[] = []): FolderNode {
  return { path, name: path.split("/").at(-1)!, children };
}

async function mount(render: () => VNode) {
  const pinia = createPinia();
  workspace = useWorkspaceStore(pinia);
  app = createApp({ render }).use(pinia);
  app.mount(document.body.appendChild(document.createElement("div")));
  await nextTick();
}

async function mountTree(
  node: FolderNode,
  notesByFolder?: ReadonlyMap<string, readonly NoteSummary[]>,
) {
  const open = vi.fn();
  const createChild = vi.fn();
  const selectFolder = vi.fn();
  await mount(() =>
    h(FolderTreeItem, {
      node,
      notesByFolder,
      revealRequest: 0,
      onOpenNote: open,
      onCreateChild: createChild,
      onSelectFolder: selectFolder,
    }),
  );
  return { open, createChild, selectFolder };
}

function fileButton(path: string): HTMLButtonElement | undefined {
  return [...document.querySelectorAll<HTMLButtonElement>("button.tree-note")].find(
    (button) => button.title === path,
  );
}

function folderButton(path: string): HTMLButtonElement {
  return [...document.querySelectorAll<HTMLButtonElement>("button.folder-select")].find(
    (button) => button.title === path,
  )!;
}

describe("folder tree notes", () => {
  it("expands and collapses a directory containing files but no subdirectories", async () => {
    await mountTree(folder("Inbox"), new Map([["Inbox", [note("Inbox/实际文件.markdown")]]]));
    const toggle = document.querySelector<HTMLButtonElement>("button.chevron")!;
    const icon = () => folderButton("Inbox").querySelector("svg")!.innerHTML;
    const opened = icon();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(fileButton("Inbox/实际文件.markdown")?.textContent?.trim()).toBe("实际文件.markdown");
    toggle.click();
    await nextTick();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(icon()).not.toBe(opened);
    expect(fileButton("Inbox/实际文件.markdown")).toBeUndefined();
    folderButton("Inbox").click();
    await nextTick();
    expect(icon()).toBe(opened);
    expect(fileButton("Inbox/实际文件.markdown")).toBeDefined();
    expect(workspace.selectedFolder).toBe("Inbox");
  });

  it("distinguishes the current file from the selected folder and keeps full paths", async () => {
    const path = "客户/交付材料/验收记录/项目长期跟进";
    const first = path + "/五月会议纪要.md";
    const second = path + "/六月会议纪要.md";
    const events = await mountTree(folder(path), new Map([[path, [note(first), note(second)]]]));
    const directory = folderButton(path);
    directory.click();
    workspace.selectedPath = first;
    await nextTick();
    expect(directory.getAttribute("aria-pressed")).toBe("true");
    expect(directory.hasAttribute("aria-current")).toBe(false);
    expect(fileButton(first)?.getAttribute("aria-current")).toBe("true");
    expect(fileButton(second)?.hasAttribute("aria-current")).toBe(false);
    fileButton(second)!.click();
    expect(events.open).toHaveBeenCalledExactlyOnceWith(second);
    workspace.selectedPath = second;
    await nextTick();
    expect(fileButton(first)?.hasAttribute("aria-current")).toBe(false);
    expect(fileButton(second)?.getAttribute("aria-current")).toBe("true");
    expect(directory.title).toBe(path);
    expect(directory.getAttribute("aria-pressed")).toBe("true");
  });

  it("keeps existing folder selection and child creation when no notes map is supplied", async () => {
    const events = await mountTree(folder("项目"));
    expect(document.querySelector("button.chevron")).toBeNull();
    folderButton("项目").click();
    document.querySelector<HTMLButtonElement>('[aria-label="在 项目 下新建子文件夹"]')!.click();
    expect(events.selectFolder).toHaveBeenCalledOnce();
    expect(events.createChild).toHaveBeenCalledWith("项目");
    expect(workspace.selectedFolder).toBe("项目");
    expect(document.querySelector('[aria-label="重命名文件夹 项目"]')).not.toBeNull();
  });

  it("bubbles the full path for identically named notes in nested folders", async () => {
    const events = await mountTree(
      folder("项目", [folder("项目/子目录")]),
      new Map([
        ["项目", [note("项目/说明.md")]],
        ["项目/子目录", [note("项目/子目录/说明.md")]],
      ]),
    );
    expect(fileButton("项目/子目录/说明.md")).toBeUndefined();
    folderButton("项目/子目录").click();
    await nextTick();
    fileButton("项目/说明.md")!.click();
    fileButton("项目/子目录/说明.md")!.click();
    expect(events.open.mock.calls).toEqual([["项目/说明.md"], ["项目/子目录/说明.md"]]);
    expect(workspace.selectedPath).toBeNull();
  });

  it.each(["note", "folder"] as const)(
    "automatically reveals all ancestors when the selected %s changes",
    async (selection) => {
      await mountTree(
        folder("项目", [folder("项目/子目录", [folder("项目/子目录/资料")])]),
        new Map([["项目/子目录/资料", [note("项目/子目录/资料/说明.md")]]]),
      );
      document.querySelector<HTMLButtonElement>("button.chevron")!.click();
      await nextTick();
      if (selection === "note") workspace.selectedPath = "项目/子目录/资料/说明.md";
      else workspace.selectedFolder = "项目/子目录/资料";
      await nextTick();
      expect(folderButton("项目/子目录/资料")).toBeDefined();
      if (selection === "note") {
        expect(fileButton("项目/子目录/资料/说明.md")?.getAttribute("aria-pressed")).toBe("true");
      }
      expect(
        folderButton("项目")
          .parentElement?.querySelector(".chevron")
          ?.getAttribute("aria-expanded"),
      ).toBe("true");
      expect(
        folderButton("项目/子目录")
          .parentElement?.querySelector(".chevron")
          ?.getAttribute("aria-expanded"),
      ).toBe("true");
    },
  );

  it("does not treat a similarly prefixed directory as an ancestor", async () => {
    await mountTree(folder("项目"), new Map([["项目", [note("项目/说明.md")]]]));
    const toggle = document.querySelector<HTMLButtonElement>("button.chevron")!;
    toggle.click();
    await nextTick();
    workspace.selectedPath = "项目备份/说明.md";
    await nextTick();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  });

  it("renders root notes as focusable native buttons with complete filenames and selected state", async () => {
    const path = `${"很长的中文文件名".repeat(12)}.md`;
    const open = vi.fn();
    await mount(() => h(NoteTreeItem, { note: note(path), onOpenNote: open }));
    const button = fileButton(path)!;
    expect(button.type).toBe("button");
    expect(button.tabIndex).toBe(0);
    expect(button.title).toBe(path);
    expect(button.querySelector(".tree-note-name")?.textContent).toBe(path);
    button.focus();
    expect(document.activeElement).toBe(button);
    // Keep native Enter activation available; no custom handler cancels its default action.
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    button.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(false);
    button.click();
    expect(open).toHaveBeenCalledExactlyOnceWith(path);
    workspace.selectedPath = path;
    await nextTick();
    expect(button.getAttribute("aria-pressed")).toBe("true");
    workspace.selectedPath = "其他.md";
    await nextTick();
    expect(button.getAttribute("aria-pressed")).toBe("false");
  });
});

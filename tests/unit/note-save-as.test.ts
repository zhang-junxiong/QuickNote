import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rebaseMovedNoteLinks, rebaseNoteLinks } from "@/features/editor/markdown/rebase-note-links";
import { useNoteSessionStore } from "@/stores/note-session";
import { useWorkspaceStore } from "@/stores/workspace";
import type { NoteDocument } from "@/types/api";

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  duplicate: vi.fn(),
  write: vi.fn(),
}));

vi.mock("@/services/note.service", () => ({
  noteService: {
    ...mocks,
    markOpened: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock("@/services/recovery.service", () => ({
  recoveryService: {
    get: vi.fn().mockResolvedValue(null),
    put: vi.fn().mockResolvedValue(undefined),
  },
}));

const origin = "Inbox/原稿.markdown";
const workspaceId = "test-workspace-a";
const root = "D:\\QuickNote-SaveAs-Synthetic";

function note(relativePath: string, content: string): NoteDocument {
  return { relativePath, content, revision: `revision:${content}`, modifiedAt: null };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  setActivePinia(createPinia());
  useWorkspaceStore().status = { configured: true, exists: true, id: workspaceId, root };
});

afterEach(() => {
  useNoteSessionStore().reset();
  vi.useRealTimers();
});

async function openOrigin() {
  mocks.read.mockResolvedValueOnce(note(origin, "磁盘原文\n"));
  const session = useNoteSessionStore();
  expect(await session.open(origin)).toBe(true);
  const draft = "本地编辑\n\n";
  session.updateContent(draft);
  const source = session.duplicateSource();
  if (!source) throw new Error("无法取得原笔记会话");
  return { session, source, draft };
}

describe("工作区笔记另存", () => {
  it("复制编辑器缓冲并打开新标签，保留原脏标签与磁盘基准", async () => {
    const { session, source, draft } = await openOrigin();
    const destination = "Inbox/副本.md";
    mocks.duplicate.mockResolvedValueOnce(note(destination, draft));

    await expect(session.duplicateNote(source, "Inbox", "副本", draft)).resolves.toEqual({
      relativePath: destination,
      opened: true,
    });
    expect(mocks.duplicate).toHaveBeenCalledWith({
      workspaceId,
      expectedWorkspaceRoot: root,
      sourceRelativePath: origin,
      targetParent: "Inbox",
      title: "副本",
      content: draft,
    });
    expect(mocks.write).not.toHaveBeenCalled();
    expect(session.path).toBe(destination);
    expect(session.openSessions).toEqual([
      expect.objectContaining({ path: origin, dirty: true, active: false }),
      expect.objectContaining({ path: destination, dirty: false, active: true }),
    ]);
    await expect(session.open(origin)).resolves.toBe(true);
    expect(session.content).toBe(draft);
    expect(session.persistedContent).toBe("磁盘原文\n");
    expect(mocks.read).toHaveBeenCalledTimes(1);
  });

  it("碰撞或快照过期时保留原标签和编辑内容", async () => {
    const { session, source, draft } = await openOrigin();
    mocks.duplicate.mockRejectedValueOnce(new Error("同名文件已存在"));
    await expect(session.duplicateNote(source, "Inbox", "已有", draft)).rejects.toThrow("同名文件");
    expect(session.path).toBe(origin);
    expect(session.content).toBe(draft);
    session.updateContent("编辑又变化");
    await expect(session.duplicateNote(source, "Inbox", "新名", draft)).rejects.toMatchObject({
      code: "UNSAVED_CHANGES",
    });
    const workspace = useWorkspaceStore();
    workspace.status = { ...workspace.status!, root: `${root}-moved` };
    await expect(
      session.duplicateNote(source, "Inbox", "新名", "编辑又变化"),
    ).rejects.toMatchObject({
      code: "WORKSPACE_INVALID",
    });
    expect(mocks.duplicate).toHaveBeenCalledTimes(1);
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it("未编辑的 CRLF 原稿可通过编辑器的 LF 快照另存并保留原始字节", async () => {
    const session = useNoteSessionStore();
    const original = "第一行\r\n第二行\r\n";
    mocks.read.mockResolvedValueOnce(note(origin, original));
    expect(await session.open(origin)).toBe(true);
    const source = session.duplicateSource()!;
    mocks.duplicate.mockResolvedValueOnce(note("Inbox/副本.md", original));
    await session.duplicateNote(source, "Inbox", "副本", "第一行\n第二行\n");
    expect(mocks.duplicate).toHaveBeenCalledWith(expect.objectContaining({ content: original }));
  });

  it("迟到的成功复制不抢占另一个工作区或标签", async () => {
    const { session, source, draft } = await openOrigin();
    let resolve!: (document: NoteDocument) => void;
    mocks.duplicate.mockReturnValueOnce(new Promise<NoteDocument>((done) => (resolve = done)));
    const pending = session.duplicateNote(source, "Inbox", "副本", draft);
    useWorkspaceStore().status = {
      configured: true,
      exists: true,
      id: "test-b",
      root: `${root}-b`,
    };
    mocks.read.mockResolvedValueOnce(note("Inbox/其他.md", "B"));
    expect(await session.open("Inbox/其他.md")).toBe(true);
    resolve(note("Inbox/副本.md", draft));
    await expect(pending).resolves.toEqual({ relativePath: "Inbox/副本.md", opened: false });
    expect(session.path).toBe("Inbox/其他.md");
    expect(session.workspaceId).toBe("test-b");
  });
});

describe("跨目录移动的相对引用", () => {
  it("显式自链接跟随笔记，其他链接和附件仍指向原位置", () => {
    const original = "Inbox/排查 #1.markdown";
    const markdown = [
      "[本篇](./排查%20%231.markdown#验证) [锚点](#验证)",
      "[完全路径][current] [手册](../资料/手册.md#章节)",
      "",
      '[current]: <../inbox/排查 %231.markdown#验证> "自链接"',
      "",
      "![图][image]",
      "",
      '[image]: <./截图 %231.png> "图片"',
      "",
      '<img src="../图片/图%231.png" width="200">',
      "",
      "`[代码](./排查%20%231.markdown)`",
      "",
    ].join("\r\n");

    const moved = rebaseMovedNoteLinks(markdown, original, "项目/子目录");
    expect(moved.rewriteExtensionlessSelfLinks).toBe(false);
    expect(moved.content.split("\r\n")).toEqual([
      "[本篇](%E6%8E%92%E6%9F%A5%20%231.markdown#验证) [锚点](#验证)",
      "[完全路径][current] [手册](../../%E8%B5%84%E6%96%99/%E6%89%8B%E5%86%8C.md#章节)",
      "",
      '[current]: <%E6%8E%92%E6%9F%A5%20%231.markdown#验证> "自链接"',
      "",
      "![图][image]",
      "",
      '[image]: <../../Inbox/%E6%88%AA%E5%9B%BE%20%231.png> "图片"',
      "",
      '<img src="../../%E5%9B%BE%E7%89%87/%E5%9B%BE%231.png" width="200">',
      "",
      "`[代码](./排查%20%231.markdown)`",
      "",
    ]);
    expect(rebaseMovedNoteLinks(markdown, original, "inbox").content).toBe(markdown);
    expect(rebaseNoteLinks(markdown, original, "项目/子目录")).toContain(
      "[本篇](../../Inbox/%E6%8E%92%E6%9F%A5%20%231.markdown#验证)",
    );
  });

  it("给无扩展名的自链接和文字引用补上扩展名，保留锚点及图片原位置", () => {
    const original = "Inbox/说明 #1.markdown";
    const stem = "%E8%AF%B4%E6%98%8E%20%231";
    const markdown = [
      `[回本篇](./${stem}#章节%20二) [回本篇][self]`,
      `![图](./${stem}) ![引用图][image] [其他笔记](另一篇#标题)`,
      "",
      `[self]: <../Inbox/${stem}#章节> "回本篇"`,
      `[image]: ./${stem}`,
      "",
    ].join("\r\n");

    expect(rebaseMovedNoteLinks(markdown, original, "项目")).toEqual({
      content: [
        `[回本篇](${stem}.markdown#章节%20二) [回本篇][self]`,
        `![图](../Inbox/${stem}) ![引用图][image] [其他笔记](../Inbox/%E5%8F%A6%E4%B8%80%E7%AF%87#标题)`,
        "",
        `[self]: <${stem}.markdown#章节> "回本篇"`,
        `[image]: ../Inbox/${stem}`,
        "",
      ].join("\r\n"),
      rewriteExtensionlessSelfLinks: true,
    });
    expect(rebaseNoteLinks(markdown, original, "项目")).toContain(
      `[回本篇](../Inbox/${stem}#章节%20二)`,
    );
  });

  it("无扩展名图片和编辑器不支持的查询链接不会触发自链接改写", () => {
    const markdown = "![说明][] [查询](说明?x#标题)\n\n[说明]: 说明\n";
    expect(rebaseMovedNoteLinks(markdown, "Inbox/说明.md", "归档")).toEqual({
      content: "![说明][] [查询](../Inbox/%E8%AF%B4%E6%98%8E?x#标题)\n\n[说明]: ../Inbox/%E8%AF%B4%E6%98%8E\n",
      rewriteExtensionlessSelfLinks: false,
    });
  });
});

describe("跨目录另存的相对引用", () => {
  it("只更新真实 Markdown 目标，保留编码、段落片段、图片引用和代码", () => {
    const markdown = [
      '![图片](<封面 图.png> "标题")',
      '![编码](../assets/封面%20%231.png "标题")',
      "[同目录](指南.md#说明) [正文](#章) [网络](https://example.com/)",
      "![引用][shot]",
      "",
      "[shot]: <../assets/带 空格.png> '图名'",
      "",
      "`[代码](原文.md)`",
      "```md",
      "[围栏](原文.md)",
      "```",
    ].join("\n");
    expect(rebaseNoteLinks(markdown, origin, "项目/子目录")).toBe(
      [
        '![图片](<../../Inbox/%E5%B0%81%E9%9D%A2%20%E5%9B%BE.png> "标题")',
        '![编码](../../assets/%E5%B0%81%E9%9D%A2%20%231.png "标题")',
        "[同目录](../../Inbox/%E6%8C%87%E5%8D%97.md#说明) [正文](#章) [网络](https://example.com/)",
        "![引用][shot]",
        "",
        "[shot]: <../../assets/%E5%B8%A6%20%E7%A9%BA%E6%A0%BC.png> '图名'",
        "",
        "`[代码](原文.md)`",
        "```md",
        "[围栏](原文.md)",
        "```",
      ].join("\n"),
    );
    expect(rebaseNoteLinks(markdown, origin, "Inbox")).toBe(markdown);
  });

  it("不把原先越界的相对路径变为新目录内可访问路径", () => {
    expect(rebaseNoteLinks("![外部](../../outside.png)", origin, "a/b")).toBe(
      "![外部](../../Inbox/../../outside.png)",
    );
  });

  it("另存时只改尺寸图片的 src，保留宽度、描述、编码和惰性 HTML", () => {
    const markdown = [
      '<img width="240" src="../assets/A%23B C.png" alt="图" />',
      "后续段落 [说明](手册.md)",
      "",
      "行内 <img src='./A&amp;B.png' title='A &amp; B' width='120px'>。",
      "",
      '<img src="../../A&amp;B.png" width="50">',
      "",
      "`<img src='code.png' width='50'>`",
      "",
      '<img src="local.png" width="50" onload="evil()">',
    ].join("\n");
    expect(rebaseNoteLinks(markdown, origin, "项目/子目录")).toBe(
      [
        '<img width="240" src="../../assets/A%23B%20C.png" alt="图" />',
        "后续段落 [说明](../../Inbox/%E6%89%8B%E5%86%8C.md)",
        "",
        "行内 <img src='../../Inbox/A%26B.png' title='A &amp; B' width='120px'>。",
        "",
        '<img src="../../Inbox/../../A&amp;B.png" width="50">',
        "",
        "`<img src='code.png' width='50'>`",
        "",
        '<img src="local.png" width="50" onload="evil()">',
      ].join("\n"),
    );
  });

  it("先解码 Markdown 转义，再区分 URL 片段、文件名和协议", () => {
    const markdown = [
      "[实体片段](guide.md&#35;章节)",
      String.raw`[转义片段](guide.md\#章节)`,
      "[文件名井号](guide%23章节.md&#35;标题)",
      "[查询](guide.md&#63;x=1&amp;y=&#40;2&#41;)",
      "[防重复解码](guide.md#&amp;copy;)",
      "[实体协议](https&#58;//example.com/)",
      String.raw`[转义协议](https\://example.com/)`,
      "[实体绝对路径](&#47;absolute.md)",
      "![编码绝对路径](%2Fabsolute.png)",
    ].join("\n");
    expect(rebaseNoteLinks(markdown, origin, "项目")).toBe(
      [
        "[实体片段](../Inbox/guide.md#章节)",
        "[转义片段](../Inbox/guide.md#章节)",
        "[文件名井号](../Inbox/guide%23%E7%AB%A0%E8%8A%82.md#标题)",
        "[查询](../Inbox/guide.md?x=1&amp;y=%282%29)",
        "[防重复解码](../Inbox/guide.md#&amp;copy;)",
        "[实体协议](https&#58;//example.com/)",
        String.raw`[转义协议](https\://example.com/)`,
        "[实体绝对路径](&#47;absolute.md)",
        "![编码绝对路径](%2Fabsolute.png)",
      ].join("\n"),
    );
  });
});

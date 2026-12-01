import type { ComputedRef, Ref } from "vue";
import { onBeforeUnmount, onMounted } from "vue";
import { assetService } from "@/services/asset.service";
import { normalizeApiError } from "@/services/ipc";
import { systemService } from "@/services/system.service";
import { useToastStore } from "@/stores/toast";
import { relativeAssetFromWorkspace } from "./markdown/asset-url";
import { isSafeExternalUrl, resolveWorkspaceAttachmentLink } from "./markdown/link-utils";
import { useLocalImagePicker } from "./local-image-picker";
import type { DeferredInsertion } from "./editor-adapter";

interface InsertTarget {
  insertText(text: string): void;
  prepareInsertion?(): DeferredInsertion | null;
}

/** Capture the application shortcut before CodeMirror can interpret it as italic. */
export function handleLocalImageShortcut(event: KeyboardEvent, pick: () => void): boolean {
  if (
    event.defaultPrevented ||
    event.altKey ||
    !(event.ctrlKey || event.metaKey) ||
    !event.shiftKey ||
    event.key.toLowerCase() !== "i"
  ) {
    return false;
  }
  event.stopPropagation();
  // Leave key handling to the IME without passing the chord to italic editing.
  if (event.isComposing || event.keyCode === 229) return true;
  event.preventDefault();
  if (!event.repeat) pick();
  return true;
}

/**
 * 主窗口与快速记录窗口共用的图片粘贴/拖放与链接打开逻辑。
 * 附件仍由 M3 assetService 写入工作区 assets/images/，前端不直接操作文件系统。
 */
export function useEditorAssets(options: {
  editor: { readonly value: InsertTarget | null };
  notePath: ComputedRef<string | null> | Ref<string | null>;
  /** 附件写入的目标工作区；缺省时使用当前工作区。 */
  workspaceId?: ComputedRef<string | null> | Ref<string | null>;
  /** 会话打开时的工作区根目录，用于拒绝重定位后的迟到附件写入。 */
  workspaceRoot?: ComputedRef<string | null> | Ref<string | null>;
  canPickImages?: () => boolean;
}) {
  const toast = useToastStore();
  let unlistenDrop: (() => void) | null = null;

  function targetWorkspaceId(): string | null {
    return options.workspaceId?.value ?? null;
  }

  function targetWorkspaceRoot(): string | null {
    return options.workspaceRoot?.value ?? null;
  }

  async function pasteImageMarkdown(): Promise<string | null> {
    const notePath = options.notePath.value;
    if (!notePath) return null;
    try {
      const asset = await assetService.saveClipboardImage(
        targetWorkspaceId(),
        targetWorkspaceRoot(),
      );
      return `\n![](${relativeAssetFromWorkspace(notePath, asset.relativePath)})\n`;
    } catch (error) {
      toast.error(`粘贴图片失败：${normalizeApiError(error).message}`);
      return null;
    }
  }

  async function insertClipboardImage() {
    if (!options.notePath.value) {
      toast.info("请先打开一篇笔记");
      return;
    }
    const markdown = await pasteImageMarkdown();
    if (markdown) options.editor.value?.insertText(markdown);
  }

  const { insertLocalImages, pickingImage } = useLocalImagePicker({
    capture() {
      if (options.canPickImages?.() === false) return null;
      const editor = options.editor.value;
      const notePath = options.notePath.value;
      const workspaceId = targetWorkspaceId();
      const root = targetWorkspaceRoot();
      if (!notePath || !workspaceId || !root || !editor) return null;
      return {
        insertion: editor.prepareInsertion?.() ?? null,
        current: () =>
          options.editor.value === editor &&
          options.notePath.value === notePath &&
          targetWorkspaceId() === workspaceId &&
          targetWorkspaceRoot() === root &&
          options.canPickImages?.() !== false,
        pick: () => assetService.pickImages(workspaceId, root),
        finish: assetService.finishImagePick,
        relativePath: (path) => relativeAssetFromWorkspace(notePath, path),
      };
    },
  });

  async function importDroppedFiles(paths: string[]) {
    const notePath = options.notePath.value;
    if (!notePath || !paths.length) return;
    for (const path of paths) {
      try {
        const asset = await assetService.importFile(
          path,
          targetWorkspaceId(),
          targetWorkspaceRoot(),
        );
        const relative = relativeAssetFromWorkspace(notePath, asset.relativePath);
        options.editor.value?.insertText(`\n![](${relative})\n`);
        toast.success(`已插入图片：${asset.relativePath}`);
      } catch (error) {
        toast.error(`导入图片失败：${normalizeApiError(error).message}`);
      }
    }
  }

  async function openLink(url: string) {
    const path = options.notePath.value;
    const attachment = path ? resolveWorkspaceAttachmentLink(path, url) : null;
    try {
      if (attachment && path) {
        const workspaceId = targetWorkspaceId();
        const expectedWorkspaceRoot = targetWorkspaceRoot();
        if (!workspaceId || !expectedWorkspaceRoot) {
          toast.error("无法确认附件所属工作区");
          return;
        }
        await systemService.openWorkspaceAttachment({
          workspaceId,
          expectedWorkspaceRoot,
          sourceRelativePath: path,
          relativePath: attachment.relativePath,
        });
      } else if (isSafeExternalUrl(url)) {
        await systemService.openUrl(url);
      } else {
        toast.error("请使用安全网址或工作区内的附件相对路径");
      }
    } catch (error) {
      toast.error(`无法打开链接：${normalizeApiError(error).message}`);
    }
  }

  onMounted(async () => {
    try {
      const { listen } = await import("@tauri-apps/api/event");
      unlistenDrop = await listen<string[]>("quicknote-file-drop", (event) => {
        void importDroppedFiles(event.payload);
      });
    } catch {
      // 浏览器预览环境没有 Tauri 事件。
    }
  });

  onBeforeUnmount(() => {
    unlistenDrop?.();
    unlistenDrop = null;
  });

  return {
    pasteImageMarkdown,
    insertClipboardImage,
    insertLocalImages,
    pickingImage,
    importDroppedFiles,
    openLink,
  };
}

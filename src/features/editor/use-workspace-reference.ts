import { computed, onScopeDispose, ref, shallowRef, watch } from "vue";
import { invokeCommand, normalizeApiError } from "@/services/ipc";
import { noteService } from "@/services/note.service";
import { systemService } from "@/services/system.service";
import { workspaceService } from "@/services/workspace.service";
import { useAppStore } from "@/stores/app";
import { useNoteSessionStore } from "@/stores/note-session";
import { useToastStore } from "@/stores/toast";
import { useWorkspaceStore } from "@/stores/workspace";
import {
  isSafeExternalUrl,
  resolveWorkspaceAttachmentLink,
  resolveWorkspaceDocumentLink,
  workspaceMarkdownPath,
} from "./markdown/link-utils";
import type { ReferenceDocument } from "./reference-document";

export function useWorkspaceReference() {
  const workspace = useWorkspaceStore();
  const session = useNoteSessionStore();
  const app = useAppStore();
  const toast = useToastStore();
  const open = ref(false);
  const selectedPath = ref("");
  const fragment = ref<string | null>(null);
  const loading = ref(false);
  const error = ref("");
  const pinned = shallowRef<{ relativePath: string; content: string } | null>(null);
  let request = 0;

  const choices = computed(() => {
    const notes = workspace.notes
      .filter(({ relativePath }) => workspaceMarkdownPath(relativePath))
      .map(({ relativePath, title }) => ({ path: relativePath, title }));
    const selected = pinned.value?.relativePath;
    if (selected && !notes.some(({ path }) => path === selected)) {
      notes.push({ path: selected, title: selected.split("/").at(-1) ?? selected });
    }
    return notes;
  });

  const scope = computed(() => {
    const { root, currentWorkspaceId } = workspace;
    return workspace.configured && root && currentWorkspaceId
      ? { root, workspaceId: currentWorkspaceId }
      : null;
  });
  function draftFor(path: string, workspaceId: string, root: string) {
    const active =
      !session.loading &&
      session.workspaceId === workspaceId &&
      session.workspaceRoot === root &&
      session.path === path;
    const dirty = session.openSessions.some(
      (tab) => tab.workspaceId === workspaceId && tab.path === path && tab.dirty,
    );
    return active || dirty ? session.bufferedMarkdownFor(path, workspaceId, root) : null;
  }

  const document = computed<ReferenceDocument | null>((previous) => {
    const current = scope.value;
    if (!open.value || !current || error.value) return null;
    const { workspaceId, root } = current;
    const record = selectedPath.value === "" ? null : pinned.value;
    if (selectedPath.value && !record) return null;
    const notePath = record?.relativePath ?? session.path;
    if (!notePath) return null;
    if (
      !record &&
      (session.loading || session.workspaceId !== workspaceId || session.workspaceRoot !== root)
    )
      return null;
    const markdown = record
      ? (draftFor(notePath, workspaceId, root) ?? record.content)
      : session.content;
    const title = record
      ? (choices.value.find(({ path }) => path === notePath)?.title ?? notePath)
      : session.title;
    const key = JSON.stringify([workspaceId, root, notePath]);
    const includeHeadingNumbers = app.editorHeadingNumbering === true;
    if (
      previous?.key === key &&
      previous.markdown === markdown &&
      previous.title === title &&
      previous.includeHeadingNumbers === includeHeadingNumbers
    )
      return previous;
    return {
      key,
      title,
      markdown,
      notePath,
      includeHeadingNumbers,
      async readImage(source) {
        if (scope.value !== current || !open.value) return null;
        return invokeCommand<string>("document_export_image", {
          workspaceId,
          expectedWorkspaceRoot: root,
          notePath,
          source,
        });
      },
    };
  });

  function close() {
    request += 1;
    open.value = false;
    selectedPath.value = "";
    fragment.value = null;
    pinned.value = null;
    loading.value = false;
    error.value = "";
  }

  async function select(relativePath: string, anchor: string | null = null, infer = false) {
    const current = scope.value;
    if (!open.value || !current) return;
    const generation = ++request;
    const isCurrent = () => generation === request && scope.value === current && open.value;
    fragment.value = anchor;
    error.value = "";
    selectedPath.value = relativePath;
    if (!relativePath || pinned.value?.relativePath !== relativePath) pinned.value = null;
    loading.value = Boolean(relativePath);
    if (!relativePath) return;
    const { workspaceId, root } = current;
    try {
      const absolute = `${root.replace(/[\\/]+$/, "")}/${relativePath}`;
      const route = await workspaceService.resolveFile(absolute, infer);
      if (!isCurrent()) return;
      if (
        route.kind !== "workspace" ||
        route.workspaceId !== workspaceId ||
        !route.relativePath ||
        !workspaceMarkdownPath(route.relativePath)
      )
        throw new Error("这篇笔记已移动或不在当前工作区");
      const path = route.relativePath;
      let content = draftFor(path, workspaceId, root);
      if (content === null) {
        const note = await noteService.read(path, workspaceId);
        if (!isCurrent()) return;
        if (note.relativePath !== path) throw new Error("读取期间笔记路径已变化");
        content = note.content;
      }
      selectedPath.value = path;
      pinned.value = { relativePath: path, content };
    } catch (failure) {
      if (isCurrent()) error.value = `无法读取对照笔记：${normalizeApiError(failure).message}`;
    } finally {
      if (isCurrent()) loading.value = false;
    }
  }

  async function openLink(href: string) {
    const source = document.value;
    const current = scope.value;
    if (!source || !current || session.exitLocked || session.moveLocked || loading.value) return;
    try {
      if (isSafeExternalUrl(href)) {
        await systemService.openUrl(href);
        return;
      }
      const attachment = resolveWorkspaceAttachmentLink(source.notePath, href);
      if (attachment) {
        await systemService.openWorkspaceAttachment({
          workspaceId: current.workspaceId,
          expectedWorkspaceRoot: current.root,
          sourceRelativePath: source.notePath,
          relativePath: attachment.relativePath,
        });
        return;
      }
      const target = resolveWorkspaceDocumentLink(source.notePath, href);
      if (target) {
        await select(target.relativePath, target.fragment, target.inferMarkdownExtension);
        return;
      }
      toast.info("请使用当前工作区内的笔记或附件链接");
    } catch (failure) {
      if (scope.value === current && open.value) {
        toast.error(`无法打开链接：${normalizeApiError(failure).message}`);
      }
    }
  }

  watch(() => [workspace.currentWorkspaceId, workspace.root, workspace.configured], close, {
    flush: "sync",
  });
  watch(
    () => session.path,
    (path, previous) => {
      if (previous && previous === selectedPath.value && path !== previous) {
        void select(previous, fragment.value);
      }
    },
  );
  onScopeDispose(close);

  return {
    open,
    document,
    choices,
    selectedPath,
    fragment,
    loading,
    error,
    close,
    select,
    refresh: () => {
      if (selectedPath.value) void select(selectedPath.value);
    },
    openLink,
  };
}

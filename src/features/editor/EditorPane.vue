<script setup lang="ts">
import BacklinksButton from "@/features/notes/BacklinksButton.vue";
import DropAttachments from "./DropAttachments.vue";
import ParagraphStyleSelect from "./ParagraphStyleSelect.vue";
import DocumentTabs from "./DocumentTabs.vue";
import { useEditorDocumentTabs, type EditorTab, type TabAction } from "./use-editor-document-tabs";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import AppIcon from "@/components/ui/AppIcon.vue";
import { markdownLink } from "@/features/notes/file-actions";
import type { TreeDrop } from "@/features/notes/tree-drag";
import ActionMenu from "@/components/ui/ActionMenu.vue";
import DocumentExportDialog from "@/features/export/LazyDocumentExportDialog.vue";
import type { ExportNoteSnapshot } from "@/features/export/export-note";
import {
  documentPrintShortcut,
  isDocumentPrintShortcut,
  type DocumentOutputAction,
} from "@/features/export/print-shortcut";
import type { OutlineSectionMove } from "@/features/notes/outline-section-move";
import { ApiError, invokeCommand, normalizeApiError } from "@/services/ipc";
import {
  noteService,
  type LinkTargetPreview,
  type LinkTargetRequest,
} from "@/services/note.service";
import { externalService } from "@/services/open-files.service";
import { workspaceService } from "@/services/workspace.service";
import { systemService } from "@/services/system.service";
import { useNoteSessionStore, type DuplicateNoteSource } from "@/stores/note-session";
import { useOpenFilesStore } from "@/stores/open-files";
import { useAppStore } from "@/stores/app";
import { useToastStore } from "@/stores/toast";
import { useWorkspaceStore } from "@/stores/workspace";
import type { SearchContentMatch } from "@/types/api";
import type {
  EditorNavigationPosition,
  EditorOutlineMoveResult,
  EditorPositionSnapshot,
  EditorRenderMode,
} from "./editor-adapter";
import { formatLinkPickerAttachment, type LinkPickerCatalog } from "./link-picker-target";
import { getEditorFormatShortcut } from "./format-shortcuts";
import CreateLinkedNoteDialog from "./CreateLinkedNoteDialog.vue";
import MarkdownEditor from "./MarkdownEditor.vue";
import WritingLayoutControls from "./WritingLayoutControls.vue";
import { useWritingLayout } from "./writing-layout";
import RecoveryReview from "@/features/notes/RecoveryReview.vue";
import NoteSaveAsDialog from "./NoteSaveAsDialog.vue";
import NoteHistory from "./NoteHistory.vue";
import ReferenceSplit from "./ReferenceSplit.vue";
import { isReferenceSplitShortcut, referenceSplitShortcut } from "./reference-split-shortcut";
import { useWorkspaceReference } from "./use-workspace-reference";
import {
  appendReadingEntry,
  completeNoteNavigation,
  createNoteNavigationHistory,
  discardNoteNavigation,
  peekNoteNavigation,
  recordNoteNavigation,
  recordReadingOrigin,
  sameReadingWorkspace,
  workspaceNavigationEntry,
  type NoteNavigationDirection,
  type NoteNavigationLocation,
} from "./note-navigation";
import {
  isOutboundWorkspaceMarkdownLink,
  isSafeExternalUrl,
  resolveWorkspaceAttachmentLink,
  resolveWorkspaceDocumentLink,
  workspaceMarkdownPath,
} from "./markdown/link-utils";
import { flushActiveTableEdit } from "./markdown/table-widget";
import { handleLocalImageShortcut, useEditorAssets } from "./use-editor-assets";
import type { EditorWritingView } from "./writing-view";
import type { WritingStatisticsSnapshot } from "./writing-statistics";

import type { WindowCommand } from "./command-history";
const props = defineProps<{
  trackOutline?: boolean;
  outlineOpen?: boolean;
  commands?: readonly WindowCommand[];
}>();
const emit = defineEmits<{
  "toggle-outline": [];
  "first-note": [];
  "tab-action": [path: string, id: string, action: "locate" | "reveal" | "reader"];
  "reading-change": [reading: boolean];
  "immersion-change": [immersive: boolean];
  locate: [path: string];
  statistics: [snapshot: WritingStatisticsSnapshot, documentKey: string];
  outlinePosition: [
    reading: {
      position: number;
      path: string;
      workspaceId: string | null;
      workspaceRoot: string | null;
    },
  ];
}>();

const workspace = useWorkspaceStore();
const app = useAppStore();
const session = useNoteSessionStore();
const editorDocumentKey = computed(() => session.editorDocumentKey);
const openFiles = useOpenFilesStore();
const toast = useToastStore();

const mode = ref<EditorRenderMode>("inline");
const reading = ref(false);
const { width, immersive, choosingWidth, pageStyle, saveWidth, toggleImmersive } = useWritingLayout(
  () => !!session.path && !session.exitLocked && !session.moveLocked,
  finishTabInput,
);
watch(immersive, (value) => emit("immersion-change", value));
watch(reading, (value) => emit("reading-change", value));
const writingView = ref<EditorWritingView>({ focus: false, typewriter: false });
const initialPosition = shallowRef<EditorPositionSnapshot | null>(null);
watch(
  () =>
    workspace.configured && workspace.selectedPath && session.path && !session.loading
      ? editorDocumentKey.value
      : null,
  (key) => {
    if (key === null) {
      reading.value = false;
      return;
    }
    const saved = session.readTabView();
    reading.value = saved?.reading === true;
    mode.value = saved?.mode ?? "inline";
    writingView.value = saved?.writingView ?? { focus: false, typewriter: false };
    initialPosition.value = saved?.position ?? null;
  },
  { immediate: true },
);
const tabActionLock = { busy: false };
let navigationMounted = true;
const tabEditingLocked = ref(false);
const editor = ref<InstanceType<typeof MarkdownEditor> | null>(null);
const {
  open: referenceOpen,
  document: referenceDocument,
  choices: referenceChoices,
  selectedPath: referencePath,
  fragment: referenceFragment,
  loading: referenceLoading,
  error: referenceError,
  select: selectReference,
  refresh: refreshReference,
  close: dismissReference,
  openLink: openReferenceLink,
} = useWorkspaceReference();
const exportSnapshot = shallowRef<{
  note: ExportNoteSnapshot;
  action: DocumentOutputAction;
} | null>(null);
const saveAsSnapshot = shallowRef<{ source: DuplicateNoteSource; markdown: string } | null>(null);
const saveAsError = ref("");
const savingDuplicate = ref(false);
const savingMarkdownCopy = ref(false);
const draftAction = ref<"review" | "remove" | null>(null);
watch(
  () => session.editorDocumentKey,
  () => {
    draftAction.value = null;
  },
);
interface LinkReadingOrigin {
  origin: NoteNavigationLocation;
  originEditor: InstanceType<typeof MarkdownEditor> | null;
  documentKey: string;
}
interface PendingLinkTarget extends LinkReadingOrigin {
  input: LinkTargetRequest;
  preview: LinkTargetPreview;
}
interface PendingOutboundLink extends LinkReadingOrigin {
  preview: Awaited<ReturnType<typeof externalService.prepareWorkspaceLink>>;
}
const pendingLinkTarget = shallowRef<PendingLinkTarget | null>(null);
const pendingOutboundLink = shallowRef<PendingOutboundLink | null>(null);
const openingOutboundLink = ref(false);
const creatingLinkTarget = ref(false);
const linkTargetError = ref("");
const linkPicker = computed<LinkPickerCatalog | undefined>(() => {
  const { path, workspaceId, workspaceRoot } = session;
  const origin = editorDocumentKey.value;
  const stillCurrent = () =>
    editorDocumentKey.value === origin &&
    workspace.currentWorkspaceId === workspaceId &&
    workspace.root === workspaceRoot &&
    !session.loading &&
    !session.exitLocked &&
    !session.moveLocked &&
    !tabEditingLocked.value &&
    !pendingLinkTarget.value &&
    !pendingOutboundLink.value &&
    !saveAsSnapshot.value &&
    !exportSnapshot.value;
  if (!path || !workspaceMarkdownPath(path) || !workspaceId || !workspaceRoot || !stillCurrent()) {
    return undefined;
  }

  const notes = workspace.notes.filter((note) => workspaceMarkdownPath(note.relativePath));
  const knownPaths = new Set(notes.map((note) => note.relativePath));
  return {
    notes,
    async pickAttachment() {
      if (!stillCurrent()) return null;
      const selected = await systemService.pickWorkspaceAttachment({
        workspaceId,
        expectedWorkspaceRoot: workspaceRoot,
        sourceRelativePath: path,
      });
      if (selected === null || !stillCurrent()) return null;
      const attachment = formatLinkPickerAttachment(path, selected);
      if (!attachment) throw new Error("所选文件无法转换成工作区相对链接");
      return attachment;
    },
    async readMarkdown(target) {
      if (!stillCurrent() || !knownPaths.has(target)) throw new Error("所选笔记已不在当前工作区");
      const absolute = workspaceRoot.replace(/[\\/]+$/, "") + "/" + target;
      const route = await workspaceService.resolveFile(absolute);
      if (
        !stillCurrent() ||
        route.kind !== "workspace" ||
        route.workspaceId !== workspaceId ||
        route.relativePath?.toLowerCase() !== target.toLowerCase()
      ) {
        throw new Error("所选笔记已移动或不在当前工作区");
      }
      const buffered = session.bufferedMarkdownFor(target, workspaceId, workspaceRoot);
      if (buffered !== null) return buffered;
      const document = await noteService.read(target, workspaceId);
      if (!stillCurrent() || document.relativePath.toLowerCase() !== target.toLowerCase()) {
        throw new Error("读取期间文档已变化");
      }
      return document.content;
    },
  };
});
const saveAsParent = computed(() => {
  const path = saveAsSnapshot.value?.source.path ?? "";
  return path.slice(0, Math.max(0, path.lastIndexOf("/")));
});
const saveAsTitle = computed(() => {
  const name = saveAsSnapshot.value?.source.path.split("/").at(-1) ?? "笔记";
  const stem = name.replace(/\.(?:md|markdown)$/i, "");
  return `${[...stem].slice(0, 76).join("")}（副本）`;
});
const saveAsFolders = computed(() => {
  const folders = new Set([""]);
  const visit = (nodes: typeof workspace.folderTree) => {
    for (const node of nodes) {
      folders.add(node.path);
      visit(node.children);
    }
  };
  visit(workspace.folderTree);
  folders.add(saveAsParent.value);
  return [...folders];
});
const {
  pasteImageMarkdown,
  insertClipboardImage,
  insertLocalImages,
  pickingImage,
  openLink: openExternalLink,
} = useEditorAssets({
  editor,
  notePath: computed(() => session.path),
  // 附件写入必须跟随会话所属工作区与会话根，重定位后旧窗口不得写到新根。
  workspaceId: computed(() => session.workspaceId),
  workspaceRoot: computed(() => session.workspaceRoot),
  canPickImages: canInsertFile,
});

function canInsertFile() {
  return (
    !reading.value &&
    Boolean(session.path && session.workspaceRoot && session.workspaceId) &&
    session.workspaceId === workspace.currentWorkspaceId &&
    session.workspaceRoot === workspace.root &&
    !session.exitLocked &&
    !session.moveLocked &&
    !session.loading &&
    !tabEditingLocked.value &&
    !exportSnapshot.value &&
    !pendingLinkTarget.value &&
    !pendingOutboundLink.value &&
    !saveAsSnapshot.value
  );
}

const title = computed(() => {
  if (!session.path) return "未选择笔记";
  return workspace.selectedSummary?.title ?? session.title;
});

const historyDialog = ref<InstanceType<typeof NoteHistory> | null>(null);
const pinned = computed(() => workspace.selectedSummary?.pinned === true);

const { docTabs, activateTab, closeActiveTab, closeTab, closeGroup, reopenClosedTab } =
  useEditorDocumentTabs({
    workspace,
    session,
    openFiles,
    toast,
    actionLock: tabActionLock,
    editingLocked: tabEditingLocked,
    finishInput: finishTabInput,
    captureView(active) {
      return {
        mode: mode.value,
        ...(reading.value ? { reading: true } : {}),
        writingView: { ...writingView.value },
        position: active
          ? (editor.value?.capturePosition() ?? session.readTabView()?.position ?? null)
          : null,
      };
    },
    focus: () => editor.value?.focus(),
  });

async function handleTabAction(tab: EditorTab, action: TabAction) {
  if (
    session.loading ||
    session.exitLocked ||
    session.moveLocked ||
    tabActionLock.busy ||
    tab.kind !== "workspace"
  )
    return;
  if (action === "pin") return session.pinTab(tab.key.slice(3));
  if (action === "closeOthers" || action === "closeAll" || action === "closeRight")
    return closeGroup(tab, action);
  const id = tab.workspaceId;
  const path = tab.relativePath;
  if (!id || id !== workspace.currentWorkspaceId || !path) return;
  if (action !== "compare") return emit("tab-action", path, id, action);
  if (!finishTabInput() || tab.active) return;
  if (!referenceOpen.value) toggleReference();
  if (referenceOpen.value) await selectReference(path);
}

function finishTabInput(): boolean {
  if (editor.value?.captureMarkdown() === null) {
    toast.error("请先完成当前输入。");
    return false;
  }
  return commitTableInput();
}

async function focus() {
  await nextTick();
  editor.value?.focus();
}

function focusTemplateCursor(position: number, expectedMarkdown: string): boolean {
  const current = editor.value;
  if (
    !current ||
    session.loading ||
    session.exitLocked ||
    current.hasEditingOverlay ||
    current.captureMarkdown() !== expectedMarkdown
  )
    return false;
  return current.navigateToPosition(position);
}

function jumpToHeading(position: number) {
  prepareHeadingNavigation()?.jump(position);
}

function revealSearchMatch(match: SearchContentMatch): boolean {
  return !!(
    canNavigateReading.value &&
    !tabActionLock.busy &&
    !session.moveLocked &&
    editor.value?.revealSearchMatch(match)
  );
}

function moveOutlineSection(
  request: OutlineSectionMove,
  expectedMarkdown: string,
  documentKey: string,
): EditorOutlineMoveResult {
  if (
    reading.value ||
    documentKey !== editorDocumentKey.value ||
    !canNavigateReading.value ||
    tabActionLock.busy ||
    session.moveLocked ||
    workspace.currentWorkspaceId !== session.workspaceId ||
    workspace.root !== session.workspaceRoot
  ) {
    return { status: "stale" };
  }
  return (
    editor.value?.moveOutlineSection(request, expectedMarkdown, documentKey) ?? {
      status: "stale",
    }
  );
}

function prepareHeadingNavigation(deferReadingPosition = false) {
  const originEditor = editor.value;
  const documentKey = editorDocumentKey.value;
  const current = () =>
    editor.value === originEditor &&
    editorDocumentKey.value === documentKey &&
    canNavigateReading.value &&
    !tabActionLock.busy &&
    !session.moveLocked;
  if (!originEditor || !current()) return null;
  const navigation = originEditor.prepareHeadingNavigation(deferReadingPosition);
  return (
    navigation && {
      markdown: navigation.markdown,
      lineCount: navigation.lineCount,
      jumpLine: (target: import("./editor-line-jump").EditorLineTarget) =>
        current() && navigation.jumpLine(target),
      jump: (position: number) => current() && navigation.jump(position),
      restoreFocus: () => current() && navigation.restoreFocus(),
    }
  );
}

type ReadingWorkspace = Pick<NoteNavigationLocation, "workspaceId" | "workspaceRoot">;
type ReadingDocument = ReadingWorkspace & Pick<NoteNavigationLocation, "path">;

function readingWorkspaceMatches(location: ReadingWorkspace) {
  return (
    !!workspace.currentWorkspaceId &&
    !!workspace.root &&
    sameReadingWorkspace(location, {
      workspaceId: workspace.currentWorkspaceId,
      workspaceRoot: workspace.root,
    })
  );
}

let readingWorkspaceDestination: ReadingWorkspace | null = null;
function resetForeignReadingHistory() {
  const entry =
    peekNoteNavigation(session.navigationHistory, "back") ??
    peekNoteNavigation(session.navigationHistory, "forward");
  if (entry && !readingWorkspaceMatches(entry)) {
    session.navigationHistory = createNoteNavigationHistory();
  }
}

watch(
  () => [workspace.currentWorkspaceId, workspace.root],
  () => {
    if (!readingWorkspaceDestination || !readingWorkspaceMatches(readingWorkspaceDestination)) {
      resetForeignReadingHistory();
    }
  },
  { immediate: true },
);

const canNavigateReading = computed(() =>
  Boolean(
    session.path &&
    !session.loading &&
    !session.exitLocked &&
    !tabEditingLocked.value &&
    !exportSnapshot.value &&
    !pendingLinkTarget.value &&
    !pendingOutboundLink.value &&
    !saveAsSnapshot.value,
  ),
);

const composingReadingInput = ref(false);
const readingEditorBlocked = computed(() =>
  Boolean(
    session.path &&
    (composingReadingInput.value ||
      session.loading ||
      session.moveLocked ||
      tabEditingLocked.value ||
      exportSnapshot.value ||
      pendingLinkTarget.value ||
      pendingOutboundLink.value ||
      saveAsSnapshot.value ||
      editor.value?.hasEditingOverlay),
  ),
);
const readingInputEpoch = ref(0);
watch(
  readingEditorBlocked,
  (blocked) => {
    openFiles.readingEditorBlocked = blocked;
  },
  { immediate: true, flush: "sync" },
);

async function resumeReadingAfterInput() {
  await nextTick();
  composingReadingInput.value = false;
  readingInputEpoch.value += 1;
}

function onReadingNativeDialogClose(event: Event) {
  if (!(event.target instanceof HTMLDialogElement) || !event.target.matches(".qn-table-insert")) {
    return;
  }
  // The dialog restores table focus after the replacement grid is rendered.
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (!navigationMounted) return;
        readingInputEpoch.value += 1;
        openFiles.resumeReadingHandoffs();
      });
    });
  });
}

watch(
  () =>
    [
      openFiles.pendingNoteAnchor,
      editor.value,
      canNavigateReading.value && !session.moveLocked,
      editorDocumentKey.value,
      workspace.currentWorkspaceId,
      workspace.selectedPath,
      readingEditorBlocked.value,
      readingInputEpoch.value,
    ] as const,
  ([target, destination, ready, documentKey, workspaceId, selectedPath, blocked]) => {
    if (
      !target ||
      !destination ||
      !ready ||
      target.documentKey !== documentKey ||
      target.workspaceId !== workspaceId ||
      target.relativePath.toLowerCase() !== selectedPath?.toLowerCase()
    ) {
      return;
    }
    if (!target.origin) {
      if (openFiles.consumeNoteAnchor(target) && target.fragment !== null) {
        destination.jumpToAnchor(target.fragment);
      }
      return;
    }
    if (
      blocked ||
      openFiles.readingHandoffBlocked() ||
      !session.workspaceRoot ||
      !workspaceMarkdownPath(target.relativePath)
    )
      return;
    if (!destination.captureNavigationPosition()) return;

    const entry = {
      kind: "external" as const,
      workspaceId,
      workspaceRoot: session.workspaceRoot,
      target: target.origin,
    };
    if (target.restore) {
      const { location, request } = target.restore;
      if (
        session.peekReadingPoint(request.point) !== location ||
        !readingDocumentMatches(location)
      ) {
        openFiles.consumeNoteAnchor(target);
        session.forgetReadingPoint(request.point);
        toast.info("原阅读位置已失效，请重新打开链接");
        return;
      }
      if (!destination.restoreNavigationPosition(location.position)) return;
      if (!openFiles.consumeNoteAnchor(target)) return;
      session.forgetReadingPoint(request.point);
      const opposite = request.direction === "back" ? "forward" : "back";
      session.navigationHistory = appendReadingEntry(session.navigationHistory, opposite, entry);
    } else if (openFiles.consumeNoteAnchor(target)) {
      if (target.fragment !== null) destination.jumpToAnchor(target.fragment);
      session.navigationHistory = recordNoteNavigation(session.navigationHistory, entry);
    }
  },
  { immediate: true, flush: "post" },
);

function readingDocumentMatches(location: ReadingDocument, path = location.path) {
  return (
    navigationMounted &&
    !session.exitLocked &&
    !session.loading &&
    readingWorkspaceMatches(location) &&
    session.workspaceId === location.workspaceId &&
    session.workspaceRoot === location.workspaceRoot &&
    session.path?.toLowerCase() === path.toLowerCase()
  );
}

function readingOriginMatches(location: NoteNavigationLocation) {
  return (
    readingDocumentMatches(location) &&
    workspace.selectedPath?.toLowerCase() === location.path.toLowerCase()
  );
}

function linkTargetOriginMatches(target: LinkReadingOrigin) {
  return (
    editor.value === target.originEditor &&
    editorDocumentKey.value === target.documentKey &&
    !session.moveLocked &&
    readingOriginMatches(target.origin)
  );
}

watch(
  () => pendingLinkTarget.value && !linkTargetOriginMatches(pendingLinkTarget.value),
  (stale) => {
    if (stale) pendingLinkTarget.value = null;
  },
);

watch(
  () => pendingOutboundLink.value && !linkTargetOriginMatches(pendingOutboundLink.value),
  (stale) => {
    if (stale) pendingOutboundLink.value = null;
  },
);

function linkTargetAlreadyOpen({ input, preview }: PendingLinkTarget) {
  const paths = [preview.relativePath.toLowerCase()];
  if (input.inferMarkdownExtension) paths.push(input.relativePath.toLowerCase() + ".markdown");
  return session.openSessions.some(
    (tab) => tab.workspaceId === input.workspaceId && paths.includes(tab.path.toLowerCase()),
  );
}

function readingLocation(position?: EditorNavigationPosition): NoteNavigationLocation | null {
  const { path, workspaceId, workspaceRoot } = session;
  if (
    !canNavigateReading.value ||
    !path ||
    !workspaceId ||
    !workspaceRoot ||
    !workspaceMarkdownPath(path)
  ) {
    return null;
  }
  const scope = { workspaceId, workspaceRoot, path };
  if (!readingWorkspaceMatches(scope)) return null;
  const point = position ?? editor.value?.captureNavigationPosition();
  return point ? { ...scope, position: point } : null;
}

function recordAnchorNavigation(position: EditorNavigationPosition, documentKey: string) {
  if (tabActionLock.busy || documentKey !== editorDocumentKey.value) return;
  const origin = readingLocation(position);
  if (origin) session.navigationHistory = recordNoteNavigation(session.navigationHistory, origin);
}

function availableReadingEntry(direction: NoteNavigationDirection) {
  const entry = peekNoteNavigation(session.navigationHistory, direction);
  return canNavigateReading.value && entry && readingWorkspaceMatches(entry) ? entry : undefined;
}

async function openReadingDocument(
  destination: string,
  origin: NoteNavigationLocation,
): Promise<boolean> {
  if (readingDocumentMatches(origin, destination)) return true;
  const selectionBeforeOpen = workspace.selectedPath;
  const selectionUnchanged = () => workspace.selectedPath === selectionBeforeOpen;
  const opened = await session.open(destination, origin.workspaceId);
  if (opened) {
    if (!selectionUnchanged() || !readingDocumentMatches(origin, destination)) return false;
    workspace.selectNote(session.path!);
    await nextTick();
    return (
      readingDocumentMatches(origin, destination) &&
      workspace.selectedPath?.toLowerCase() === destination.toLowerCase() &&
      Boolean(editor.value)
    );
  }

  const message = session.saveError?.message ?? "无法打开目标笔记";
  // A file can disappear between route verification and reading. Open the saved source buffer again.
  if (
    navigationMounted &&
    selectionUnchanged() &&
    !session.path &&
    !session.loading &&
    !session.exitLocked &&
    readingWorkspaceMatches(origin)
  ) {
    if (
      (await session.open(origin.path, origin.workspaceId)) &&
      selectionUnchanged() &&
      readingDocumentMatches(origin)
    ) {
      workspace.selectNote(origin.path);
      await nextTick();
      if (readingDocumentMatches(origin)) editor.value?.restoreNavigationPosition(origin.position);
    }
  }
  if (navigationMounted && selectionUnchanged() && readingWorkspaceMatches(origin))
    toast.error(message);
  return false;
}

function readingAbsolutePath(location: ReadingDocument) {
  return location.workspaceRoot.replace(/[\\/]+$/, "") + "/" + location.path;
}

async function openAcrossReadingWorkspace(
  destination: ReadingDocument,
  sourceIsCurrent: () => boolean,
  present: (target: InstanceType<typeof MarkdownEditor>) => boolean,
): Promise<boolean> {
  const history = session.navigationHistory;
  const resolveTarget = async () => {
    const route = await workspaceService.resolveFile(readingAbsolutePath(destination));
    return (
      route.kind === "workspace" &&
      route.workspaceId === destination.workspaceId &&
      route.relativePath?.toLowerCase() === destination.path.toLowerCase()
    );
  };
  const exists = await resolveTarget();
  if (!sourceIsCurrent()) return false;
  if (!exists) {
    throw new ApiError({
      code: "PATH_OUTSIDE_WORKSPACE",
      message: "目标笔记的位置已变化，请重新打开链接",
      retryable: false,
    });
  }

  readingWorkspaceDestination = destination;
  try {
    if (!(await workspace.switchWorkspace(destination.workspaceId))) {
      if (navigationMounted) toast.error(workspace.error?.message ?? "无法切换到目标工作区");
      return false;
    }
    const stillAtDestination = () =>
      navigationMounted &&
      !session.exitLocked &&
      readingWorkspaceMatches(destination) &&
      session.navigationHistory === history;
    if (!stillAtDestination()) return false;
    const selection = workspace.selectedPath;
    const targetStillExists = await resolveTarget();
    if (!stillAtDestination() || selection !== workspace.selectedPath) return false;
    if (!targetStillExists) {
      toast.error("目标笔记的位置已变化，请重新打开链接");
      return false;
    }
    if (!(await session.open(destination.path, destination.workspaceId))) {
      if (stillAtDestination()) toast.error(session.saveError?.message ?? "无法打开目标笔记");
      return false;
    }
    if (
      !stillAtDestination() ||
      !readingDocumentMatches(destination) ||
      selection !== workspace.selectedPath
    )
      return false;
    workspace.selectNote(session.path!);
    tabEditingLocked.value = false;
    await nextTick();
    return !!(
      stillAtDestination() &&
      readingDocumentMatches(destination) &&
      workspace.selectedPath?.toLowerCase() === destination.path.toLowerCase() &&
      editor.value &&
      present(editor.value)
    );
  } finally {
    readingWorkspaceDestination = null;
    resetForeignReadingHistory();
  }
}

async function traverseReadingHistory(direction: NoteNavigationDirection) {
  if (tabActionLock.busy || openFiles.readingHandoffBlocked()) return;
  const target = availableReadingEntry(direction);
  if (!target) return;
  const origin = readingLocation();
  if (!origin) {
    toast.info("请完成当前输入后再跳转");
    return;
  }
  const startingHistory = session.navigationHistory;
  const originEditor = editor.value;
  tabActionLock.busy = true;
  tabEditingLocked.value = true;
  const stillCurrent = () =>
    editor.value === originEditor &&
    readingOriginMatches(origin) &&
    session.navigationHistory === startingHistory;
  const discardUnavailable = () => {
    if (!stillCurrent()) return;
    session.navigationHistory = discardNoteNavigation(startingHistory, direction, target);
    toast.info("这条阅读记录的笔记已移动或无法访问");
  };
  try {
    await nextTick();
    if (!stillCurrent()) return;
    if ("kind" in target && target.kind === "workspace") {
      await openAcrossReadingWorkspace(target.location, stillCurrent, (destinationEditor) => {
        if (!destinationEditor.restoreNavigationPosition(target.location.position)) return false;
        session.navigationHistory = completeNoteNavigation(
          startingHistory,
          direction,
          target,
          origin,
        );
        return true;
      });
      return;
    }
    if ("kind" in target && target.kind === "external") {
      const point = session.rememberReadingPoint(origin);
      try {
        const accepted = await externalService.traverseReading(
          null,
          { kind: "external", ...target.target },
          point,
          direction,
        );
        if (!accepted) session.forgetReadingPoint(point);
        if (stillCurrent()) {
          session.navigationHistory = discardNoteNavigation(startingHistory, direction, target);
          if (!accepted) toast.info("这条阅读记录对应的外部窗口已关闭");
        }
      } catch (error) {
        session.forgetReadingPoint(point);
        if (stillCurrent()) {
          toast.error(`无法打开阅读位置：${normalizeApiError(error).message}`);
        }
      }
      return;
    }
    if (target.path.toLowerCase() !== origin.path.toLowerCase()) {
      const route = await workspaceService.resolveFile(readingAbsolutePath(target));
      if (!stillCurrent()) return;
      if (
        route.kind !== "workspace" ||
        route.workspaceId !== target.workspaceId ||
        route.relativePath?.toLowerCase() !== target.path.toLowerCase()
      ) {
        discardUnavailable();
        return;
      }
      if (!(await openReadingDocument(target.path, origin))) return;
    }
    // Restoring focus after the editable DOM returns keeps Chromium from dropping it on unlock.
    tabEditingLocked.value = false;
    await nextTick();
    if (
      session.navigationHistory === startingHistory &&
      readingDocumentMatches(target) &&
      editor.value?.restoreNavigationPosition(target.position)
    ) {
      session.navigationHistory = completeNoteNavigation(
        startingHistory,
        direction,
        target,
        origin,
      );
    }
  } catch (error) {
    if (!stillCurrent()) return;
    const failure = normalizeApiError(error);
    if (
      failure.code === "WORKSPACE_NOT_FOUND" ||
      failure.code === "NOTE_NOT_FOUND" ||
      failure.code === "INVALID_ARGUMENT" ||
      failure.code === "PATH_OUTSIDE_WORKSPACE" ||
      failure.code === "UNSUPPORTED_FILE_TYPE"
    ) {
      discardUnavailable();
    } else {
      toast.error(`无法返回阅读位置：${failure.message}`);
    }
  } finally {
    tabEditingLocked.value = false;
    tabActionLock.busy = false;
  }
}

function reportOutlinePosition(position: number, documentKey: string) {
  const { path, workspaceId, workspaceRoot, loading } = session;
  if (props.trackOutline && !loading && path && documentKey === editorDocumentKey.value)
    emit("outlinePosition", { position, path, workspaceId, workspaceRoot });
}

async function openLink(href: string, linkOrigin?: EditorNavigationPosition) {
  const { path } = session;
  if (
    isSafeExternalUrl(href) ||
    /^[a-z][\da-z+.-]*:/i.test(href) ||
    (path && resolveWorkspaceAttachmentLink(path, href))
  ) {
    await openExternalLink(href);
    return;
  }
  const target = path ? resolveWorkspaceDocumentLink(path, href) : null;
  const outbound = path !== null && isOutboundWorkspaceMarkdownLink(path, href);
  if (!target && !outbound) {
    toast.error("请使用安全网址或有效的笔记、附件相对路径");
    return;
  }
  if (tabActionLock.busy || pendingLinkTarget.value || pendingOutboundLink.value) return;
  if (outbound && openFiles.readingHandoffBlocked()) return;
  const origin = readingLocation(linkOrigin);
  if (!origin) {
    toast.info("请完成当前输入后再跳转");
    return;
  }
  const source = { origin, originEditor: editor.value, documentKey: editorDocumentKey.value };
  const stillAtOrigin = () => linkTargetOriginMatches(source);
  tabActionLock.busy = true;
  tabEditingLocked.value = true;
  try {
    await nextTick();
    if (!stillAtOrigin()) return;
    if (outbound) {
      const preview = await externalService.prepareWorkspaceLink(
        origin.workspaceId,
        origin.workspaceRoot,
        origin.path,
        href,
      );
      if (stillAtOrigin() && !editor.value?.hasEditingOverlay) {
        linkTargetError.value = "";
        pendingOutboundLink.value = { ...source, preview };
      }
      return;
    }
    if (!target) return;
    // Resolve the file through Rust before leaving the current buffer. Reparse points
    // may turn a lexical workspace path into a file belonging to a different root.
    const absolute = origin.workspaceRoot.replace(/[\\/]+$/, "") + "/" + target.relativePath;
    const route = await workspaceService
      .resolveFile(absolute, target.inferMarkdownExtension)
      .catch((error: unknown) => {
        if (normalizeApiError(error).code === "WORKSPACE_NOT_FOUND") return null;
        throw error;
      });
    if (!stillAtOrigin()) return;
    if (!route) {
      const input = {
        workspaceId: origin.workspaceId,
        expectedWorkspaceRoot: origin.workspaceRoot,
        relativePath: target.relativePath,
        inferMarkdownExtension: target.inferMarkdownExtension,
      };
      const preview = await noteService.prepareLinkTarget(input);
      if (!stillAtOrigin()) return;
      const pending = { ...source, input, preview };
      if (linkTargetAlreadyOpen(pending)) {
        toast.info("目标笔记仍在标签页中，请处理该标签后再创建");
        return;
      }
      linkTargetError.value = "";
      pendingLinkTarget.value = pending;
      return;
    }
    const destination = route.relativePath;
    if (
      route.kind !== "workspace" ||
      route.workspaceId !== origin.workspaceId ||
      !destination ||
      !workspaceMarkdownPath(destination)
    ) {
      toast.error("链接目标不在当前工作区的可编辑笔记范围内");
      return;
    }
    const changedNote = destination.toLowerCase() !== origin.path.toLowerCase();
    if (!(await openReadingDocument(destination, origin))) return;
    // Releasing the temporary read-only compartment restores its scroll snapshot.
    // Wait for it before issuing the anchor scroll, then recheck the document.
    const openedKey = editorDocumentKey.value;
    tabEditingLocked.value = false;
    await nextTick();
    if (
      !readingDocumentMatches(origin, destination) ||
      session.moveLocked ||
      editorDocumentKey.value !== openedKey ||
      workspace.selectedPath?.toLowerCase() !== destination.toLowerCase()
    )
      return;
    const jumped = target.fragment !== null && editor.value?.jumpToAnchor(target.fragment);
    if (target.fragment === null) editor.value?.focus();
    if (changedNote || jumped) {
      session.navigationHistory = recordNoteNavigation(session.navigationHistory, origin);
    }
  } catch (error) {
    if (stillAtOrigin()) toast.error(`无法打开链接：${normalizeApiError(error).message}`);
  } finally {
    tabEditingLocked.value = false;
    tabActionLock.busy = false;
  }
}

async function closeOutboundLink() {
  const pending = pendingOutboundLink.value;
  if (!pending || openingOutboundLink.value) return;
  pendingOutboundLink.value = null;
  await nextTick();
  if (!pendingOutboundLink.value && linkTargetOriginMatches(pending)) {
    pending.originEditor?.restoreNavigationPosition(pending.origin.position);
  }
}

async function confirmOutboundLink() {
  const pending = pendingOutboundLink.value;
  if (!pending || tabActionLock.busy || !linkTargetOriginMatches(pending)) return;
  const history = session.navigationHistory;
  const current = () =>
    pendingOutboundLink.value === pending &&
    session.navigationHistory === history &&
    linkTargetOriginMatches(pending);
  tabActionLock.busy = true;
  tabEditingLocked.value = true;
  openingOutboundLink.value = true;
  linkTargetError.value = "";
  let point: string | null = null;
  let deliveredExternally = false;
  try {
    await nextTick();
    if (!current()) return;
    point = session.rememberReadingPoint(pending.origin);
    const result = await externalService.confirmWorkspaceLink(pending.preview.token, point);
    deliveredExternally = result.kind === "external" && pending.preview.workspaceName === null;
    if (!current()) return;
    if (result.kind === "external" && deliveredExternally) {
      pendingOutboundLink.value = null;
      session.navigationHistory = { ...history, forward: [] };
      return;
    }
    if (result.kind !== "workspace" || pending.preview.workspaceName === null) {
      linkTargetError.value = "链接目标已变化，请重新打开链接";
      return;
    }
    const destination = {
      workspaceId: result.workspaceId,
      workspaceRoot: result.workspaceRoot,
      path: result.relativePath,
    };
    const pathKey = (path: string) => path.replace(/\\/g, "/").toLowerCase();
    if (
      !workspaceMarkdownPath(destination.path) ||
      pathKey(readingAbsolutePath(destination)) !== pathKey(pending.preview.path)
    ) {
      linkTargetError.value = "链接目标已变化，请重新打开链接";
      return;
    }
    pendingOutboundLink.value = null;
    if (sameReadingWorkspace(destination, pending.origin)) {
      if (!(await openReadingDocument(destination.path, pending.origin))) return;
      tabEditingLocked.value = false;
      await nextTick();
      if (
        session.navigationHistory !== history ||
        !readingDocumentMatches(destination) ||
        workspace.selectedPath?.toLowerCase() !== destination.path.toLowerCase()
      )
        return;
      const jumped = result.fragment !== null && editor.value?.jumpToAnchor(result.fragment);
      if (result.fragment === null) editor.value?.focus();
      if (pending.origin.path.toLowerCase() !== destination.path.toLowerCase() || jumped) {
        session.navigationHistory = recordNoteNavigation(history, pending.origin);
      }
      return;
    }
    await openAcrossReadingWorkspace(
      destination,
      () => session.navigationHistory === history && linkTargetOriginMatches(pending),
      (target) => {
        if (result.fragment !== null) target.jumpToAnchor(result.fragment);
        else target.focus();
        session.navigationHistory = recordReadingOrigin(
          history,
          workspaceNavigationEntry(destination, pending.origin),
        );
        return true;
      },
    );
  } catch (error) {
    const message = normalizeApiError(error).message;
    if (current()) linkTargetError.value = message;
    else if (navigationMounted && !pendingOutboundLink.value) toast.error(message);
  } finally {
    if (point && !deliveredExternally) session.forgetReadingPoint(point);
    openingOutboundLink.value = false;
    tabEditingLocked.value = false;
    tabActionLock.busy = false;
  }
}

async function closeLinkTarget() {
  const pending = pendingLinkTarget.value;
  if (!pending || creatingLinkTarget.value) return;
  pendingLinkTarget.value = null;
  await nextTick();
  if (!pendingLinkTarget.value && linkTargetOriginMatches(pending)) {
    pending.originEditor?.restoreNavigationPosition(pending.origin.position);
  }
}

async function confirmLinkTarget() {
  const pending = pendingLinkTarget.value;
  if (!pending || tabActionLock.busy || !linkTargetOriginMatches(pending)) return;
  const stillAtOrigin = () =>
    pendingLinkTarget.value === pending && linkTargetOriginMatches(pending);
  creatingLinkTarget.value = true;
  linkTargetError.value = "";
  tabActionLock.busy = true;
  tabEditingLocked.value = true;
  try {
    await nextTick();
    if (!stillAtOrigin()) return;
    if (linkTargetAlreadyOpen(pending)) {
      linkTargetError.value = "目标笔记仍在标签页中，请先关闭该标签";
      return;
    }
    const created = await noteService.createLinkTarget(pending.input, pending.preview);
    if (stillAtOrigin()) {
      pendingLinkTarget.value = null;
      if (
        (await openReadingDocument(created.relativePath, pending.origin)) &&
        readingDocumentMatches(pending.origin, created.relativePath)
      ) {
        editor.value?.focus();
        session.navigationHistory = recordNoteNavigation(session.navigationHistory, pending.origin);
      }
    }
    if (readingWorkspaceMatches(pending.origin)) void workspace.refreshNotes();
  } catch (error) {
    if (stillAtOrigin()) linkTargetError.value = normalizeApiError(error).message;
  } finally {
    creatingLinkTarget.value = false;
    tabEditingLocked.value = false;
    tabActionLock.busy = false;
  }
}

function openSearch(replace: boolean) {
  if (!commitTableInput()) return;
  editor.value?.openSearch(replace);
}

function insertTreeLink(drop: TreeDrop) {
  const source = session.path;
  if (
    !source ||
    session.exitLocked ||
    session.loading ||
    session.moveLocked ||
    tabEditingLocked.value ||
    session.workspaceId !== workspace.currentWorkspaceId ||
    session.workspaceRoot !== workspace.root ||
    !workspace.notes.some((n) => n.relativePath === drop.path) ||
    !commitTableInput()
  )
    return;
  const insertion = editor.value?.prepareInsertion(drop);
  if (!insertion?.insert(markdownLink(source, drop.path))) toast.info("请拖到可编辑的正文位置");
}

defineExpose({
  showPalette: (query = "") => editor.value?.showCommandPalette(true, query) ?? false,
  output: (action: "export" | "print") => openDocumentExport(action),
  toggleImmersive,
  toggleReading: () => setMode("inline", !reading.value),
  toggleReference,
  exitImmersion: () => {
    immersive.value = false;
  },
  insertTreeLink,
  showHistory: () => historyDialog.value?.open(),
  focus,
  focusTemplateCursor,
  jumpToHeading,
  revealSearchMatch,
  rememberOutlineOrigin: (previous: EventTarget | null) =>
    editor.value?.rememberToolbarOrigin(previous),
  moveOutlineSection,
  prepareHeadingNavigation,
  openSearch,
  reopenClosedTab,
  openSaveAs,
  rememberVisiblePosition: () => editor.value?.rememberVisiblePosition(),
});

function commitTableInput() {
  if (flushActiveTableEdit() !== false) return true;
  toast.error("请完成表格单元格编辑后重试");
  return false;
}

function pickLocalImages() {
  if (commitTableInput()) void insertLocalImages();
}

async function closeReference() {
  dismissReference();
  if (!session.exitLocked && !editor.value?.hasEditingOverlay) {
    await nextTick();
    editor.value?.focus();
  }
}

function toggleReference() {
  if (referenceOpen.value) {
    void closeReference();
    return;
  }
  if (
    !session.path ||
    !session.workspaceId ||
    !session.workspaceRoot ||
    session.workspaceId !== workspace.currentWorkspaceId ||
    session.workspaceRoot !== workspace.root ||
    session.loading ||
    session.exitLocked ||
    session.moveLocked ||
    tabEditingLocked.value ||
    editor.value?.hasEditingOverlay ||
    editor.value?.captureMarkdown() == null ||
    !commitTableInput()
  )
    return;
  referenceOpen.value = true;
}

function onReferenceShortcut(event: KeyboardEvent) {
  if (
    !isReferenceSplitShortcut(event) ||
    (!session.path && !referenceOpen.value) ||
    document.querySelector('[role="dialog"][aria-modal="true"], dialog[open], [role="menu"]')
  )
    return;
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat) toggleReference();
}

function openDocumentExport(action: DocumentOutputAction = "export") {
  const { path, workspaceId, workspaceRoot, exitLocked, loading, moveLocked } = session;
  if (
    !path ||
    !workspaceId ||
    !workspaceRoot ||
    workspaceId !== workspace.currentWorkspaceId ||
    workspaceRoot !== workspace.root ||
    loading ||
    exitLocked ||
    moveLocked ||
    tabEditingLocked.value ||
    exportSnapshot.value ||
    saveAsSnapshot.value ||
    pendingLinkTarget.value ||
    pendingOutboundLink.value ||
    editor.value?.hasEditingOverlay ||
    !commitTableInput()
  )
    return;
  const markdown = editor.value?.captureMarkdown();
  if (markdown === null || markdown === undefined) {
    toast.info("请完成当前输入后再导出");
    return;
  }
  exportSnapshot.value = {
    action,
    note: { title: title.value, notePath: path, workspaceId, workspaceRoot, markdown },
  };
}

async function closeDocumentExport(printOpened = false) {
  exportSnapshot.value = null;
  await nextTick();
  if (!printOpened && !session.exitLocked) editor.value?.focus();
}

function openSaveAs(): boolean {
  if (
    saveAsSnapshot.value ||
    pendingLinkTarget.value ||
    pendingOutboundLink.value ||
    tabActionLock.busy ||
    !commitTableInput()
  )
    return false;
  const source = session.duplicateSource();
  if (!source) return false;
  const markdown = editor.value?.captureMarkdown();
  if (markdown === null || markdown === undefined) {
    toast.info("请完成当前输入后再另存");
    return false;
  }
  saveAsError.value = "";
  saveAsSnapshot.value = { source, markdown };
  return true;
}

function closeSaveAs() {
  if (savingDuplicate.value) return;
  saveAsSnapshot.value = null;
  if (!session.exitLocked) void focus();
}

async function confirmSaveAs(folder: string, name: string) {
  const snapshot = saveAsSnapshot.value;
  if (!snapshot || savingDuplicate.value || session.exitLocked) return;
  savingDuplicate.value = true;
  saveAsError.value = "";
  try {
    const result = await session.duplicateNote(snapshot.source, folder, name, snapshot.markdown);
    if (result.opened) workspace.selectNote(result.relativePath);
    saveAsSnapshot.value = null;
    toast.success(`已另存为 ${result.relativePath}`);
    if (workspace.currentWorkspaceId === snapshot.source.workspaceId) void workspace.refreshNotes();
    if (result.opened && !session.exitLocked) void focus();
  } catch (error) {
    saveAsError.value = normalizeApiError(error).message;
  } finally {
    savingDuplicate.value = false;
  }
}

async function rescueMarkdownCopy() {
  if (savingMarkdownCopy.value || session.exitLocked || !session.path || !commitTableInput())
    return;
  const markdown = editor.value?.captureMarkdown();
  if (markdown == null) {
    toast.info("请完成当前输入后再另存");
    return;
  }
  const buffer = session.content;
  savingMarkdownCopy.value = true;
  try {
    const output = await invokeCommand<string | null>("document_save_markdown_copy", {
      title: title.value,
      markdown: buffer.replace(/\r\n?/g, "\n") === markdown ? buffer : markdown,
    });
    if (output) toast.success(`已另存为 ${output}，原文件未修改`);
  } catch (error) {
    toast.error(`另存失败：${normalizeApiError(error).message}`);
  } finally {
    savingMarkdownCopy.value = false;
    if (!session.exitLocked) void focus();
  }
}

async function saveNow() {
  if (session.exitLocked || savingMarkdownCopy.value || !commitTableInput()) return;
  if (session.conflict) {
    toast.error("保存已暂停，请先处理文件变化或另存为副本。");
    return;
  }
  const key = session.editorDocumentKey;
  const saved = await session.flushUntilClean();
  if (key !== session.editorDocumentKey) return;
  if (saved && !session.conflict && !session.dirty) {
    toast.success("已保存到 Markdown 文件");
  } else if (session.saveError) {
    toast.error(`${session.saveError.message}（${session.saveError.code}）`);
  }
}

async function togglePin() {
  const relativePath = workspace.selectedPath;
  if (!relativePath) return;
  const next = !pinned.value;
  try {
    await workspace.setPinned(relativePath, next);
    toast.success(next ? "已置顶" : "已取消置顶");
  } catch (error) {
    toast.error(error instanceof Error ? error.message : "置顶失败");
  }
}

async function useDiskVersion() {
  const success = await session.useDiskVersion();
  if (success) toast.info("已载入磁盘版本");
}

async function saveAsCopy() {
  const copy = await session.saveAsCopy();
  if (!copy) return;
  await workspace.refreshNotes();
  workspace.selectNote(copy);
  await session.open(copy);
}

function setMode(nextMode: EditorRenderMode, read = false) {
  if (
    (mode.value === nextMode && reading.value === read) ||
    session.exitLocked ||
    session.loading ||
    session.moveLocked ||
    pickingImage.value ||
    tabEditingLocked.value ||
    !finishTabInput()
  )
    return false;
  const resumeEditing = reading.value && !read;
  reading.value = read;
  mode.value = nextMode;
  if (resumeEditing) void nextTick(() => editor.value?.focus());
  return true;
}

function toggleWritingView(name: keyof EditorWritingView) {
  if (!session.path || session.loading || session.exitLocked || tabEditingLocked.value) return;
  writingView.value = { ...writingView.value, [name]: !writingView.value[name] };
}

function onReadingKeydown(event: KeyboardEvent) {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.keyCode === 229 ||
    !event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    (event.key !== "ArrowLeft" && event.key !== "ArrowRight") ||
    !canNavigateReading.value ||
    document.querySelector('[role="dialog"][aria-modal="true"], dialog[open], [role="menu"]')
  )
    return;
  const direction = event.key === "ArrowLeft" ? "back" : "forward";
  const control =
    event.target instanceof Element && event.target.closest("input, textarea, select");
  if (
    control &&
    (!control.matches(".editor-pane textarea.cm-table-cell") || !availableReadingEntry(direction))
  )
    return;
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat) void traverseReadingHistory(direction);
}

function rememberToolbarFocus(event: FocusEvent) {
  const { currentTarget, relatedTarget } = event;
  if (
    currentTarget instanceof HTMLElement &&
    relatedTarget instanceof Node &&
    currentTarget.contains(relatedTarget)
  )
    return;
  editor.value?.rememberToolbarOrigin(event.type === "focusin" ? relatedTarget : null);
}

function onKeydown(event: KeyboardEvent) {
  if (saveAsSnapshot.value || pendingLinkTarget.value || pendingOutboundLink.value) return;
  if (isDocumentPrintShortcut(event)) {
    if (document.querySelector('[role="dialog"][aria-modal="true"], dialog[open], [role="menu"]'))
      return;
    event.preventDefault();
    if (!event.repeat) openDocumentExport("print");
    return;
  }
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.altKey) return;
  if (
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey &&
    (event.key === "F8" || event.key === "F9") &&
    session.path &&
    !session.loading &&
    !session.exitLocked &&
    !document.querySelector('[role="dialog"][aria-modal="true"], dialog[open], [role="menu"]')
  ) {
    event.preventDefault();
    if (!event.repeat) toggleWritingView(event.key === "F8" ? "focus" : "typewriter");
    return;
  }
  if (!(event.ctrlKey || event.metaKey)) return;
  const key = event.key.toLowerCase();
  if (key === "e" && event.shiftKey) {
    if (document.querySelector('[role="dialog"][aria-modal="true"], dialog[open], [role="menu"]'))
      return;
    event.preventDefault();
    if (!event.repeat) openDocumentExport("repeat");
    return;
  }
  if (key === "s" && !event.shiftKey) {
    event.preventDefault();
    if (!event.repeat) void saveNow();
    return;
  }
  if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
  if (key === "w" && !event.shiftKey && session.path) {
    event.preventDefault();
    if (!event.repeat) void closeActiveTab();
  } else if (key === "tab") {
    const tabs = docTabs.value.filter((tab) => tab.kind === "workspace");
    if (tabs.length < 2) return;
    event.preventDefault();
    if (event.repeat) return;
    const active = tabs.findIndex((tab) => tab.active);
    const index =
      active < 0
        ? event.shiftKey
          ? tabs.length - 1
          : 0
        : (active + (event.shiftKey ? -1 : 1) + tabs.length) % tabs.length;
    const tab = tabs[index];
    if (tab) void activateTab(tab).then(focus);
  }
}

function onEditorKeydown(event: KeyboardEvent) {
  if (
    !reading.value &&
    handleLocalImageShortcut(event, () => {
      if (
        !document.querySelector('[role="dialog"][aria-modal="true"], dialog[open], [role="menu"]')
      ) {
        pickLocalImages();
      }
    })
  )
    return;
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.altKey ||
    event.shiftKey ||
    !(event.ctrlKey || event.metaKey) ||
    event.key !== "/"
  ) {
    return;
  }

  event.preventDefault();
  event.stopPropagation();
  if (event.repeat) return;
  const target = editor.value;
  if (setMode(mode.value === "inline" ? "source" : "inline")) {
    void nextTick(() => {
      if (editor.value === target) target?.focus();
    });
  }
}

function rememberPosition(
  position: EditorPositionSnapshot,
  markdown: string,
  identity: { documentKey: string; notePath: string; workspaceId: string | null },
  currentMode: EditorRenderMode,
  currentWritingView: EditorWritingView,
  currentReading?: boolean,
) {
  session.rememberTabView(identity, markdown, {
    ...(currentReading ? { reading: true } : {}),
    mode: currentMode,
    writingView: currentWritingView,
    position,
  });
}

onMounted(() => {
  window.addEventListener("close", onReadingNativeDialogClose, true);
  window.addEventListener("keydown", onReadingKeydown, true);
  window.addEventListener("keydown", onReferenceShortcut, true);
  window.addEventListener("keydown", onKeydown);
});

onBeforeUnmount(() => {
  navigationMounted = false;
  openFiles.readingEditorBlocked = false;
  window.removeEventListener("close", onReadingNativeDialogClose, true);
  window.removeEventListener("keydown", onReadingKeydown, true);
  window.removeEventListener("keydown", onReferenceShortcut, true);
  window.removeEventListener("keydown", onKeydown);
});
</script>

<template>
  <section
    class="editor-pane"
    :class="{ immersive }"
    :style="pageStyle"
    @compositionstart.capture="composingReadingInput = true"
    @compositionend.capture="resumeReadingAfterInput"
  >
    <WritingLayoutControls
      :width="width"
      :choosing="choosingWidth"
      :immersive="immersive"
      @exit="immersive = false"
      @close="choosingWidth = false"
      @save="saveWidth"
    />
    <DocumentTabs
      :tabs="docTabs"
      :workspace-id="workspace.currentWorkspaceId"
      @action="handleTabAction"
      @reorder="(from, to) => session.reorderTab(from.slice(3), to.slice(3))"
      :can-reopen="session.canReopenTab"
      :locked="session.loading || session.exitLocked || tabEditingLocked"
      @activate="activateTab"
      @close="closeTab"
      @reopen="reopenClosedTab"
    >
      <template v-if="session.path && !session.loading">
        <button
          class="icon-btn save-action"
          type="button"
          title="保存（Ctrl+S）"
          aria-label="保存"
          :disabled="session.exitLocked || tabEditingLocked"
          @mousedown.left.prevent
          @click="saveNow"
        >
          <AppIcon name="save" :size="16" />
        </button>
        <ActionMenu
          :key="editorDocumentKey"
          label="文档"
          :disabled="session.exitLocked || tabEditingLocked"
        >
          <div class="document-location" :title="session.path">{{ session.path }}</div>
          <hr />
          <button
            v-if="
              session.workspaceId === workspace.currentWorkspaceId &&
              session.workspaceRoot === workspace.root
            "
            type="button"
            role="menuitem"
            @click="emit('locate', session.path)"
          >
            在文件树中定位
          </button>
          <button type="button" role="menuitem" title="另存为（Ctrl+Shift+S）" @click="openSaveAs">
            另存为<kbd aria-hidden="true">Ctrl+Shift+S</kbd>
          </button>
          <button v-if="workspace.selectedPath" type="button" role="menuitem" @click="togglePin">
            {{ pinned ? "取消置顶" : "置顶笔记" }}
          </button>
          <BacklinksButton
            v-if="
              session.workspaceId === workspace.currentWorkspaceId &&
              session.workspaceRoot === workspace.root
            "
            :path="session.path"
            menu-item
          />
          <NoteHistory
            ref="historyDialog"
            v-if="
              session.workspaceId &&
              session.workspaceRoot &&
              session.workspaceId === workspace.currentWorkspaceId &&
              session.workspaceRoot === workspace.root &&
              !session.moveLocked &&
              !session.exitLocked
            "
            menu-item
            :path="session.path"
            :workspace-id="session.workspaceId"
            :workspace-root="session.workspaceRoot"
            :current="session.content"
            :prepare="commitTableInput"
            @restored="workspace.refreshNotes()"
          />
          <hr />
          <button type="button" role="menuitem" @click="openDocumentExport()">导出</button>
          <button type="button" role="menuitem" @click="openDocumentExport('print')">
            打印<kbd aria-hidden="true">{{ documentPrintShortcut }}</kbd>
          </button>
        </ActionMenu>
      </template>
    </DocumentTabs>

    <div
      v-if="session.path || referenceOpen"
      class="editor-toolbar"
      aria-label="编辑器工具栏"
      @focusin="rememberToolbarFocus"
      @focusout="rememberToolbarFocus"
    >
      <div v-if="session.path" class="reading-navigation" role="group" aria-label="阅读位置">
        <button
          type="button"
          class="icon-btn"
          aria-label="返回阅读位置"
          title="返回阅读位置（Alt+←）"
          :disabled="!availableReadingEntry('back')"
          @mousedown.left.prevent
          @click="traverseReadingHistory('back')"
        >
          <AppIcon name="back" :size="15" />
        </button>
        <button
          type="button"
          class="icon-btn"
          aria-label="前往阅读位置"
          title="前往下一阅读位置（Alt+→）"
          :disabled="!availableReadingEntry('forward')"
          @mousedown.left.prevent
          @click="traverseReadingHistory('forward')"
        >
          <AppIcon name="chevron" :size="15" />
        </button>
      </div>
      <div class="mode-switch" role="group" aria-label="编辑模式">
        <button
          type="button"
          :class="{ active: reading }"
          :aria-pressed="reading"
          title="阅读模式，单击打开链接"
          @mousedown.left.prevent
          @click="setMode('inline', true)"
        >
          阅读
        </button>
        <button
          type="button"
          :class="{ active: !reading && mode === 'inline' }"
          :aria-pressed="!reading && mode === 'inline'"
          title="行内渲染（Ctrl+/ 切换）"
          @mousedown.left.prevent
          @click="setMode('inline')"
        >
          行内
        </button>
        <button
          type="button"
          :class="{ active: mode === 'source' }"
          :aria-pressed="mode === 'source'"
          title="显示 Markdown 源码（Ctrl+/ 切换）"
          @mousedown.left.prevent
          @click="setMode('source')"
        >
          源码
        </button>
      </div>
      <template v-if="!reading">
        <ParagraphStyleSelect
          :current="editor?.paragraphStyle"
          :disabled="
            !session.path ||
            session.loading ||
            session.exitLocked ||
            session.moveLocked ||
            tabEditingLocked
          "
          @choose="editor?.setParagraphStyle($event)"
        />
        <span class="toolbar-divider" aria-hidden="true" />
        <ActionMenu
          :key="'insert:' + editorDocumentKey"
          label="插入"
          align="start"
          :disabled="
            !session.path ||
            session.loading ||
            session.exitLocked ||
            session.moveLocked ||
            tabEditingLocked
          "
        >
          <button
            type="button"
            role="menuitem"
            :disabled="!linkPicker"
            @click="editor?.insertLinkFromToolbar()"
          >
            插入链接<kbd aria-hidden="true">{{
              getEditorFormatShortcut("link", app.editorFormatShortcuts)
            }}</kbd>
          </button>
          <button
            type="button"
            role="menuitem"
            title="插入表格或调整当前表格尺寸"
            @click="editor?.insertTableFromToolbar()"
          >
            插入表格<kbd aria-hidden="true">{{
              getEditorFormatShortcut("table", app.editorFormatShortcuts)
            }}</kbd>
          </button>
          <hr />
          <button type="button" role="menuitem" :disabled="pickingImage" @click="pickLocalImages">
            插入图片<kbd aria-hidden="true">Ctrl+Shift+I</kbd>
          </button>
          <button
            type="button"
            role="menuitem"
            :disabled="!workspace.selectedPath"
            @click="insertClipboardImage"
          >
            粘贴图片
          </button>
        </ActionMenu>
      </template>
      <ActionMenu
        label="视图"
        align="start"
        :active="outlineOpen || referenceOpen || writingView.focus || writingView.typewriter"
        :disabled="session.exitLocked || session.loading || tabEditingLocked"
      >
        <button
          type="button"
          role="menuitemcheckbox"
          :aria-checked="!!outlineOpen"
          :disabled="!session.path"
          @click="emit('toggle-outline')"
        >
          文档大纲<kbd aria-hidden="true">Ctrl+Shift+1</kbd>
        </button>
        <button
          type="button"
          role="menuitemcheckbox"
          :aria-checked="referenceOpen"
          @click="toggleReference"
        >
          对照阅读<kbd aria-hidden="true">{{ referenceSplitShortcut }}</kbd>
        </button>
        <hr />
        <button
          type="button"
          role="menuitemcheckbox"
          :aria-checked="writingView.focus"
          :disabled="!session.path"
          @click="toggleWritingView('focus')"
        >
          专注模式<kbd aria-hidden="true">F8</kbd>
        </button>
        <button
          type="button"
          role="menuitemcheckbox"
          :aria-checked="writingView.typewriter"
          :disabled="!session.path"
          @click="toggleWritingView('typewriter')"
        >
          打字机模式<kbd aria-hidden="true">F9</kbd>
        </button>
        <hr />
        <button
          type="button"
          role="menuitemcheckbox"
          :aria-checked="immersive"
          @click="toggleImmersive"
        >
          沉浸模式<kbd aria-hidden="true">F7</kbd>
        </button>
        <button type="button" role="menuitem" @click="choosingWidth = true">
          正文宽度…<kbd>{{ width ? width + " px" : "铺满" }}</kbd>
        </button>
      </ActionMenu>
      <ActionMenu
        label="更多"
        icon-only
        :disabled="!session.path || session.loading || session.exitLocked || tabEditingLocked"
      >
        <button type="button" role="menuitem" @click="editor?.showCommandPalette(true)">
          编辑命令<kbd aria-hidden="true">Ctrl+Shift+P</kbd>
        </button>
        <button type="button" role="menuitem" @click="editor?.showHelp()">
          编辑帮助<kbd aria-hidden="true">F1</kbd>
        </button>
      </ActionMenu>
    </div>

    <div
      v-if="
        session.conflict ||
        session.recoveryDraft ||
        (session.saveState === 'error' && session.saveError)
      "
      class="editor-notices"
    >
      <div v-if="session.conflict" class="banner danger">
        <AppIcon name="alert" />
        <div class="banner-text">
          <strong>
            {{
              session.conflict.reason === "deleted"
                ? "文件已在 QuickNote 外部被删除"
                : "笔记已被其他程序修改"
            }}
          </strong>
          <span>
            {{
              session.conflict.reason === "deleted"
                ? "本地缓冲区仍保留，可另存为副本，不会自动重建原文件。"
                : "自动保存已暂停，QuickNote 不会覆盖磁盘上的新内容。"
            }}
          </span>
        </div>
        <div class="banner-actions">
          <button
            v-if="session.conflict.reason === 'modified'"
            class="btn"
            type="button"
            @click="useDiskVersion"
          >
            载入磁盘版本
          </button>
          <button class="btn btn-primary" type="button" @click="saveAsCopy">另存为副本</button>
        </div>
      </div>

      <RecoveryReview
        v-if="session.recoveryDraft && draftAction"
        :draft="session.recoveryDraft"
        :removing="draftAction === 'remove'"
        @close="draftAction = null"
      />
      <div v-if="session.recoveryDraft" class="banner warning">
        <AppIcon name="clock" />
        <div class="banner-text">
          <strong>检测到未保存的恢复草稿</strong>
          <span>
            保存于
            {{ new Date(session.recoveryDraft.savedAt).toLocaleString("zh-CN") }}。{{
              session.recoveryDraft.baseRevision !== session.baseRevision
                ? "原文版本已变化，建议另存副本。"
                : "请核对后再恢复，继续编辑会保留原草稿。"
            }}
          </span>
        </div>
        <div class="banner-actions">
          <button class="btn" type="button" @click="draftAction = 'remove'">丢弃</button>
          <button class="btn btn-primary" type="button" @click="draftAction = 'review'">
            恢复草稿
          </button>
        </div>
      </div>

      <div v-if="session.saveState === 'error' && session.saveError" class="banner danger">
        <AppIcon name="alert" />
        <div class="banner-text">
          <strong>保存失败，编辑器缓冲区已保留</strong>
          <span>{{ session.saveError.message }}（{{ session.saveError.code }}）</span>
        </div>
        <div class="banner-actions">
          <button class="btn" type="button" :disabled="savingMarkdownCopy" @click="saveNow">
            重试保存
          </button>
          <button
            class="btn btn-primary"
            type="button"
            :disabled="savingMarkdownCopy"
            @click="rescueMarkdownCopy"
          >
            另存为…
          </button>
        </div>
      </div>
    </div>
    <ReferenceSplit
      class="editor-body"
      :open="referenceOpen"
      :document="referenceDocument"
      :choices="referenceChoices"
      :selected="referencePath"
      :fragment="referenceFragment"
      :loading="referenceLoading"
      :error="referenceError"
      @choose="selectReference"
      @refresh="refreshReference"
      @open-link="openReferenceLink"
      @close="closeReference"
    >
      <div v-if="!workspace.configured" class="editor-empty">
        <h3>还没有选择笔记根目录</h3>
        <p class="muted">请先选择本地文件夹。</p>
      </div>
      <div v-else-if="!workspace.selectedPath" class="editor-empty">
        <template v-if="!workspace.notesLoading && !workspace.notes.length && !workspace.error">
          <h3>文件夹已就绪</h3>
          <p class="muted">先写一篇笔记，内容会自动保存为 Markdown 文件。</p>
          <button
            type="button"
            class="btn btn-primary"
            :disabled="session.exitLocked"
            @click="emit('first-note')"
          >
            新建第一篇笔记
          </button>
        </template>
        <h3 v-else>开始记录</h3>
        <p v-if="workspace.notes.length || workspace.error" class="muted">
          从左侧打开笔记，按 Ctrl+P 快速查找，或新建一篇 Markdown 笔记。
        </p>
      </div>
      <div v-else-if="session.loading" class="editor-empty">正在读取笔记…</div>
      <div v-else-if="!session.path" class="editor-empty">
        <h3>无法读取这篇笔记</h3>
        <p class="muted">
          {{ session.saveError?.message ?? workspace.error?.message ?? "未知错误" }}
        </p>
      </div>
      <div v-else class="editor-host-wrap" @keydown.capture="onEditorKeydown">
        <MarkdownEditor
          ref="editor"
          :key="editorDocumentKey"
          :model-value="session.content"
          :commands="commands"
          :note-path="session.path"
          :workspace-id="session.workspaceId"
          :document-key="editorDocumentKey"
          :track-outline="trackOutline"
          track-paragraph-style
          track-statistics
          track-navigation
          :mode="mode"
          :reading="reading"
          :navigation-locked="!canNavigateReading || session.moveLocked"
          :writing-view="writingView"
          :initial-position="initialPosition"
          :paste-image="pasteImageMarkdown"
          :pick-local-images="pickLocalImages"
          enable-link-picker
          :link-picker="linkPicker"
          :read-only="
            reading ||
            session.exitLocked ||
            session.moveLocked ||
            tabEditingLocked ||
            saveAsSnapshot !== null ||
            pendingLinkTarget !== null ||
            pendingOutboundLink !== null
          "
          height="100%"
          @update:model-value="session.updateContent"
          @open-link="openLink"
          @anchor-navigated="recordAnchorNavigation"
          @outline-position="reportOutlinePosition"
          @statistics="(snapshot, key) => emit('statistics', snapshot, key)"
          @remember-position="rememberPosition"
        />
      </div>
    </ReferenceSplit>
    <CreateLinkedNoteDialog
      v-if="pendingLinkTarget"
      :relative-path="pendingLinkTarget.preview.relativePath"
      :busy="creatingLinkTarget"
      :error="linkTargetError"
      @close="closeLinkTarget"
      @confirm="confirmLinkTarget"
    />
    <CreateLinkedNoteDialog
      v-if="pendingOutboundLink"
      :relative-path="pendingOutboundLink.preview.path"
      :outbound-workspace-name="pendingOutboundLink.preview.workspaceName"
      :busy="openingOutboundLink || session.exitLocked"
      :error="linkTargetError"
      @close="closeOutboundLink"
      @confirm="confirmOutboundLink"
    />
    <NoteSaveAsDialog
      v-if="saveAsSnapshot"
      :initial-title="saveAsTitle"
      :initial-folder="saveAsParent"
      :folders="saveAsFolders"
      :busy="savingDuplicate"
      :locked="session.exitLocked"
      :error="saveAsError"
      @save="confirmSaveAs"
      @close="closeSaveAs"
    />
    <DropAttachments
      :note-path="session.path"
      :workspace-id="session.workspaceId"
      :workspace-root="session.workspaceRoot"
      :available="canInsertFile"
      :capture="(point) => editor?.prepareInsertion(point) ?? null"
    />
    <DocumentExportDialog
      v-if="exportSnapshot"
      :note="exportSnapshot.note"
      :repeat="exportSnapshot.action === 'repeat'"
      :print="exportSnapshot.action === 'print'"
      :locked="session.exitLocked"
      @close="closeDocumentExport"
    />
  </section>
</template>

<style scoped>
.editor-pane {
  container: editor-pane / inline-size;
  display: flex;
  min-width: 0;
  min-height: 0;
  flex-direction: column;
  background: var(--color-surface);
}

.editor-pane.immersive > .editor-toolbar,
.editor-pane.immersive :deep(.doc-tab-strip) {
  display: none;
}

.document-location {
  max-width: min(280px, 70vw);
  padding: 6px 10px;
  overflow-wrap: anywhere;
  color: var(--color-text-muted);
  font-size: 12px;
}
.save-action {
  flex-shrink: 0;
  width: 28px;
  height: 28px;
}
.editor-toolbar {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  gap: 5px;
  padding: 6px 12px;
  border-bottom: 1px solid var(--color-border);
  background: var(--color-surface);
  white-space: nowrap;
  overflow-x: auto;
  scrollbar-width: thin;
}
.editor-toolbar > * {
  flex-shrink: 0;
}

.reading-navigation {
  display: flex;
  gap: 2px;
}

.reading-navigation .icon-btn {
  width: 27px;
  height: 27px;
}

.mode-switch {
  display: inline-flex;
  padding: 2px;
  border: 1px solid var(--color-border);
  border-radius: 999px;
  background: var(--color-surface);
}

.mode-switch button {
  padding: 3px 12px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--color-text-muted);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
}

.mode-switch button.active {
  background: var(--color-accent);
  color: var(--color-on-accent);
}

.toolbar-divider {
  width: 1px;
  height: 18px;
  margin: 0 4px;
  background: var(--color-border);
}

@container editor-pane (max-width: 550px) {
  .editor-toolbar {
    gap: 2px;
    padding-inline: 6px;
  }
  .toolbar-divider {
    display: none;
  }
  .reading-navigation .icon-btn {
    width: 22px;
    padding: 0;
  }
  .mode-switch button {
    padding-inline: 7px;
  }
  .editor-toolbar :deep(.action-menu-trigger) {
    gap: 2px;
    padding-inline: 5px;
  }
  .editor-toolbar :deep(.paragraph-style) {
    flex: 0 1 auto;
    min-width: 0;
    padding-inline: 5px;
  }
  .editor-toolbar :deep(.paragraph-style span) {
    overflow: hidden;
    text-overflow: ellipsis;
  }
}

@container editor-pane (max-width: 410px) {
  .editor-toolbar :deep(.action-menu-trigger .menu-caret) {
    display: none;
  }
  .editor-toolbar :deep(.action-menu-trigger.icon-only) {
    width: 24px;
  }
  .mode-switch button {
    padding-inline: 4px;
  }
  .reading-navigation:has(button:disabled + button:disabled) {
    display: none;
  }
}

.editor-notices {
  flex: 0 0 auto;
  max-height: 40vh;
  overflow: auto;
  overscroll-behavior: contain;
}
.banner {
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
  padding: 8px var(--space-5);
  border-bottom: 1px solid var(--color-border);
  font-size: 12px;
}

.banner :deep(svg) {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  margin-top: 2px;
}

.banner.danger {
  border-bottom-color: var(--color-danger-border);
  background: var(--color-danger-soft);
  color: var(--color-danger);
}

.banner.warning {
  background: color-mix(in srgb, var(--color-warning) 10%, var(--color-surface));
  color: var(--color-warning);
}

.banner-text {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  gap: 2px;
}

.banner-text strong {
  font-size: 12px;
}

.banner-text span {
  color: var(--color-text-muted);
  line-height: 1.5;
}

.banner-actions {
  display: flex;
  flex-shrink: 0;
  gap: var(--space-2);
}

@media (max-height: 410px) {
  .editor-pane:has(.editor-notices) > .editor-toolbar {
    display: none;
  }
  .editor-notices {
    max-height: clamp(40px, 100vh - 198px, 100px);
  }
  .banner {
    padding: 4px 6px;
    gap: 4px;
  }
  .banner-actions {
    gap: 4px;
  }
  .banner-actions .btn {
    padding: 4px 6px;
    min-height: 28px;
    font-size: 12px;
  }
  .banner-text {
    overflow-wrap: anywhere;
  }
  .banner-text strong {
    line-height: 1.3;
  }
}
.editor-body {
  min-height: 0;
  flex: 1;
}

.editor-host-wrap {
  min-height: 0;
  flex: 1;
}

.editor-empty {
  margin: auto;
  max-width: 420px;
  padding: var(--space-6);
  text-align: center;
}

.editor-empty h3 {
  margin: 0 0 var(--space-2);
  font-size: 16px;
}

.editor-empty p {
  margin: 0 0 var(--space-2);
  line-height: 1.7;
}

.small {
  font-size: 12px;
}
</style>

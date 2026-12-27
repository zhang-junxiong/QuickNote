<script setup lang="ts">
import ParagraphStyleSelect from "@/features/editor/ParagraphStyleSelect.vue";
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  shallowRef,
  watch,
} from "vue";
import { useRoute } from "vue-router";
import ActionMenu from "@/components/ui/ActionMenu.vue";
import AppIcon from "@/components/ui/AppIcon.vue";
import BaseDialog from "@/components/ui/BaseDialog.vue";
import MarkdownEditor from "@/features/editor/MarkdownEditor.vue";
import WritingLayoutControls from "@/features/editor/WritingLayoutControls.vue";
import { useWritingLayout } from "@/features/editor/writing-layout";
import ReferenceSplit from "@/features/editor/ReferenceSplit.vue";
import type { ReferenceDocument } from "@/features/editor/reference-document";
import {
  isReferenceSplitShortcut,
  referenceSplitShortcut,
} from "@/features/editor/reference-split-shortcut";
import type {
  DeferredInsertion,
  EditorHeadingNavigation,
  EditorNavigationPosition,
  EditorRenderMode,
} from "@/features/editor/editor-adapter";
import type { LinkPickerCatalog } from "@/features/editor/link-picker-target";
import { useLocalImagePicker } from "@/features/editor/local-image-picker";
import {
  isExternalAttachmentLink,
  isExternalMarkdownLink,
  isSafeExternalUrl,
} from "@/features/editor/markdown/link-utils";
import { flushActiveTableEdit } from "@/features/editor/markdown/table-widget";
import {
  appendReadingEntry,
  completeReadingTraversal,
  createReadingHistory,
  discardReadingEntry,
  peekReadingEntry,
  recordReadingOrigin,
  type NoteNavigationDirection,
} from "@/features/editor/note-navigation";
import { createReadingPoints } from "@/features/editor/reading-points";
import { handleLocalImageShortcut } from "@/features/editor/use-editor-assets";
import DocumentExportDialog from "@/features/export/LazyDocumentExportDialog.vue";
import type { ExportNoteSnapshot } from "@/features/export/export-note";
import {
  documentPrintShortcut,
  isDocumentPrintShortcut,
  type DocumentOutputAction,
} from "@/features/export/print-shortcut";
import DocumentOutline from "@/features/notes/DocumentOutline.vue";
import QuickOpenDialog from "@/features/notes/QuickOpenDialog.vue";
import {
  describeDocumentHeadings,
  documentHeadingAt,
  documentHeadings,
  type QuickOpenHeading,
} from "@/features/notes/document-outline";
import { invokeCommand, normalizeApiError } from "@/services/ipc";
import { externalService } from "@/services/open-files.service";
import { SerialSaveQueue } from "@/services/save-queue";
import { systemService } from "@/services/system.service";
import { listenForWindowQuit, windowQuitGeneration } from "@/services/window-quit";
import { workspaceService } from "@/services/workspace.service";
import { useAppStore } from "@/stores/app";
import { getEditorFormatShortcut } from "@/features/editor/format-shortcuts";
import { useToastStore } from "@/stores/toast";
import type {
  ExternalReadingAction,
  ImportPreview,
  ReadingTarget,
  WorkspaceRecord,
} from "@/types/api";

const route = useRoute();
const toast = useToastStore();
const app = useAppStore();

const documentId = computed(() => (typeof route.query.id === "string" ? route.query.id : ""));
const path = ref("");
const name = ref("");
const content = ref("");
const revision = ref("");
const loading = ref(true);
const saveResult = shallowRef<Promise<boolean> | null>(null);
const savingMarkdownCopy = ref(false);
const saveFailure = ref("");
const saving = computed(() => saveResult.value !== null);
const mode = ref<EditorRenderMode>("inline");
const reading = ref(true);
const quitLocked = computed(() => windowQuitGeneration.value !== null);
const dirty = computed(() => content.value !== persisted.value);
const persisted = ref("");

/** 导入目标工作区：外部窗口自己也必须能选择目标库。 */
const workspaces = ref<WorkspaceRecord[]>([]);
const importTargetId = ref<string | null>(null);
const importParent = ref("");
const importFolders = ref<string[]>([]);
const choosingImport = ref(false);
const importButton = ref<HTMLButtonElement | null>(null);
const workspacePicker = ref<HTMLSelectElement | null>(null);
const previewCancel = ref<HTMLButtonElement | null>(null);
const foldersLoading = ref(false);
const importing = ref(false);
/** 提交前预览：目标目录、重名处理与附件变化；取消时不写入任何文件。 */
const importPreview = ref<ImportPreview | null>(null);

/** 关闭保护：有未保存内容时先让用户决定，绝不静默丢弃。 */
const closePromptOpen = ref(false);
const closing = ref(false);
const editor = ref<InstanceType<typeof MarkdownEditor> | null>(null);
const referenceOpen = ref(false);
const referenceDocument = computed<ReferenceDocument | null>(() => {
  const id = documentId.value;
  if (!referenceOpen.value || !id || !path.value || loading.value) return null;
  return {
    key: id,
    title: name.value.replace(/\.(?:markdown|md)$/i, "") || name.value,
    markdown: content.value,
    notePath: path.value,
    includeHeadingNumbers: app.editorHeadingNumbering === true,
    async readImage(source) {
      if (id !== documentId.value || !referenceOpen.value || disposed) return null;
      return invokeCommand<string>("external_document_export_image", { id, source });
    },
  };
});
watch(documentId, () => (referenceOpen.value = false), { flush: "sync" });
const outline = ref<InstanceType<typeof DocumentOutline> | null>(null);
const outlineOpen = ref(false);
const outlineOffset = ref<number | null>(null);
const outlineMode = ref<"tree" | "flat">("tree");
const outlineFolds = reactive(new Map<string, Set<string>>());
const outlineSource = computed(() => content.value.replace(/\r\n?/g, "\n"));
const headings = computed(() => (outlineOpen.value ? documentHeadings(outlineSource.value) : []));
const quickHeadingSearch = shallowRef<{
  navigation: EditorHeadingNavigation;
  focus: HTMLElement | null;
} | null>(null);
const quickOpenHeadings = computed(() => {
  const search = quickHeadingSearch.value;
  return search ? describeDocumentHeadings(documentHeadings(search.navigation.markdown)) : [];
});
const activeHeading = computed(() =>
  outlineOffset.value === null
    ? null
    : (documentHeadingAt(headings.value, outlineOffset.value)?.position ?? null),
);
type ReadingEntry =
  { kind: "local"; position: EditorNavigationPosition } | { kind: "window"; target: ReadingTarget };

const readingHistory = shallowRef(createReadingHistory<ReadingEntry>());
const readingPoints = createReadingPoints<EditorNavigationPosition>();
const movingReading = ref(false);
const externalLinks: LinkPickerCatalog = {
  notes: [],
  async pickAttachment() {
    const id = documentId.value;
    if (!id || quitLocked.value) return null;
    const selection = await externalService.pickAttachment(id);
    return !disposed && id === documentId.value && !quitLocked.value ? selection : null;
  },
};
const exportSnapshot = shallowRef<{
  note: ExportNoteSnapshot;
  action: DocumentOutputAction;
} | null>(null);
const canOpenDocumentDialog = computed(
  () =>
    !!documentId.value &&
    !!name.value &&
    !loading.value &&
    !saving.value &&
    !savingMarkdownCopy.value &&
    !choosingImport.value &&
    !importing.value &&
    !importPreview.value &&
    !quitLocked.value &&
    !closing.value &&
    !closePromptOpen.value &&
    !exportSnapshot.value,
);
type DroppedImage = { ticket: string; x: number; y: number };
type ImageRequest = "clipboard" | { ticket: string; insertion: DeferredInsertion };

const { pickingImage, insertLocalImages } = useLocalImagePicker<ImageRequest>({
  capture(request) {
    const target = editor.value;
    const id = documentId.value;
    const originalPath = path.value;
    const renderMode = mode.value;
    if (reading.value || !canOpenDocumentDialog.value || !target || !id || !originalPath)
      return null;
    return {
      insertion:
        typeof request === "object"
          ? request.insertion
          : flushActiveTableEdit()
            ? target.prepareInsertion()
            : null,
      current: () =>
        !disposed &&
        canOpenDocumentDialog.value &&
        editor.value === target &&
        documentId.value === id &&
        path.value === originalPath &&
        mode.value === renderMode,
      pick: () => {
        if (typeof request === "object") return Promise.resolve(request.ticket);
        if (request === "clipboard") return externalService.preparePastedImage(id);
        return externalService.pickImages(id);
      },
      finish: (ticket, action) => externalService.finishImagePick(id, ticket, action),
    };
  },
});
const canUseEditorActions = computed(() => canOpenDocumentDialog.value && !pickingImage.value);
const { width, immersive, choosingWidth, pageStyle, saveWidth, toggleImmersive } = useWritingLayout(
  () => canUseEditorActions.value,
  () => editor.value?.captureMarkdown() !== null && flushActiveTableEdit(),
);
const canApplyAnchor = computed(
  () =>
    !!editor.value &&
    !editor.value.hasEditingOverlay &&
    !!name.value &&
    !loading.value &&
    !movingReading.value &&
    !quickHeadingSearch.value &&
    !pickingImage.value &&
    !quitLocked.value &&
    !choosingImport.value &&
    !importPreview.value &&
    !exportSnapshot.value &&
    !closePromptOpen.value &&
    !closing.value,
);
const canNavigateReading = computed(() => canUseEditorActions.value && canApplyAnchor.value);

let unlistenClose: (() => void) | null = null;
let unlistenQuit: (() => void) | null = null;
let unlistenAnchor: (() => void) | null = null;
let unlistenDrop: (() => void) | null = null;
let disposed = false;
let anchorRequested = false;
let readingAnchor = false;
let restoringHeadingFocus = false;
let pendingAnchor: string | null = null;
let pendingReadingActions: ExternalReadingAction[] = [];

watch(documentId, () => {
  readingHistory.value = createReadingHistory();
  readingPoints.clear();
  quickHeadingSearch.value = null;
  pendingAnchor = null;
  pendingReadingActions = [];
  outlineOpen.value = false;
  outlineOffset.value = null;
  outlineFolds.clear();
});

function recordNavigation(origin: EditorNavigationPosition, key: string) {
  if (!disposed && !quitLocked.value && key === documentId.value) {
    readingHistory.value = recordReadingOrigin(readingHistory.value, {
      kind: "local",
      position: origin,
    });
  }
}

function availableReadingEntry(direction: NoteNavigationDirection) {
  return canNavigateReading.value ? peekReadingEntry(readingHistory.value, direction) : undefined;
}

async function traverseReading(direction: NoteNavigationDirection) {
  const destination = availableReadingEntry(direction);
  const target = editor.value;
  const id = documentId.value;
  if (!destination || !target || !id || editorMenuOpen()) return;
  const history = readingHistory.value;
  const origin = target.captureNavigationPosition();
  if (!origin) {
    toast.info("请完成当前输入后再跳转");
    return;
  }
  if (destination.kind === "local") {
    if (target.restoreNavigationPosition(destination.position)) {
      readingHistory.value = completeReadingTraversal(history, direction, destination, {
        kind: "local",
        position: origin,
      });
    }
    return;
  }
  const point = readingPoints.remember(origin);
  movingReading.value = true;
  try {
    const accepted = await externalService.traverseReading(
      id,
      destination.target,
      point,
      direction,
    );
    if (!accepted) readingPoints.forget(point);
    if (disposed || id !== documentId.value) return;
    readingHistory.value = discardReadingEntry(readingHistory.value, direction, destination);
    if (!accepted) toast.info("这条阅读记录对应的窗口已关闭");
  } catch (error) {
    readingPoints.forget(point);
    if (!disposed) toast.error(`无法打开阅读位置：${normalizeApiError(error).message}`);
  } finally {
    movingReading.value = false;
  }
}

function reportOutlinePosition(position: number, key: string) {
  if (key === documentId.value) outlineOffset.value = position;
}

async function toggleOutline() {
  const target = editor.value;
  if (!target || !canNavigateReading.value || editorMenuOpen()) return;
  const origin = target.captureNavigationPosition();
  if (!origin) return;
  outlineOpen.value = !outlineOpen.value;
  await nextTick();
  if (disposed || editor.value !== target || !canNavigateReading.value || editorMenuOpen()) return;
  if (outlineOpen.value) outline.value?.focusFilter();
  else target.restoreNavigationPosition(origin);
}

function jumpToHeading(index: number) {
  if (!canNavigateReading.value || editorMenuOpen()) return;
  const heading = headings.value[index];
  if (!heading) return;
  const source = outlineSource.value;
  const navigation = editor.value?.prepareHeadingNavigation();
  const destination =
    navigation &&
    (navigation.markdown === source ? heading : documentHeadings(navigation.markdown)[index]);
  if (
    !navigation ||
    destination?.text !== heading.text ||
    destination.level !== heading.level ||
    !navigation.jump(destination.position)
  ) {
    toast.info("请完成当前输入，再选择要跳转的标题");
  }
}

function openQuickHeadingSearch() {
  if (!canNavigateReading.value || editorMenuOpen()) return;
  const active = document.activeElement;
  const navigation = editor.value?.prepareHeadingNavigation();
  if (!navigation) return;
  quickHeadingSearch.value = { navigation, focus: active instanceof HTMLElement ? active : null };
}

async function closeQuickHeadingSearch() {
  const search = quickHeadingSearch.value;
  if (!search) return;
  const id = documentId.value;
  restoringHeadingFocus = true;
  quickHeadingSearch.value = null;
  try {
    await nextTick();
    if (disposed || id !== documentId.value || !canNavigateReading.value) return;
    if (!search.navigation.restoreFocus() && search.focus?.isConnected) {
      search.focus.focus({ preventScroll: true });
    }
  } finally {
    restoringHeadingFocus = false;
    finishAnchorInput();
  }
}

function selectQuickHeading(heading: QuickOpenHeading) {
  const search = quickHeadingSearch.value;
  if (!search || !canUseEditorActions.value || movingReading.value) return;
  if (!search.navigation.jump(heading.position)) {
    toast.info("当前文档已变化，请重新打开标题定位");
    void closeQuickHeadingSearch();
    return;
  }
  quickHeadingSearch.value = null;
}

async function openLinkedDocument(id: string, href: string, origin?: EditorNavigationPosition) {
  if (!canNavigateReading.value) return;
  const position = origin ?? editor.value?.captureNavigationPosition();
  if (!position) {
    toast.info("请完成当前输入后再跳转");
    return;
  }
  const point = readingPoints.remember(position);
  movingReading.value = true;
  try {
    const destination = await externalService.openLink(id, href, point);
    if (
      !disposed &&
      id === documentId.value &&
      (destination.kind === "workspace" || destination.id !== id)
    ) {
      readingHistory.value = { ...readingHistory.value, forward: [] };
    }
  } catch (error) {
    readingPoints.forget(point);
    throw error;
  } finally {
    movingReading.value = false;
  }
}

async function openLink(url: string, origin?: EditorNavigationPosition) {
  if (quitLocked.value) return;
  const id = documentId.value;
  try {
    if (isSafeExternalUrl(url)) await systemService.openUrl(url);
    else if (id && isExternalAttachmentLink(path.value, url)) {
      await externalService.openAttachment(id, url);
    } else if (id && isExternalMarkdownLink(path.value, url)) {
      await openLinkedDocument(id, url, origin);
    } else {
      toast.error("请使用相对 Markdown 路径，或链接当前文档目录内支持的附件");
    }
  } catch (error) {
    toast.error(`无法打开链接：${normalizeApiError(error).message}`);
  }
}

function applyReadingAction(
  action: ExternalReadingAction,
  id: string,
  current: NonNullable<typeof editor.value>,
) {
  if (action.kind === "link") {
    if (action.origin.kind === "external" && action.origin.id === id) {
      const position = readingPoints.take(action.origin.point);
      if (action.fragment !== null && current.jumpToAnchor(action.fragment) && position) {
        recordNavigation(position, id);
      }
      return;
    }
    if (action.fragment !== null) current.jumpToAnchor(action.fragment);
    readingHistory.value = recordReadingOrigin(readingHistory.value, {
      kind: "window",
      target: action.origin,
    });
    return;
  }
  const position = readingPoints.take(action.point);
  if (!position || !current.restoreNavigationPosition(position)) {
    toast.info("原阅读位置已过期，已回到该文档的当前窗口");
  }
  const opposite = action.direction === "back" ? "forward" : "back";
  readingHistory.value = appendReadingEntry(readingHistory.value, opposite, {
    kind: "window",
    target: action.origin,
  });
}

async function receiveAnchor() {
  anchorRequested = true;
  const id = documentId.value;
  const ready = () =>
    canApplyAnchor.value && !restoringHeadingFocus && !editorMenuOpen() && !disposed;
  if (readingAnchor || !id || !ready()) return;
  readingAnchor = true;
  let inputBlocked = false;
  try {
    while (ready() && id === documentId.value) {
      if (pendingAnchor !== null || pendingReadingActions.length) {
        const current = editor.value;
        if (!current || current.captureMarkdown() === null || !flushActiveTableEdit()) {
          inputBlocked = true;
          break;
        }
        if (pendingAnchor !== null) {
          const anchor = pendingAnchor;
          pendingAnchor = null;
          current.jumpToAnchor(anchor);
        }
        const action = pendingReadingActions.shift();
        if (action) applyReadingAction(action, id, current);
        continue;
      }
      if (!anchorRequested) break;
      anchorRequested = false;
      const actions = await externalService.takeReadingActions(id);
      if (disposed || id !== documentId.value) break;
      pendingReadingActions = actions;
      const anchor = await externalService.takeAnchor(id);
      if (!disposed && id === documentId.value && anchor !== null) pendingAnchor = anchor;
    }
  } catch (error) {
    if (!disposed) toast.error(`无法跳转章节：${normalizeApiError(error).message}`);
  } finally {
    readingAnchor = false;
    if (!inputBlocked && anchorRequested && ready()) void receiveAnchor();
  }
}

function finishAnchorInput() {
  if (anchorRequested || pendingAnchor !== null || pendingReadingActions.length)
    void receiveAnchor();
}

function onNativeDialogClose(event: Event) {
  if (!(event.target instanceof HTMLDialogElement) || !event.target.matches(".qn-table-insert")) {
    return;
  }
  if (!anchorRequested && pendingAnchor === null && !pendingReadingActions.length) return;
  // Let the table dialog finish restoring its cell after the replacement table renders.
  requestAnimationFrame(() => {
    requestAnimationFrame(() => requestAnimationFrame(finishAnchorInput));
  });
}

watch(
  canApplyAnchor,
  (available) => {
    if (available) void receiveAnchor();
  },
  { flush: "post" },
);

function onKeydown(event: KeyboardEvent) {
  if (event.key === "Escape" && importPreview.value && !importing.value && !event.isComposing) {
    event.preventDefault();
    cancelImport();
    return;
  }
  if (isDocumentPrintShortcut(event)) {
    if (!canUseEditorActions.value || editorMenuOpen()) return;
    event.preventDefault();
    if (!event.repeat) openDocumentExport("print");
    return;
  }
  if (
    !quitLocked.value &&
    !pickingImage.value &&
    !exportSnapshot.value &&
    !editorMenuOpen() &&
    !event.defaultPrevented &&
    !event.isComposing &&
    event.keyCode !== 229 &&
    !event.altKey &&
    (event.ctrlKey || event.metaKey)
  ) {
    const key = event.key.toLowerCase();
    if (event.shiftKey && key === "e") {
      event.preventDefault();
      if (!event.repeat) openDocumentExport("repeat");
    } else if (event.shiftKey && key === "s") {
      event.preventDefault();
      if (!event.repeat) void saveMarkdownCopy();
    } else if (!event.shiftKey && key === "s") {
      event.preventDefault();
      if (!event.repeat) void save();
    }
  }
}

function onReferenceShortcut(event: KeyboardEvent) {
  if (!isReferenceSplitShortcut(event) || !path.value || editorMenuOpen()) return;
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat) toggleReference();
}

function pickLocalImages() {
  void insertLocalImages();
}

function pasteClipboardImage() {
  void insertLocalImages("clipboard");
}

async function insertDroppedImage({ ticket, x, y }: DroppedImage) {
  const id = documentId.value;
  if (!id) return;
  const scale = window.devicePixelRatio;
  const insertion =
    canOpenDocumentDialog.value && !pickingImage.value && !disposed
      ? editor.value?.prepareInsertion({ x: x / scale, y: y / scale })
      : null;
  if (insertion) {
    await insertLocalImages({ ticket, insertion });
  } else {
    // The ticket belongs to this window. No import occurs if the drop missed the editor.
    await externalService.finishImagePick(id, ticket, "discard").catch(() => undefined);
  }
}

function onImageShortcut(event: KeyboardEvent) {
  handleLocalImageShortcut(event, () => {
    if (!reading.value && !editorMenuOpen()) pickLocalImages();
  });
}

function editorMenuOpen() {
  return Boolean(
    document.querySelector('[role="dialog"][aria-modal="true"], dialog[open], [role="menu"]'),
  );
}

const windowCommands = [
  { id: "external.saveCopy", label: "另存为 Markdown 副本", run: () => void saveMarkdownCopy() },
  { id: "external.export", label: "导出当前文档", run: () => openDocumentExport() },
  { id: "external.print", label: "打印当前文档", run: () => openDocumentExport("print") },
  { id: "external.reading", label: "切换阅读与编辑", run: () => setMode("inline", !reading.value) },
  { id: "external.immerse", label: "切换沉浸模式", shortcut: "F7", run: () => toggleImmersive() },
  {
    id: "external.outline",
    label: "切换文档大纲",
    shortcut: "Ctrl+Shift+1",
    run: () => void toggleOutline(),
  },
  { id: "external.heading", label: "定位标题", shortcut: "Ctrl+P", run: openQuickHeadingSearch },
  { id: "external.compare", label: "对照阅读", run: toggleReference },
];
function onNavigationShortcut(event: KeyboardEvent) {
  if (
    event.shiftKey &&
    (event.ctrlKey || event.metaKey) &&
    !event.altKey &&
    !event.isComposing &&
    !event.defaultPrevented &&
    event.keyCode !== 229 &&
    event.key.toLowerCase() === "p" &&
    !editorMenuOpen() &&
    canUseEditorActions.value
  ) {
    event.preventDefault();
    if (!event.repeat) editor.value?.showCommandPalette(true);
    return;
  }
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
  const mod = (event.ctrlKey || event.metaKey) && !event.altKey;
  if (mod && !event.shiftKey && event.key.toLowerCase() === "p") {
    if (quickHeadingSearch.value) {
      // The search field handles closing after checking its composition state.
      event.preventDefault();
      return;
    }
    if (!canNavigateReading.value || editorMenuOpen()) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) openQuickHeadingSearch();
    return;
  }
  const toggle = mod && event.shiftKey && (event.code === "Digit1" || event.key === "1");
  const reading =
    event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey &&
    (event.key === "ArrowLeft" || event.key === "ArrowRight");
  if ((!toggle && !reading) || !canNavigateReading.value || editorMenuOpen()) return;
  const direction = event.key === "ArrowLeft" ? "back" : "forward";
  const control =
    event.target instanceof Element && event.target.closest("input, textarea, select");
  if (
    reading &&
    control &&
    (!control.matches(".external-editor textarea.cm-table-cell") ||
      !availableReadingEntry(direction))
  ) {
    return;
  }
  event.preventDefault();
  event.stopPropagation();
  if (event.repeat) return;
  if (toggle) void toggleOutline();
  else void traverseReading(direction);
}

function rememberToolbarFocus(event: FocusEvent) {
  const { relatedTarget } = event;
  if (
    relatedTarget instanceof Element &&
    relatedTarget.closest(".external-toolbar, .external-outline")
  ) {
    return;
  }
  editor.value?.rememberToolbarOrigin(event.type === "focusin" ? relatedTarget : null);
}

function onEditorKeydown(event: KeyboardEvent) {
  if (
    !canUseEditorActions.value ||
    editorMenuOpen() ||
    event.defaultPrevented ||
    event.isComposing ||
    event.keyCode === 229 ||
    event.altKey ||
    event.shiftKey ||
    !(event.ctrlKey || event.metaKey) ||
    event.key !== "/"
  ) {
    return;
  }
  event.preventDefault();
  event.stopPropagation();
  if (event.repeat || !setMode(mode.value === "inline" ? "source" : "inline")) return;
  void nextTick(() => {
    if (!disposed && !quitLocked.value) editor.value?.focus();
  });
}

async function load() {
  if (!documentId.value) {
    loading.value = false;
    return;
  }
  try {
    const document = await externalService.read(documentId.value);
    path.value = document.path;
    name.value = document.name;
    content.value = document.content;
    persisted.value = document.content;
    revision.value = document.revision;
  } catch (error) {
    toast.error(`无法打开外部文档：${normalizeApiError(error).message}`);
  } finally {
    loading.value = false;
  }
  await nextTick();
  if (!disposed && !quitLocked.value && name.value && document.activeElement === document.body) {
    editor.value?.focus();
  }
}

async function loadWorkspaces() {
  try {
    const list = await workspaceService.list();
    workspaces.value = list.filter((item) => item.state === "active");
    if (!importTargetId.value && workspaces.value.length > 0) {
      importTargetId.value = workspaces.value[0]?.id ?? null;
    }
  } catch (error) {
    toast.error(`无法读取工作区列表：${normalizeApiError(error).message}`);
  }
}

// Only scan the chosen destination while the picker is visible. A late scan
// from an earlier selection must not populate the current folder dropdown.
watch([importTargetId, choosingImport], async ([workspaceId, open], [previousId], onCleanup) => {
  if (workspaceId !== previousId) importParent.value = "";
  if (!open || !workspaceId) return;
  let stale = false;
  onCleanup(() => {
    stale = true;
  });
  foldersLoading.value = true;
  importFolders.value = [];
  try {
    const scan = await workspaceService.scan(workspaceId);
    if (stale) return;
    importFolders.value = scan.entries
      .filter((entry) => entry.isDir)
      .map((entry) => entry.relativePath)
      .sort((left, right) => left.localeCompare(right, "zh-CN"));
    if (!importFolders.value.includes(importParent.value)) importParent.value = "";
  } catch (error) {
    if (stale) return;
    importParent.value = "";
    toast.error(`无法读取目标目录：${normalizeApiError(error).message}`);
  } finally {
    if (!stale) foldersLoading.value = false;
  }
});

/**
 * 保存外部文件。保存期间的新输入不会被保存结果覆盖：
 * 基准始终取“实际写入磁盘的内容”，缓冲区仍有差异时保持未保存状态。
 */
function setMode(nextMode: EditorRenderMode, read = false) {
  if (!canUseEditorActions.value || movingReading.value) return false;
  if (nextMode === mode.value && reading.value === read) return true;
  if (editor.value?.captureMarkdown() === null || !flushActiveTableEdit()) {
    toast.error("请完成当前输入后再切换模式");
    return false;
  }
  const resumeEditing = reading.value && !read;
  reading.value = read;
  mode.value = nextMode;
  if (resumeEditing) void nextTick(() => editor.value?.focus());
  return true;
}

function openDocumentExport(action: DocumentOutputAction = "export") {
  if (!canUseEditorActions.value || editor.value?.hasEditingOverlay) return;
  const markdown = flushActiveTableEdit() ? editor.value?.captureMarkdown() : null;
  if (markdown === null || markdown === undefined) {
    toast.info("请完成当前输入后再导出");
    return;
  }
  exportSnapshot.value = {
    action,
    note: {
      title: name.value.replace(/\.(?:markdown|md)$/i, "") || name.value,
      notePath: name.value,
      externalDocumentId: documentId.value,
      markdown,
    },
  };
}

async function closeReference() {
  referenceOpen.value = false;
  await nextTick();
  if (!quitLocked.value && !editor.value?.hasEditingOverlay) editor.value?.focus();
}

function toggleReference() {
  if (referenceOpen.value) {
    void closeReference();
    return;
  }
  if (
    !canUseEditorActions.value ||
    editor.value?.hasEditingOverlay ||
    editor.value?.captureMarkdown() == null ||
    !flushActiveTableEdit()
  )
    return;
  referenceOpen.value = true;
}

async function closeDocumentExport(printOpened = false) {
  exportSnapshot.value = null;
  await nextTick();
  if (!printOpened && !quitLocked.value) editor.value?.focus();
}

const saves = new SerialSaveQueue<{ id: string; text: string }>(async ({ id, text }) => {
  const document = await externalService.write(id, text, revision.value);
  revision.value = document.revision;
  persisted.value = document.content;
});

async function saveMarkdownCopy() {
  if (!canUseEditorActions.value || editor.value?.hasEditingOverlay) return;
  const markdown = flushActiveTableEdit() ? editor.value?.captureMarkdown() : null;
  if (markdown == null) {
    toast.info("请完成当前输入后再另存");
    return;
  }
  const buffer = content.value;
  savingMarkdownCopy.value = true;
  try {
    const output = await invokeCommand<string | null>("document_save_markdown_copy", {
      title: name.value.replace(/\.(?:markdown|md)$/i, ""),
      markdown: buffer.replace(/\r\n?/g, "\n") === markdown ? buffer : markdown,
    });
    if (output) toast.success(`已另存为 ${output}，原文件未修改`);
  } catch (error) {
    toast.error(`另存失败：${normalizeApiError(error).message}`);
  } finally {
    savingMarkdownCopy.value = false;
    if (!disposed && !quitLocked.value) editor.value?.focus();
  }
}

async function save(): Promise<boolean> {
  if (savingMarkdownCopy.value) return false;
  if (reading.value && !dirty.value && !saving.value) return true;
  if (!documentId.value || pickingImage.value) return false;
  if (flushActiveTableEdit() === false) {
    toast.error("请完成表格单元格编辑后再保存");
    return false;
  }
  const writes = saves.enqueue({ id: documentId.value, text: content.value });
  return (saveResult.value ??= finishSave(writes));
}

async function finishSave(writes: Promise<boolean>): Promise<boolean> {
  try {
    await writes;
    saveFailure.value = "";
    if (flushActiveTableEdit() !== false && !dirty.value) {
      toast.success("外部文件已保存");
      return true;
    }
    toast.info("保存期间内容发生变化，仍有未保存内容，请再次保存");
    return false;
  } catch (error) {
    const failure = normalizeApiError(error);
    saveFailure.value = `${failure.message}（${failure.code}）`;
    toast.error(`保存失败：${saveFailure.value}`);
    return false;
  } finally {
    saveResult.value = null;
  }
}

function chooseImportTarget() {
  if (!canUseEditorActions.value || !importTargetId.value || !flushActiveTableEdit()) return;
  choosingImport.value = true;
  void nextTick(() => workspacePicker.value?.focus());
}

async function importToWorkspace() {
  if (
    !documentId.value ||
    !choosingImport.value ||
    importing.value ||
    foldersLoading.value ||
    quitLocked.value
  )
    return;
  const target = importTargetId.value;
  if (!target) {
    toast.error("请先选择一个目标工作区");
    return;
  }
  importing.value = true;
  try {
    // 根目录与默认 Inbox 必须区分：空字符串表示工作区根目录。
    const preview = await externalService.previewImport(
      documentId.value,
      target,
      importParent.value,
    );
    if (disposed || quitLocked.value) return;
    choosingImport.value = false;
    importPreview.value = preview;
    void nextTick(() => previewCancel.value?.focus());
  } catch (error) {
    toast.error(`无法生成导入预览：${normalizeApiError(error).message}`);
  } finally {
    importing.value = false;
  }
}

function cancelImport() {
  if (importing.value) return;
  choosingImport.value = false;
  importPreview.value = null;
  void nextTick(() => importButton.value?.focus());
}

async function confirmImport() {
  const preview = importPreview.value;
  if (!preview || !documentId.value || importing.value) return;
  importing.value = true;
  try {
    const result = await externalService.importTo(
      documentId.value,
      preview.workspaceId,
      preview.targetParent,
      preview.previewToken,
    );
    toast.success(`已导入到 ${result.document.relativePath}`);
    for (const warning of result.warnings) {
      toast.info(warning);
    }
    importPreview.value = null;
    void nextTick(() => importButton.value?.focus());
  } catch (error) {
    toast.error(`导入失败：${normalizeApiError(error).message}`);
  } finally {
    importing.value = false;
  }
}

/** 关闭外部窗口：先结束会话并销毁窗口。 */
async function destroyWindow() {
  if (!documentId.value) return;
  try {
    await externalService.closeWindow(documentId.value);
  } catch {
    // 窗口可能已被系统关闭。
  }
}

async function closeWithSave() {
  if (closing.value) return;
  closing.value = true;
  try {
    const saved = await save();
    if (!saved) {
      toast.error("保存失败，窗口保持打开");
      return;
    }
    await destroyWindow();
  } finally {
    closing.value = false;
  }
}

async function closeWithoutSave() {
  if (closing.value) return;
  closing.value = true;
  try {
    await destroyWindow();
  } finally {
    closing.value = false;
  }
}

onMounted(async () => {
  window.addEventListener("keydown", onKeydown);
  window.addEventListener("keydown", onReferenceShortcut, true);
  window.addEventListener("keydown", onImageShortcut, true);
  window.addEventListener("keydown", onNavigationShortcut, true);
  document.addEventListener("close", onNativeDialogClose, true);
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    const current = getCurrentWindow();
    unlistenClose = await current.onCloseRequested(async (event) => {
      if (
        quitLocked.value ||
        saving.value ||
        savingMarkdownCopy.value ||
        exportSnapshot.value ||
        pickingImage.value ||
        importing.value
      ) {
        event.preventDefault();
        return;
      }
      if (choosingImport.value) {
        event.preventDefault();
        cancelImport();
        return;
      }
      if (flushActiveTableEdit() === false) {
        event.preventDefault();
        toast.error("请完成表格单元格编辑后再关闭");
        return;
      }
      // 有未保存内容时拦截关闭，交给用户决定。
      if (!dirty.value) {
        await destroyWindow();
        return;
      }
      event.preventDefault();
      quickHeadingSearch.value = null;
      closePromptOpen.value = true;
    });
  } catch {
    // 浏览器预览环境没有 Tauri 窗口 API。
  }

  try {
    unlistenQuit = await listenForWindowQuit(async () => {
      if (
        saving.value ||
        savingMarkdownCopy.value ||
        importing.value ||
        closing.value ||
        exportSnapshot.value ||
        pickingImage.value
      ) {
        return { ok: false, message: "外部文件正在处理，请稍后退出" };
      }
      const saved = dirty.value ? await save() : true;
      return { ok: saved, message: saved ? undefined : "外部文件保存失败，已取消退出" };
    }, flushActiveTableEdit);
  } catch {
    // 浏览器预览环境没有 Tauri 事件。
  }

  try {
    const { getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow");
    const current = getCurrentWebviewWindow();
    const stop = await current.listen("quicknote:external-anchor", () => {
      void receiveAnchor();
    });
    if (disposed) stop();
    else unlistenAnchor = stop;
    const stopDrop = await current.listen<DroppedImage>(
      "quicknote-external-image-drop",
      (event) => {
        void insertDroppedImage(event.payload);
      },
    );
    if (disposed) stopDrop();
    else unlistenDrop = stopDrop;
  } catch {
    // 浏览器预览环境没有 Tauri 事件。
  }

  await Promise.all([load(), loadWorkspaces()]);
});

onBeforeUnmount(() => {
  disposed = true;
  window.removeEventListener("keydown", onKeydown);
  window.removeEventListener("keydown", onReferenceShortcut, true);
  window.removeEventListener("keydown", onImageShortcut, true);
  window.removeEventListener("keydown", onNavigationShortcut, true);
  document.removeEventListener("close", onNativeDialogClose, true);
  unlistenClose?.();
  unlistenQuit?.();
  unlistenAnchor?.();
  unlistenDrop?.();
  readingPoints.clear();
  unlistenClose = null;
  unlistenQuit = null;
  if (documentId.value) void externalService.close(documentId.value).catch(() => undefined);
});
</script>

<template>
  <div class="external-shell" :class="{ immersive }" :style="pageStyle" :inert="choosingImport">
    <WritingLayoutControls
      :width="width"
      :choosing="choosingWidth"
      :immersive="immersive"
      @exit="immersive = false"
      @close="choosingWidth = false"
      @save="saveWidth"
    />
    <header class="external-header">
      <div class="external-title">
        <strong :title="name">{{ name || "外部文档" }}</strong>
        <div class="external-location">
          <span>{{ reading ? "外部文档 · 只读浏览" : "外部文档 · 保存到原文件" }}</span>
          <code class="external-path" :title="path">{{ path }}</code>
        </div>
      </div>
      <div class="external-actions">
        <span class="external-state" :class="{ dirty }">{{
          dirty ? "未保存" : reading ? "只读" : "已保存"
        }}</span>
        <button
          type="button"
          class="btn"
          :disabled="(!dirty && !saving) || pickingImage || quitLocked"
          title="保存到原文件（Ctrl+S）"
          @click="save"
        >
          保存
        </button>
        <button
          ref="importButton"
          class="btn btn-ghost"
          type="button"
          :disabled="!importTargetId || !canUseEditorActions"
          :title="
            importTargetId
              ? '选择工作区和文件夹，预览后复制原文件'
              : '请先在主窗口打开一个笔记文件夹'
          "
          aria-haspopup="dialog"
          @click="chooseImportTarget"
        >
          导入到工作区
        </button>
      </div>
    </header>

    <div v-if="saveFailure" class="external-save-error" role="alert">
      <div>保存失败，当前编辑内容已保留：{{ saveFailure }}</div>
      <button
        class="btn btn-primary"
        type="button"
        :disabled="!canUseEditorActions"
        @click="saveMarkdownCopy"
      >
        另存为…
      </button>
    </div>

    <BaseDialog
      v-if="choosingImport"
      :open="true"
      title="导入到工作区"
      :dismissible="!importing"
      @close="cancelImport"
    >
      <div class="import-choice">
        <p>复制「{{ name }}」和引用的附件，保留原文件。</p>
        <p v-if="dirty" class="import-caution">当前有未保存的更改。导入使用磁盘上已保存的版本。</p>
        <label
          >目标工作区
          <select
            ref="workspacePicker"
            v-model="importTargetId"
            class="external-workspace"
            title="导入目标工作区"
            :disabled="importing"
          >
            <option v-for="item in workspaces" :key="item.id" :value="item.id">
              {{ item.name }} · {{ item.root }}
            </option>
          </select>
        </label>
        <label
          >目标文件夹
          <select
            v-model="importParent"
            class="external-parent"
            title="导入目标子目录"
            :disabled="importing || foldersLoading"
          >
            <option value="">{{ foldersLoading ? "正在读取文件夹…" : "工作区根目录" }}</option>
            <option v-for="folder in importFolders" :key="folder" :value="folder">
              {{ folder }}
            </option>
          </select>
        </label>
      </div>
      <template #footer>
        <button type="button" class="btn" :disabled="importing" @click="cancelImport">取消</button>
        <button
          type="button"
          class="btn btn-primary"
          :disabled="!importTargetId || foldersLoading || importing || quitLocked"
          @click="importToWorkspace"
        >
          {{ importing ? "正在预览…" : "预览导入" }}
        </button>
      </template>
    </BaseDialog>

    <p v-if="closePromptOpen" class="external-warn" role="alert">
      该文件有未保存的内容。
      <button class="btn" :disabled="closing" @click="closeWithSave">保存并关闭</button>
      <button class="btn btn-ghost" :disabled="closing" @click="closeWithoutSave">
        不保存关闭
      </button>
      <button class="btn btn-ghost" :disabled="closing" @click="closePromptOpen = false">
        取消
      </button>
    </p>

    <div v-if="importPreview" class="import-preview" role="dialog" aria-label="确认导入">
      <div class="import-preview-head">
        <strong>确认导入到「{{ importPreview.workspaceName }}」</strong>
        <span class="muted">取消不会写入任何文件</span>
      </div>
      <dl class="import-preview-grid">
        <div>
          <dt>目标目录</dt>
          <dd class="mono">{{ importPreview.targetDirectory }}</dd>
        </div>
        <div>
          <dt>目标笔记</dt>
          <dd class="mono">
            {{ importPreview.plannedRelativePath }}
            <span v-if="importPreview.renamed" class="badge">重名自动加后缀</span>
          </dd>
        </div>
      </dl>
      <div v-if="importPreview.attachments.length" class="import-attachments">
        <p class="import-attachments-title">附件变更（复制，不移动原件）</p>
        <ul>
          <li v-for="item in importPreview.attachments" :key="item.link">
            <span class="mono">{{ item.source }}</span>
            <span>→</span>
            <span class="mono">{{ item.target }}</span>
            <span v-if="item.renamed" class="badge">重名</span>
          </li>
        </ul>
      </div>
      <ul v-if="importPreview.warnings.length" class="import-warnings">
        <li v-for="warning in importPreview.warnings" :key="warning">{{ warning }}</li>
      </ul>
      <div class="import-preview-actions">
        <button
          ref="previewCancel"
          class="btn"
          type="button"
          :disabled="importing"
          @click="cancelImport"
        >
          取消
        </button>
        <button class="btn btn-primary" type="button" :disabled="importing" @click="confirmImport">
          {{ importing ? "导入中…" : "确认导入" }}
        </button>
      </div>
    </div>

    <div
      v-if="!loading && name"
      class="external-toolbar"
      role="group"
      aria-label="文档编辑"
      @focusin="rememberToolbarFocus"
      @focusout="rememberToolbarFocus"
    >
      <button
        type="button"
        class="icon-btn"
        title="返回上一个阅读位置（Alt+←）"
        aria-label="返回上一个阅读位置"
        :disabled="!availableReadingEntry('back')"
        @mousedown.left.prevent
        @click="traverseReading('back')"
      >
        <AppIcon name="back" :size="15" />
      </button>
      <button
        type="button"
        class="icon-btn"
        title="前往下一个阅读位置（Alt+→）"
        aria-label="前往下一个阅读位置"
        :disabled="!availableReadingEntry('forward')"
        @mousedown.left.prevent
        @click="traverseReading('forward')"
      >
        <AppIcon name="chevron" :size="15" />
      </button>
      <div class="external-mode" role="group" aria-label="编辑模式">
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
          :disabled="!canUseEditorActions"
          @choose="editor?.setParagraphStyle($event)"
        />
        <span class="toolbar-divider" aria-hidden="true" />
        <ActionMenu label="插入" align="start" :disabled="!canUseEditorActions">
          <button
            type="button"
            role="menuitem"
            :disabled="!canUseEditorActions"
            @click="editor?.insertLinkFromToolbar()"
          >
            插入链接<kbd aria-hidden="true">{{
              getEditorFormatShortcut("link", app.editorFormatShortcuts)
            }}</kbd>
          </button>
          <button
            type="button"
            role="menuitem"
            :disabled="!canUseEditorActions"
            title="插入表格或调整当前表格尺寸"
            @click="editor?.insertTableFromToolbar()"
          >
            插入表格<kbd aria-hidden="true">{{
              getEditorFormatShortcut("table", app.editorFormatShortcuts)
            }}</kbd>
          </button>
          <hr />
          <button
            type="button"
            role="menuitem"
            :disabled="!canUseEditorActions"
            @click="pickLocalImages"
          >
            插入图片<kbd aria-hidden="true">Ctrl+Shift+I</kbd>
          </button>
          <button
            type="button"
            role="menuitem"
            :disabled="!canUseEditorActions"
            @click="pasteClipboardImage"
          >
            粘贴图片
          </button>
        </ActionMenu>
      </template>
      <ActionMenu
        label="视图"
        align="start"
        :active="outlineOpen || referenceOpen"
        :disabled="!canNavigateReading && !canUseEditorActions && !referenceOpen"
      >
        <button
          type="button"
          role="menuitemcheckbox"
          :aria-checked="outlineOpen"
          :disabled="!canNavigateReading"
          @click="toggleOutline"
        >
          文档大纲<kbd aria-hidden="true">Ctrl+Shift+1</kbd>
        </button>
        <button
          type="button"
          role="menuitem"
          :disabled="!canNavigateReading"
          @click="openQuickHeadingSearch"
        >
          定位标题<kbd aria-hidden="true">Ctrl+P</kbd>
        </button>
        <hr />
        <button
          type="button"
          role="menuitemcheckbox"
          :aria-checked="referenceOpen"
          :disabled="!canUseEditorActions && !referenceOpen"
          @click="toggleReference"
        >
          对照阅读<kbd aria-hidden="true">{{ referenceSplitShortcut }}</kbd>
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
      <ActionMenu label="更多" icon-only :disabled="!canUseEditorActions" align="end">
        <button type="button" role="menuitem" @click="saveMarkdownCopy">
          另存为…<kbd aria-hidden="true">Ctrl+Shift+S</kbd>
        </button>
        <button
          type="button"
          role="menuitem"
          :disabled="!canUseEditorActions"
          @click="openDocumentExport()"
        >
          导出
        </button>
        <button
          type="button"
          role="menuitem"
          :disabled="!canUseEditorActions"
          @click="openDocumentExport('print')"
        >
          打印<kbd aria-hidden="true">{{ documentPrintShortcut }}</kbd>
        </button>
        <hr />
        <button
          type="button"
          role="menuitem"
          :disabled="!canUseEditorActions"
          @click="editor?.showCommandPalette(true)"
        >
          编辑命令<kbd aria-hidden="true">Ctrl+Shift+P</kbd>
        </button>
        <button
          type="button"
          role="menuitem"
          :disabled="!canUseEditorActions"
          @click="editor?.showHelp()"
        >
          编辑帮助<kbd aria-hidden="true">F1</kbd>
        </button>
      </ActionMenu>
    </div>
    <div v-if="!loading" class="external-reading-area">
      <div
        v-if="outlineOpen"
        class="external-outline"
        @focusin="rememberToolbarFocus"
        @focusout="rememberToolbarFocus"
      >
        <DocumentOutline
          ref="outline"
          v-model:display-mode="outlineMode"
          :document-key="documentId"
          :headings="headings"
          :active-position="activeHeading"
          :collapsed-by-document="outlineFolds"
          close-label="关闭大纲"
          @close="toggleOutline"
          @jump="jumpToHeading"
        />
      </div>
      <ReferenceSplit
        class="external-reference"
        :open="referenceOpen"
        :document="referenceDocument"
        @open-link="openLink"
        @close="closeReference"
      >
        <div
          class="external-editor"
          @compositionend="finishAnchorInput"
          @keydown.capture="onEditorKeydown"
        >
          <MarkdownEditor
            :key="documentId"
            ref="editor"
            :model-value="content"
            :commands="windowCommands"
            :note-path="path"
            :external-document-id="documentId || null"
            :document-key="documentId"
            :link-picker="externalLinks"
            enable-link-picker
            track-navigation
            :track-outline="outlineOpen"
            track-paragraph-style
            :mode="mode"
            :reading="reading && !quitLocked && !movingReading"
            :read-only="reading || quitLocked || movingReading"
            :pick-local-images="pickLocalImages"
            :insert-clipboard-image="pasteClipboardImage"
            height="100%"
            @update:model-value="content = $event"
            @open-link="openLink"
            @outline-position="reportOutlinePosition"
            @anchor-navigated="recordNavigation"
          />
        </div>
      </ReferenceSplit>
    </div>
    <p v-else class="external-hint">正在载入…</p>
    <QuickOpenDialog
      v-if="quickHeadingSearch"
      open
      :busy="false"
      :headings="quickOpenHeadings"
      @select-heading="selectQuickHeading"
      @close="closeQuickHeadingSearch"
    />
    <DocumentExportDialog
      v-if="exportSnapshot"
      :note="exportSnapshot.note"
      :repeat="exportSnapshot.action === 'repeat'"
      :print="exportSnapshot.action === 'print'"
      :locked="quitLocked"
      @close="closeDocumentExport"
    />
  </div>
</template>

<style scoped>
.external-save-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-3);
  color: var(--color-danger);
  border-bottom: 1px solid var(--color-border);
  overflow-wrap: anywhere;
}

.external-shell.immersive :is(.external-header, .external-toolbar, .external-outline) {
  display: none;
}
.external-shell {
  display: flex;
  height: 100vh;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-3);
  background: var(--color-bg);
  color: var(--color-text);
}

.external-header,
.external-actions,
.external-location {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}

.external-title {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  gap: 2px;
}

.external-location {
  color: var(--color-text-muted);
  font-size: 12px;
  white-space: nowrap;
}

.external-title strong,
.external-path {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.external-actions {
  flex-shrink: 0;
}

@media (max-width: 560px) {
  .external-header {
    flex-wrap: wrap;
  }
  .external-title {
    flex-basis: 100%;
  }
  .external-actions {
    width: 100%;
    gap: var(--space-1);
  }
  .external-state {
    margin-right: auto;
  }
}

.import-choice,
.import-choice label {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--space-3);
  font-size: 13px;
}

.import-choice p {
  margin: 0;
  color: var(--color-text-muted);
  overflow-wrap: anywhere;
}

.import-choice .import-caution {
  color: var(--color-warning);
}

.import-choice label {
  gap: var(--space-1);
}

.import-choice select {
  min-width: 0;
  padding: 7px 8px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface);
  color: var(--color-text);
  text-overflow: ellipsis;
}

.external-state {
  padding: 2px 8px;
  border: 1px solid var(--color-border);
  border-radius: 999px;
  color: var(--color-success);
  font-size: 12px;
  white-space: nowrap;
}

.external-state.dirty {
  border-color: var(--color-warning);
  color: var(--color-warning);
}

.external-hint {
  margin: 0;
  color: var(--color-text-muted);
  font-size: 12px;
}

.external-warn {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  margin: 0;
  padding: 6px var(--space-3);
  border: 1px solid var(--color-danger-border);
  border-radius: var(--radius-md);
  background: var(--color-danger-soft);
  color: var(--color-danger);
  font-size: 12px;
}

.external-reading-area {
  display: flex;
  min-height: 0;
  flex: 1;
  gap: var(--space-2);
}

.external-outline,
.external-editor {
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-surface);
}

.external-editor,
.external-reference {
  flex: 1;
}

.external-reference {
  min-width: 0;
  min-height: 0;
}

.external-outline {
  display: flex;
  width: clamp(180px, 28%, 280px);
  flex-direction: column;
  padding: var(--space-2);
}

@media (max-width: 640px) {
  .external-reading-area {
    flex-direction: column;
  }

  .external-outline {
    width: auto;
    max-height: min(36vh, 260px);
  }
}

.external-toolbar {
  display: flex;
  min-width: 0;
  flex-shrink: 0;
  overflow-x: auto;
  scrollbar-width: thin;
  align-items: center;
  gap: var(--space-1);
}
.external-toolbar > * {
  flex-shrink: 0;
}
.toolbar-divider {
  width: 1px;
  height: 16px;
  margin-inline: 3px;
  background: var(--color-border);
}
.external-toolbar :deep(.paragraph-style > span) {
  max-width: 10em;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

@media (max-width: 560px) {
  .external-toolbar {
    gap: 2px;
  }
  .toolbar-divider {
    display: none;
  }
  .external-toolbar > .icon-btn {
    width: 24px;
    height: 28px;
  }
  .external-toolbar :deep(.paragraph-style > span) {
    max-width: 5em;
  }
  .external-toolbar :deep(.action-menu-trigger) {
    padding-inline: 5px;
  }
  .external-toolbar :deep(.paragraph-style) {
    flex: 0 1 auto;
    min-width: 0;
  }
  .external-toolbar :deep(.action-menu-trigger .menu-caret) {
    display: none;
  }
  .external-toolbar .external-mode button {
    padding-inline: 4px;
  }
}

.external-mode {
  display: inline-flex;
  flex-shrink: 0;
  padding: 2px;
  border: 1px solid var(--color-border);
  border-radius: 999px;
  background: var(--color-surface);
}

.external-mode button {
  padding: 3px 10px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--color-text-muted);
  font: inherit;
  font-size: 12px;
  white-space: nowrap;
  cursor: pointer;
}

.external-mode button.active {
  background: var(--color-accent);
  color: var(--color-on-accent);
}

.import-preview {
  display: flex;
  flex-direction: column;
  min-height: 0;
  max-height: min(50vh, 370px);
  overflow-y: auto;
  gap: var(--space-2);
  padding: var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-surface-muted);
  font-size: 12px;
}

.import-preview-head {
  display: flex;
  flex-wrap: wrap;
  overflow-wrap: anywhere;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--space-3);
}

.import-preview-grid {
  display: grid;
  gap: var(--space-2);
  margin: 0;
}

.import-preview-grid div {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.import-preview-grid dt {
  color: var(--color-text-muted);
  font-size: 12px;
}

.import-preview-grid dd {
  margin: 0;
  overflow-wrap: anywhere;
}

.import-attachments ul,
.import-warnings {
  display: flex;
  flex-direction: column;
  gap: 3px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.import-attachments-title {
  margin: 0 0 4px;
  color: var(--color-text-muted);
  font-size: 12px;
}

.import-attachments li {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  align-items: center;
  overflow-wrap: anywhere;
}

.import-warnings {
  padding-left: 16px;
  color: var(--color-warning);
  list-style: disc;
}

.import-preview-actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-2);
}

.badge {
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--color-warning);
  color: var(--color-on-warning);
  font-size: 11px;
}

.muted {
  color: var(--color-text-muted);
}

.mono {
  font-family: var(--font-mono, monospace);
}
</style>

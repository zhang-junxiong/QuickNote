<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import type { OutlineSectionMove } from "@/features/notes/outline-section-move";
import { normalizeApiError } from "@/services/ipc";
import { useAppStore } from "@/stores/app";
import { useToastStore } from "@/stores/toast";
import type { SearchContentMatch } from "@/types/api";
import {
  createCodeMirrorAdapter,
  type EditorAdapter,
  type EditorBlockAction,
  type EditorCalloutRequest,
  type EditorCommand,
  type EditorCommandContext,
  type EditorContextRequest,
  type EditorHelpContext,
  type EditorLinkRequest,
  type EditorNavigationPosition,
  type EditorOutlineMoveResult,
  type EditorPositionSnapshot,
  type EditorRenderMode,
  type ImageMetadataRequest,
  type ImageResizeRequest,
  type NoteImageViewRequest,
} from "./editor-adapter";
import EditorCommandPalette from "./EditorCommandPalette.vue";
import { getEditorFormatShortcut, type EditorFormatShortcutAction } from "./format-shortcuts";
import type { EditorLineTarget } from "./editor-line-jump";
import EditorContextMenu, {
  type EditorMenuItem,
  type EditorMenuNode,
} from "./EditorContextMenu.vue";
import EditorHelpDialog from "./EditorHelpDialog.vue";
import CalloutKindDialog from "./CalloutKindDialog.vue";
import type { CalloutKind } from "./markdown/callouts";
import SnippetDialog from "./SnippetDialog.vue";
import { snippetNoteTitle, type PreparedSnippet } from "./note-snippets";
import type { SnippetInsertion } from "./snippet-insertion";
import EditorLinkPreview from "./EditorLinkPreview.vue";
import ImageSizeDialog from "./ImageSizeDialog.vue";
import ImageMetadataDialog from "./ImageMetadataDialog.vue";
import NoteImageViewer from "./NoteImageViewer.vue";
import LinkPickerDialog from "./LinkPickerDialog.vue";
import { linkPickerHeadings, type LinkPickerCatalog } from "./link-picker-target";
import type { ChineseTypographyAction } from "./markdown/chinese-typography-rules";
import type { ParagraphStyle } from "./markdown/paragraph-style";
import { structuralShortcutLabels } from "./markdown/structural-shortcuts";
import {
  captureTableGridSelection,
  groupTableContextActions,
  sameTableCellDocument,
  tableContextActions,
  type TableContextAction,
} from "./markdown/table-widget";
import type { WritingStatisticsSnapshot } from "./writing-statistics";
import type { EditorWritingView } from "./writing-view";
import type { WindowCommand } from "./command-history";
import "./markdown-theme.css";
import { isNavigableEditorLink } from "./markdown/link-utils";

const props = withDefaults(
  defineProps<{
    modelValue: string;
    readOnly?: boolean;
    commands?: readonly WindowCommand[];
    reading?: boolean;
    navigationLocked?: boolean;
    height?: string;
    notePath?: string;
    workspaceId?: string | null;
    externalDocumentId?: string | null;
    documentKey?: string;
    trackParagraphStyle?: boolean;
    trackOutline?: boolean;
    trackStatistics?: boolean;
    trackNavigation?: boolean;
    mode?: EditorRenderMode;
    writingView?: EditorWritingView;
    initialPosition?: EditorPositionSnapshot | null;
    pasteImage?: () => Promise<string | null>;
    insertClipboardImage?: () => void;
    pickLocalImages?: () => void;
    enableLinkPicker?: boolean;
    linkPicker?: LinkPickerCatalog;
  }>(),
  {
    readOnly: false,
    height: "100%",
    notePath: "",
    workspaceId: null,
    externalDocumentId: null,
    documentKey: "",
    trackOutline: false,
    mode: "inline",
    pasteImage: undefined,
  },
);

const paragraphStyle = shallowRef<ParagraphStyle>();
const emit = defineEmits<{
  (event: "update:modelValue", value: string): void;
  (event: "openLink", url: string, origin?: EditorNavigationPosition): void;
  (event: "anchorNavigated", origin: EditorNavigationPosition, documentKey: string): void;
  (event: "outlinePosition", position: number, documentKey: string): void;
  (event: "statistics", snapshot: WritingStatisticsSnapshot, documentKey: string): void;
  (
    event: "rememberPosition",
    position: EditorPositionSnapshot,
    markdown: string,
    identity: { documentKey: string; notePath: string; workspaceId: string | null },
    mode: EditorRenderMode,
    writingView: EditorWritingView,
    reading: boolean,
  ): void;
}>();

type MenuSelection = EditorContextRequest & {
  id: number;
  tableActions?: readonly TableContextAction[];
  cellSelection?: {
    selector?: string;
    value: string;
    start: number;
    end: number;
    direction: HTMLTextAreaElement["selectionDirection"];
    restoreGrid?: ReturnType<typeof captureTableGridSelection>;
  };
};

const toast = useToastStore();
const app = useAppStore();
const formatShortcut = (action: EditorFormatShortcutAction) =>
  getEditorFormatShortcut(action, app.editorFormatShortcuts);
const autoPair = computed(() => ({
  brackets: app.editorAutoPairBrackets,
  markdown: app.editorAutoPairMarkdown,
}));
const chineseTyping = computed(() => ({
  spacing: app.editorChineseTypingSpacing === true,
  cornerQuotes: app.editorChineseTypingCornerQuotes === true,
}));
const displaySettings = computed(() => ({
  codeLineNumbers: app.editorCodeLineNumbers === true,
  codeWrapLongLines: app.editorCodeWrapLongLines !== false,
  headingNumbering: app.editorHeadingNumbering === true,
}));
const host = ref<HTMLDivElement | null>(null);
const adapter = shallowRef<EditorAdapter | null>(null);
const contextMenu = shallowRef<MenuSelection | null>(null);
const commandContext = shallowRef<EditorCommandContext | null>(null);
const imageResize = shallowRef<ImageResizeRequest | null>(null);
const imageView = shallowRef<NoteImageViewRequest | null>(null);
const imageMetadata = shallowRef<ImageMetadataRequest | null>(null);
const linkPick = shallowRef<{ request: EditorLinkRequest; catalog: LinkPickerCatalog } | null>(
  null,
);
const helpContext = shallowRef<EditorHelpContext | null>(null);
const snippetRequest = shallowRef<SnippetInsertion | null>(null);
const calloutRequest = shallowRef<EditorCalloutRequest | null>(null);
const hasEditingOverlay = computed(() =>
  Boolean(
    contextMenu.value ||
    linkPick.value ||
    helpContext.value ||
    snippetRequest.value ||
    calloutRequest.value ||
    imageResize.value ||
    imageView.value ||
    imageMetadata.value,
  ),
);
const resolveLinkPreview = (target: HTMLElement) =>
  adapter.value?.prepareLinkPreview(target) ?? null;
let menuId = 0;
let identity: { documentKey: string; notePath: string; workspaceId: string | null } | null = null;

onMounted(() => {
  if (!host.value) return;
  const { documentKey, notePath, workspaceId, externalDocumentId } = props;
  identity = { documentKey, notePath, workspaceId };
  adapter.value = createCodeMirrorAdapter({
    parent: host.value,
    initial: props.modelValue,
    initialPosition: props.initialPosition,
    readOnly: props.readOnly,
    reading: props.reading && !props.navigationLocked,
    notePath,
    workspaceId,
    externalDocumentId,
    mode: props.mode,
    autoPair: autoPair.value,
    chineseTyping: chineseTyping.value,
    formatShortcuts: app.editorFormatShortcuts,
    displaySettings: displaySettings.value,
    writingView: props.writingView,
    trackOutline: props.trackOutline,
    onParagraphStyle: props.trackParagraphStyle
      ? (value) => {
          paragraphStyle.value = value;
        }
      : undefined,
    onOutlinePosition: (position) => emit("outlinePosition", position, documentKey),
    trackStatistics: props.trackStatistics,
    onStatistics: (snapshot) => emit("statistics", snapshot, documentKey),
    onSnippetPicker: (request) => {
      snippetRequest.value = request;
    },
    onCalloutPicker: openCalloutPicker,
    onChange: (value) => {
      imageView.value = null;
      emit("update:modelValue", value);
    },
    onOpenLink: (url, origin) => {
      if (origin) emit("openLink", url, origin);
      else emit("openLink", url);
    },
    onAnchorNavigated: props.trackNavigation
      ? (origin) => emit("anchorNavigated", origin, documentKey)
      : undefined,
    onLinkError: (message) => toast.error(message),
    onLinkPicker: props.enableLinkPicker
      ? (request) => {
          const catalog = props.linkPicker;
          if (catalog) {
            dismissMenu(false);
            linkPick.value = { request, catalog };
          }
        }
      : undefined,
    onImageResize: (request) => {
      dismissMenu(false);
      imageResize.value = request;
    },
    onImageView: (request) => {
      if (
        imageView.value ||
        imageResize.value ||
        imageMetadata.value ||
        linkPick.value ||
        helpContext.value
      )
        return;
      dismissMenu(false);
      imageView.value = request;
    },
    onImageMetadata: (request) => {
      if (
        imageMetadata.value ||
        imageResize.value ||
        imageView.value ||
        linkPick.value ||
        helpContext.value
      )
        return;
      dismissMenu(false);
      imageMetadata.value = request;
    },
    onEditorContextMenu: (request) => {
      commandContext.value = null;
      contextMenu.value = menuFromContext(request);
    },
    onPasteImage: props.pasteImage,
    onInsertClipboardImage: props.insertClipboardImage,
    onPickLocalImages: props.pickLocalImages,
  });
});

watch(
  () => props.modelValue,
  (value) => {
    const current = adapter.value;
    if (current && current.getSourceValue() !== value) {
      dismissMenu(false);
      clearEditingDialogs();
      current.setValue(value);
    }
  },
);

watch(
  () => props.mode,
  (mode) => {
    dismissMenu(false);
    clearEditingDialogs();
    adapter.value?.setRenderMode(mode);
  },
);

watch(autoPair, (settings) => adapter.value?.setAutoPair(settings));
watch(chineseTyping, (settings) => adapter.value?.setChineseTyping(settings));
watch(
  () => app.editorFormatShortcuts,
  (settings) => adapter.value?.setFormatShortcuts(settings),
);
watch(displaySettings, (settings) => adapter.value?.setDisplaySettings(settings));

watch(
  [() => props.readOnly, () => props.reading && !props.navigationLocked],
  ([readOnly, reading]) => {
    if (readOnly) clearEditingDialogs();
    adapter.value?.setReadOnly(readOnly, reading);
  },
);

watch(
  () => props.writingView,
  (modes) => {
    adapter.value?.setWritingView(modes);
  },
);

watch(
  () => props.trackOutline,
  (enabled) => adapter.value?.setOutlineTracking(enabled),
);

watch(
  () => props.trackStatistics,
  (enabled) => adapter.value?.setStatisticsTracking(Boolean(enabled)),
);

watch(
  [
    () => props.notePath,
    () => props.workspaceId,
    () => props.externalDocumentId,
    () => props.documentKey,
  ],
  () => {
    dismissMenu(false);
    clearEditingDialogs();
  },
);

watch(
  () => Boolean(props.linkPicker),
  (enabled) => {
    if (!enabled) linkPick.value = null;
  },
);

function clearEditingDialogs() {
  if (commandContext.value) dismissMenu(false);
  imageResize.value = null;
  imageView.value = null;
  imageMetadata.value = null;
  linkPick.value = null;
  helpContext.value = null;
  snippetRequest.value = null;
  calloutRequest.value = null;
}

const calloutTitles: Record<EditorCalloutRequest["action"], string> = {
  insert: "插入提示块",
  convert: "转换为提示块",
  change: "更改提示块类型",
};

function openCalloutPicker(request: EditorCalloutRequest) {
  if (request.current()) calloutRequest.value = request;
}

function closeCalloutPicker() {
  const request = calloutRequest.value;
  calloutRequest.value = null;
  void nextTick(() => {
    if (request?.current() && !hasEditingOverlay.value) adapter.value?.focus();
  });
}

function applyCalloutKind(kind: CalloutKind) {
  const request = calloutRequest.value;
  const current = adapter.value;
  if (!request || !current) return;
  if (!request.apply(kind)) {
    toast.info("提示块位置已变化，请重新选择");
    closeCalloutPicker();
    return;
  }
  calloutRequest.value = null;
  void nextTick(() => {
    if (adapter.value === current && !hasEditingOverlay.value && !props.readOnly) current.focus();
  });
}

function openSnippetPicker() {
  dismissMenu(true);
  const request = adapter.value?.prepareSnippetInsertion();
  if (request) snippetRequest.value = request;
  else toast.info("请先在正文中放置光标或选择文字，再插入片段");
}

function closeSnippetPicker() {
  const request = snippetRequest.value;
  snippetRequest.value = null;
  void nextTick(() => {
    if (request?.current()) adapter.value?.focus();
  });
}

function insertSnippet(plan: PreparedSnippet) {
  const request = snippetRequest.value;
  snippetRequest.value = null;
  void nextTick(() => {
    if (!request?.apply(plan)) toast.info("无法在当前选区插入片段，请检查笔记内容和位置");
  });
}

function menuFromContext(
  request: EditorContextRequest,
  actions?: readonly TableContextAction[],
): MenuSelection {
  const cell = request.cell;
  const tableStart = cell?.closest<HTMLElement>(".cm-table-widget")?.dataset.tableStart;
  return {
    ...request,
    id: ++menuId,
    tableActions: actions ?? (cell ? tableContextActions(cell) : undefined),
    cellSelection: cell
      ? {
          selector:
            tableStart === undefined
              ? undefined
              : `.cm-table-widget[data-table-start="${tableStart}"] .cm-table-cell[data-row="${cell.dataset.row}"][data-col="${cell.dataset.col}"]`,
          value: cell.value,
          start: cell.selectionStart,
          end: cell.selectionEnd,
          direction: cell.selectionDirection,
          restoreGrid: captureTableGridSelection(cell),
        }
      : undefined,
  };
}

function closeImageResize() {
  imageResize.value = null;
  void nextTick(() => adapter.value?.focus());
}

function closeImageView() {
  const request = imageView.value;
  if (!request) return;
  const dialog = document.activeElement?.closest('[aria-modal="true"], dialog');
  imageView.value = null;
  void nextTick(() => {
    if (!imageView.value) request.restoreFocus(dialog);
  });
}

function closeImageMetadata() {
  const request = imageMetadata.value;
  if (!request) return;
  const dialog = document.activeElement?.closest('[aria-modal="true"], dialog');
  imageMetadata.value = null;
  void nextTick(() => {
    if (!imageMetadata.value) request.restoreFocus(dialog);
  });
}

function applyImageResize(width: number | null) {
  if (!imageResize.value?.apply(width)) {
    toast.info("文档已变化，请重新打开图片设置");
  }
  closeImageResize();
}

async function loadLinkHeadings(target: string) {
  const picked = linkPick.value;
  if (!picked) return [];
  const markdown =
    target.toLowerCase() === props.notePath.toLowerCase()
      ? picked.request.markdown
      : ((await picked.catalog.readMarkdown?.(target)) ?? "");
  return linkPick.value === picked ? linkPickerHeadings(markdown) : [];
}

function closeLinkPicker() {
  const request = linkPick.value?.request;
  if (!request) return;
  linkPick.value = null;
  void nextTick(() => {
    if (linkPick.value) return;
    if (request.restoreFocus) request.restoreFocus();
    else adapter.value?.focus();
  });
}

function applyLinkPick(text: string, href: string) {
  if (!props.linkPicker || !linkPick.value?.request.apply(text, href)) {
    toast.info("文档或选区已变化，请重新打开链接选择");
  }
  closeLinkPicker();
}

function dismissMenu(restoreFocus: boolean, restoreRebuiltCell = false): MenuSelection | null {
  const menu = contextMenu.value;
  commandContext.value?.cancelPreview();
  contextMenu.value = null;
  commandContext.value = null;
  if (!restoreFocus || !menu) return menu;
  const { cell, cellSelection } = menu;
  const target =
    cell?.isConnected || !restoreRebuiltCell || !cellSelection?.selector
      ? cell
      : host.value?.querySelector<HTMLTextAreaElement>(cellSelection.selector);
  if (
    target?.isConnected &&
    cellSelection &&
    cell &&
    (target === cell || sameTableCellDocument(cell, target)) &&
    target.value === cellSelection.value
  ) {
    target.focus({ preventScroll: true });
    target.setSelectionRange(cellSelection.start, cellSelection.end, cellSelection.direction);
    cellSelection.restoreGrid?.(target);
    if (target !== cell) return { ...menu, cell: target };
  } else {
    adapter.value?.focus();
  }
  return menu;
}

async function copyLink(url: string) {
  try {
    await navigator.clipboard.writeText(url);
    toast.success("链接已复制");
  } catch (error) {
    toast.error(`复制失败：${normalizeApiError(error).message}`);
  }
}

function insertTable() {
  if (props.readOnly) return;
  if (!adapter.value?.runCommand("table")) {
    toast.info("请先把光标放在正文或空行，再插入表格");
  }
}

function insertTableFromToolbar() {
  if (props.readOnly) return;
  if (!adapter.value?.insertTableFromToolbar()) {
    toast.info("请在正文放置光标，或进入要调整的表格单元格");
  }
}

function showHelp() {
  if (helpContext.value) return;
  const menu = dismissMenu(true, true);
  const context = adapter.value?.prepareHelp(menu?.helpTopic);
  if (!context) {
    toast.info("请完成当前输入后再打开使用说明");
    return;
  }
  helpContext.value = context;
}

const initialCommand = ref("");
function showCommandPalette(fromToolbar = false, query = "") {
  if (
    contextMenu.value ||
    document.querySelector('[role="dialog"][aria-modal="true"], dialog[open]')
  )
    return false;
  const origin = adapter.value?.prepareCommandContext(fromToolbar);
  if (!origin) return false;
  contextMenu.value = menuFromContext(origin.request, origin.tableActions);
  initialCommand.value = query;
  commandContext.value = origin;
  return true;
}

function closeCommandPalette() {
  const origin = commandContext.value;
  dismissMenu(false);
  void nextTick(() => {
    if (!origin || contextMenu.value) return;
    origin.restoreFocus(true);
    requestAnimationFrame(() => {
      if (!contextMenu.value && document.activeElement === document.body) origin.restoreFocus(true);
    });
  });
}

function selectPaletteCommand(id: string) {
  const origin = commandContext.value;
  const menu = contextMenu.value;
  if (!origin || !menu) return;
  const run = (retry = false) => {
    if (commandContext.value !== origin) return;
    const action = paletteItems.value.find((item) => item.id === id);
    const restored = origin.current() && origin.restoreFocus();
    if (!restored && !retry && origin.current()) {
      requestAnimationFrame(() => run(true));
      return;
    }
    if (!action || !restored) {
      dismissMenu(false);
      toast.info("编辑位置已变化，请重新打开命令面板");
      return;
    }
    contextMenu.value = menuFromContext({ ...menu, cell: restored.cell }, menu.tableActions);
    commandContext.value = null;
    action.run();
  };
  run();
}

function selectPaletteLine(target: EditorLineTarget) {
  const origin = commandContext.value;
  if (!origin) return;
  if (origin.jumpToLine(target)) {
    dismissMenu(false);
  } else if (!origin.current()) {
    dismissMenu(false);
    toast.info("编辑位置已变化，请重新打开命令面板");
  }
}

function editorUtilityShortcut(event: KeyboardEvent) {
  if (
    (event.ctrlKey || event.metaKey) &&
    event.shiftKey &&
    !event.altKey &&
    event.key.toLowerCase() === "p" &&
    !event.isComposing &&
    event.keyCode !== 229 &&
    !event.defaultPrevented
  ) {
    if (!event.repeat && showCommandPalette()) {
      event.preventDefault();
      event.stopPropagation();
    }
    return;
  }
  if (
    event.key !== "F1" ||
    event.isComposing ||
    event.keyCode === 229 ||
    event.ctrlKey ||
    event.altKey ||
    event.shiftKey ||
    event.metaKey
  )
    return;
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat) showHelp();
}

async function closeHelp() {
  const previous = helpContext.value;
  helpContext.value = null;
  await nextTick();
  if (!helpContext.value) previous?.restoreFocus();
}

function cellStillCurrent(menu: MenuSelection | null) {
  const { cell, cellSelection } = menu ?? {};
  if (!cell || (cell.isConnected && cell.value === cellSelection?.value)) return true;
  toast.info("单元格已变化，请再次右键选择操作");
  return false;
}

async function paste(plain: boolean) {
  const menu = dismissMenu(true, true);
  if (props.readOnly || !cellStillCurrent(menu)) return;
  try {
    if (!(await adapter.value?.pasteFromClipboard(plain, menu?.cell))) {
      toast.info("请确认剪贴板有内容，并在当前编辑位置重试");
    }
  } catch {
    toast.error("无法读取剪贴板，请使用键盘快捷键粘贴");
  }
}

async function pasteTable() {
  const menu = dismissMenu(true);
  const editor = adapter.value;
  if (!menu || menu.cell || props.readOnly || props.mode !== "inline" || !editor) return;
  try {
    const result = await editor.pasteTableFromClipboard();
    if (result === "inserted") return;
    const messages = {
      "invalid-position": "请把光标放在正文空行，再粘贴为表格",
      "not-table": "剪贴板中没有可用的矩形表格",
      "too-large": "表格超过粘贴尺寸限制，请分批复制",
      stale: "编辑位置已变化，请重新选择粘贴位置",
    };
    toast.info(messages[result]);
  } catch {
    toast.error("无法读取剪贴板，请使用键盘快捷键粘贴");
  }
}

function runMenuCommand(command: EditorCommand) {
  const menu = dismissMenu(
    true,
    command === "cut" || (command === "link" && Boolean(props.linkPicker)),
  );
  if (!cellStillCurrent(menu)) return;
  if (command === "link" && menu?.cell && menu.tablePreviewCaret !== undefined) {
    if (menu.tablePreviewCaret === null) {
      toast.info("无法定位这个链接，请在单元格内选中链接后编辑");
      return;
    }
    menu.cell.setSelectionRange(menu.tablePreviewCaret, menu.tablePreviewCaret);
  }
  if (adapter.value?.runCommand(command, menu?.cell)) return;
  if (command === "copy" || command === "cut") {
    toast.info("请用键盘快捷键复制或剪切");
  } else if (command === "inlineFormula" || command === "footnote") {
    toast.info("请在普通正文中放置光标，或选中一段单行文字");
  } else if (
    command === "formulaBlock" ||
    command === "mermaidBlock" ||
    command === "callout" ||
    command === "pageBreak"
  ) {
    toast.info("请把光标放在独立段落或空行后再插入");
  } else if (command === "frontMatter") {
    toast.info("请先检查文档开头的 YAML 分隔线和内容");
  } else if (command === "moveBlockUp" || command === "moveBlockDown") {
    toast.info("当前位置无法移动，请选择同层内容或尝试另一个方向");
  } else if (command === "taskList") {
    toast.info("请在普通段落或列表项中放置光标，或选中要转换的内容");
  } else if (command === "taskStatus") {
    toast.info("请把光标放在任务列表项，或选中要切换的任务");
  }
}

const menuGroups = computed<EditorMenuNode[][]>(() => {
  const menu = contextMenu.value;
  if (!menu) return [];
  const { cell, link } = menu;
  const readOnly = props.readOnly || Boolean(cell?.readOnly);
  const entry = (
    id: string,
    label: string,
    run: () => void,
    shortcut?: string,
    disabled = false,
  ): EditorMenuItem => ({ id, label, run, shortcut, disabled });
  const command = (id: EditorCommand, label: string, shortcut?: string, edit = true) =>
    entry(id, label, () => runMenuCommand(id), shortcut, edit && readOnly);
  const formats = [
    command("bold", "加粗", formatShortcut("bold")),
    command("italic", "斜体", formatShortcut("italic")),
    command("strike", "删除线", formatShortcut("strike")),
    command("underline", "下划线", formatShortcut("underline")),
    command("code", "行内代码", formatShortcut("code")),
    command("highlight", "高亮"),
    command("superscript", "上标"),
    command("subscript", "下标"),
    command("clearFormat", "清除格式", formatShortcut("clearFormat")),
  ];
  const tableEntry = (action: TableContextAction, restoreRebuiltCell = false) =>
    entry(
      action.id,
      action.label,
      () => {
        dismissMenu(true, restoreRebuiltCell);
        action.run();
      },
      action.shortcut,
      action.disabled,
    );
  const actions = menu.tableActions ?? [];
  const cellMarkdown = actions.find(({ id }) => id === "copy-markdown");
  const cellHtmlCode = actions.find(({ id }) => id === "copy-html-code");
  const cellStyleScope = actions.find(({ id }) => id === "select-style-scope");
  const cellDeleteStyleScope = actions.find(({ id }) => id === "delete-style-scope");
  const styleScope = menu.selectStyleScope;
  const deleteStyleScope = menu.deleteStyleScope;
  const deleteLine = menu.deleteLine;
  const blockAction = menu.blockAction;
  if (cellStyleScope) formats.unshift(tableEntry(cellStyleScope, true));
  else if (styleScope) {
    formats.unshift(
      entry(
        "select-style-scope",
        "选择样式范围",
        () => {
          dismissMenu(true);
          if (!styleScope()) toast.info("编辑位置已变化，请重新选择样式范围");
        },
        structuralShortcutLabels.selectStyleScope,
      ),
    );
  }
  if (cellDeleteStyleScope) formats.unshift(tableEntry(cellDeleteStyleScope, true));
  else if (deleteStyleScope) {
    formats.unshift(
      entry(
        "delete-style-scope",
        "删除样式范围",
        () => {
          dismissMenu(true);
          if (!deleteStyleScope()) toast.info("当前范围无法删除，请检查选区和相邻格式");
        },
        structuralShortcutLabels.deleteStyleScope,
        readOnly,
      ),
    );
  }

  const groups: EditorMenuNode[][] = [];
  if (menu.codeActions) {
    const { copy, indentSelection, indentBlock } = menu.codeActions;
    const indentEntry = (id: string, label: string, run: () => Promise<boolean>) =>
      entry(
        id,
        label,
        async () => {
          dismissMenu(true);
          try {
            if (!(await run())) toast.info("请核对代码语言和编辑位置，再试一次");
          } catch {
            toast.error("无法自动缩进这段代码");
          }
        },
        undefined,
        readOnly,
      );
    const codeActions = [
      entry("copyCode", "复制代码", async () => {
        dismissMenu(true);
        try {
          if (await copy()) toast.success("代码已复制");
          else toast.info("编辑位置已变化，请重新选择代码块");
        } catch {
          toast.error("无法复制代码，请检查剪贴板权限");
        }
      }),
      ...(indentSelection
        ? [indentEntry("indentCodeSelection", "自动缩进所选代码", indentSelection)]
        : []),
      ...(indentBlock ? [indentEntry("indentCodeBlock", "自动缩进整块代码", indentBlock)] : []),
    ];
    groups.push(
      codeActions.length === 1
        ? codeActions
        : [{ id: "code-actions", label: "代码块操作", children: codeActions }],
    );
  }
  const imageActions: EditorMenuItem[] = [];
  if (menu.imageView) {
    const image = menu.imageView;
    imageActions.push(
      entry("viewImage", "查看大图", () => {
        dismissMenu(true);
        if (!adapter.value?.openImageViewer(image)) toast.info("图片位置已变化，请重新选择图片");
      }),
    );
  }
  if (menu.imageMetadata) {
    const image = menu.imageMetadata;
    imageActions.push(
      entry(
        "editImageMetadata",
        "编辑图片信息",
        () => {
          dismissMenu(true);
          if (!adapter.value?.editImageMetadata(image))
            toast.info("请完成当前输入后，再编辑图片信息");
        },
        undefined,
        readOnly,
      ),
    );
  }
  if (menu.image) {
    const image = menu.image;
    imageActions.push(
      entry(
        "resizeImage",
        "调整图片大小",
        () => {
          dismissMenu(false);
          if (!adapter.value?.resizeImage(image)) toast.info("请完成当前编辑后，再调整图片大小");
        },
        undefined,
        readOnly,
      ),
    );
  }
  if (imageActions.length) {
    groups.push(
      imageActions.length === 1
        ? imageActions
        : [{ id: "image-actions", label: "图片操作", children: imageActions }],
    );
  }
  if (menu.headingLink) {
    const href = menu.headingLink;
    groups.push([
      entry("copyHeading", "复制标题链接", () => {
        dismissMenu(true);
        void copyLink(href);
      }),
    ]);
  }
  if (link) {
    const linkActions = [
      entry(
        "openLink",
        "打开链接",
        () => {
          dismissMenu(true, true);
          adapter.value?.activateLink(link.url, menu.tableLinkOrigin);
        },
        menu.linkAtSelection ? "Alt+Enter" : "Ctrl+点击",
      ),
      entry("copyLink", "复制链接地址", () => {
        dismissMenu(true);
        void copyLink(link.url);
      }),
      ...(menu.jumpToLinkDefinition
        ? [
            entry("jumpLinkDefinition", "跳到链接定义", () => {
              dismissMenu(true, true);
              if (!menu.jumpToLinkDefinition?.()) toast.info("链接位置已变化，请重新选择引用链接");
            }),
          ]
        : []),
      ...("from" in link
        ? [
            entry(
              "editLink",
              "编辑链接",
              () => {
                dismissMenu(true);
                if (!adapter.value || props.readOnly) return;
                if (!(menu.linkAtSelection && props.enableLinkPicker && props.mode === "inline")) {
                  adapter.value.setSelection(Math.min(link.to - 1, link.from + 1));
                }
                adapter.value.runCommand("link");
              },
              formatShortcut("link"),
              readOnly,
            ),
          ]
        : []),
    ];
    groups.push([{ id: "link-actions", label: "链接操作", children: linkActions }]);
  }
  const clipboardOptions = [
    ...(cellMarkdown
      ? [tableEntry(cellMarkdown, true)]
      : cell
        ? []
        : [command("copyMarkdown", "复制为 Markdown", "Ctrl+Shift+C", false)]),
    ...(cellHtmlCode
      ? [tableEntry(cellHtmlCode, true)]
      : !cell && !menu.image && !menu.imageView && props.mode === "inline"
        ? [command("copyHtmlCode", "复制为 HTML 代码", undefined, false)]
        : []),
    entry("pastePlain", "粘贴纯文本", () => void paste(true), "Ctrl+Shift+V", readOnly),
    ...(!cell && !menu.image && !menu.imageView && props.mode === "inline"
      ? [entry("pasteTable", "粘贴为表格", () => void pasteTable(), undefined, readOnly)]
      : []),
  ];
  groups.push([
    command("cut", "剪切", "Ctrl+X"),
    command("copy", "复制", "Ctrl+C", false),
    entry("paste", "粘贴", () => void paste(false), "Ctrl+V", readOnly),
    { id: "clipboard-options", label: "剪贴板选项", children: clipboardOptions },
  ]);
  const categories: EditorMenuNode[] = [
    { id: "text-format", label: "文字格式", children: formats },
  ];
  if (cell) {
    categories.push(command("link", "插入或编辑链接", formatShortcut("link")));
    const tableActions = actions.filter(
      (action) =>
        action !== cellMarkdown &&
        action !== cellHtmlCode &&
        action !== cellStyleScope &&
        action !== cellDeleteStyleScope,
    );
    for (const group of groupTableContextActions(tableActions)) {
      categories.push({
        id: group.id,
        label: group.label,
        children: group.actions.map((action) =>
          tableEntry(
            action,
            [
              "copy-table-markdown",
              "copy-table-html-code",
              "tidy-table-source",
              "select-table-block",
              "delete-table-block",
              "select-current-row",
              "select-current-column",
              "add-row-before",
              "add-column-before",
            ].includes(action.id),
          ),
        ),
      });
    }
  } else {
    const insert = [
      entry(
        "table",
        "插入表格…",
        () => {
          dismissMenu(true);
          insertTable();
        },
        formatShortcut("table"),
        readOnly,
      ),
      ...(props.pickLocalImages
        ? [
            entry(
              "localImages",
              "插入本地图片…",
              () => {
                dismissMenu(true);
                props.pickLocalImages?.();
              },
              "Ctrl+Shift+I",
              readOnly,
            ),
          ]
        : []),
      command("tableOfContents", "插入文档目录"),
      entry("insertSnippet", "插入片段…", openSnippetPicker, undefined, readOnly),
      command("footnote", "插入脚注"),
      command("frontMatter", "编辑 YAML 文档头"),
      ...(menu.callout
        ? [
            entry("callout", calloutTitles[menu.callout.action] + "…", () => {
              const callout = dismissMenu(true)?.callout;
              if (callout) openCalloutPicker(callout);
            }),
          ]
        : props.mode === "source"
          ? [command("callout", "插入提示块")]
          : []),
      command("inlineFormula", "插入行内公式"),
      command("formulaBlock", "插入公式块", "Ctrl+Shift+M"),
      command("mermaidBlock", "插入 Mermaid 图"),
      command("pageBreak", "插入分页符"),
      ...(link || menu.image || menu.imageView
        ? []
        : [
            command(
              "link",
              props.linkPicker && props.mode === "inline" ? "插入链接…" : "插入链接",
              formatShortcut("link"),
            ),
          ]),
      command("codeBlock", "代码块", "Ctrl+Shift+K"),
    ];
    const lists = [
      command("orderedList", "有序列表", "Ctrl+Shift+["),
      command("bulletList", "无序列表", "Ctrl+Shift+]"),
      command("taskList", "任务列表", "Ctrl+Shift+X"),
      command("taskStatus", "切换任务完成状态"),
    ];
    categories.push(
      { id: "insert", label: "插入", children: insert },
      { id: "lists", label: "列表", children: lists },
    );
    const paragraph: EditorMenuItem[] = [];
    if (deleteLine) {
      paragraph.push(
        entry(
          "deleteLine",
          props.mode === "inline" ? "删除当前句子或行" : "删除当前行",
          () => {
            dismissMenu(true);
            if (!deleteLine()) toast.info("当前位置无法删除句子或行，请检查选区");
          },
          structuralShortcutLabels.deleteLine,
          readOnly,
        ),
      );
    }
    if (props.mode === "inline") {
      const formatTypography = menu.formatTypography;
      if (formatTypography && !menu.codeActions) {
        const runTypography = (action: ChineseTypographyAction) => {
          dismissMenu(true);
          if (!formatTypography(action)) toast.info("当前没有可调整的正文，请检查选区");
        };
        formats.push(
          entry(
            "chineseSpacing",
            "添加中英文空格",
            () => runTypography("spacing"),
            undefined,
            readOnly,
          ),
          entry(
            "chineseCornerQuotes",
            "转换中文直角引号",
            () => runTypography("quotes"),
            undefined,
            readOnly,
          ),
        );
      }
      const runBlockAction = (action: EditorBlockAction) => {
        dismissMenu(true);
        if (blockAction?.(action)) return;
        toast.info(
          action === "before" || action === "after"
            ? "当前位置无法插入独立段落，请检查内容块和选区"
            : "无法在当前位置操作内容块，请检查选区",
        );
      };
      paragraph.push(
        ...(blockAction
          ? [
              entry(
                "selectBlock",
                "选择内容块",
                () => runBlockAction("select"),
                structuralShortcutLabels.selectBlock,
              ),
              entry(
                "deleteBlock",
                "删除内容块",
                () => runBlockAction("delete"),
                structuralShortcutLabels.deleteBlock,
                readOnly,
              ),
              entry(
                "paragraphBefore",
                "在前方插入段落",
                () => runBlockAction("before"),
                undefined,
                readOnly,
              ),
              entry(
                "paragraphAfter",
                "在后方插入段落",
                () => runBlockAction("after"),
                "Ctrl+Shift+Enter",
                readOnly,
              ),
            ]
          : []),
        command("moveBlockUp", "上移当前内容", "Alt+↑"),
        command("moveBlockDown", "下移当前内容", "Alt+↓"),
      );
    }
    if (paragraph.length) categories.push({ id: "paragraph", label: "段落", children: paragraph });
  }
  groups.push(categories);
  groups.push([entry("help", "使用说明", showHelp)]);
  return groups;
});

const paletteItems = computed(() => {
  const search = (replace: boolean) => {
    const menu = dismissMenu(true, true);
    adapter.value?.openSearch(replace, menu?.cell);
  };
  const history = (action: "undo" | "redo") => {
    dismissMenu(true, true);
    adapter.value?.[action]();
  };
  const readOnly = props.readOnly || Boolean(contextMenu.value?.cell?.readOnly);
  return [
    { id: "find", label: "查找正文", shortcut: "Ctrl+F", run: () => search(false) },
    ...(!readOnly
      ? [
          { id: "replace", label: "替换正文", shortcut: "Ctrl+H", run: () => search(true) },
          { id: "undo", label: "撤销", shortcut: "Ctrl+Z", run: () => history("undo") },
          { id: "redo", label: "重做", shortcut: "Ctrl+Y", run: () => history("redo") },
        ]
      : []),
    ...(props.commands ?? []).map((action) => ({
      ...action,
      run: () => {
        dismissMenu(false);
        void nextTick(action.run);
      },
    })),
    ...menuGroups.value
      .flat()
      .flatMap((item) => (item.children ? item.children : [item]))
      .filter((item) => !item.disabled),
  ];
});

function captureVisiblePosition() {
  // A compact pane hidden by CSS reports zero scroll, even if it is scrolled when visible.
  return host.value?.getClientRects().length ? (adapter.value?.capturePosition() ?? null) : null;
}

function rememberVisiblePosition() {
  const current = adapter.value;
  const position = captureVisiblePosition();
  if (position && current && current.captureMarkdown() !== null && identity?.documentKey) {
    emit(
      "rememberPosition",
      position,
      current.getSourceValue(),
      identity,
      props.mode,
      props.writingView ?? { focus: false, typewriter: false },
      !!props.reading,
    );
  }
}

function moveOutlineSection(
  request: OutlineSectionMove,
  expectedMarkdown: string,
  documentKey: string,
): EditorOutlineMoveResult {
  if (
    identity?.documentKey !== documentKey ||
    props.documentKey !== documentKey ||
    props.readOnly ||
    contextMenu.value ||
    commandContext.value ||
    helpContext.value ||
    imageResize.value ||
    imageView.value ||
    imageMetadata.value ||
    linkPick.value
  ) {
    return { status: "stale" };
  }
  return adapter.value?.moveOutlineSection(request, expectedMarkdown) ?? { status: "stale" };
}

onBeforeUnmount(() => {
  rememberVisiblePosition();
  adapter.value?.destroy();
  adapter.value = null;
});

function followReadingLink(event: MouseEvent) {
  if (
    !props.reading ||
    props.navigationLocked ||
    !props.readOnly ||
    props.mode !== "inline" ||
    event.defaultPrevented ||
    event.button !== 0 ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    event.shiftKey ||
    !(event.target instanceof Element) ||
    window.getSelection()?.isCollapsed === false
  )
    return;
  const anchor = event.target.closest<HTMLElement>(
    ".cm-md-link:not(.cm-md-link-danger)[data-href], .cm-table-cell-preview a[data-href]",
  );
  const href = anchor?.dataset.href;
  if (!href || !isNavigableEditorLink(props.notePath ?? "", href)) return;
  event.preventDefault();
  event.stopPropagation();
  adapter.value?.activateLink(href);
}

defineExpose({
  paragraphStyle,
  setParagraphStyle: (value: string) => {
    if (!adapter.value?.setParagraphStyle(value)) toast.error("当前选区无法转换为这个段落样式");
  },
  focus: () => adapter.value?.focus(),
  undo: () => adapter.value?.undo(),
  redo: () => adapter.value?.redo(),
  insertText: (text: string) => adapter.value?.insertText(text),
  prepareInsertion: (point?: { x: number; y: number }) =>
    adapter.value?.prepareInsertion(point) ?? null,
  getSelection: () => adapter.value?.getSelection() ?? null,
  setSelection: (from: number, to?: number) => adapter.value?.setSelection(from, to),
  hasEditingOverlay,
  openSearch: (replace: boolean) => adapter.value?.openSearch(replace),
  revealSearchMatch: (match: SearchContentMatch) =>
    adapter.value?.revealSearchMatch(match) ?? false,
  getValue: () => adapter.value?.getValue() ?? "",
  captureMarkdown: () => adapter.value?.captureMarkdown() ?? null,
  capturePosition: captureVisiblePosition,
  captureNavigationPosition: () =>
    host.value?.getClientRects().length
      ? (adapter.value?.captureNavigationPosition() ?? null)
      : null,
  restoreNavigationPosition: (position: EditorNavigationPosition) =>
    adapter.value?.restoreNavigationPosition(position) ?? false,
  rememberVisiblePosition,
  jumpToAnchor: (fragment: string) => adapter.value?.jumpToAnchor(fragment),
  navigateToPosition: (position: number) => adapter.value?.navigateToPosition(position) ?? false,
  prepareHeadingNavigation: (deferReadingPosition = false) =>
    adapter.value?.prepareHeadingNavigation(deferReadingPosition) ?? null,
  moveOutlineSection,
  insertTable,
  rememberToolbarOrigin: (previous: EventTarget | null) =>
    adapter.value?.rememberToolbarOrigin(previous),
  insertLinkFromToolbar: () => adapter.value?.insertLinkFromToolbar(),
  insertTableFromToolbar,
  showHelp,
  showCommandPalette,
});
</script>

<template>
  <div
    ref="host"
    class="editor-host"
    :class="{ reading }"
    @click.capture="followReadingLink"
    :style="{ height }"
    @keydown.capture="editorUtilityShortcut"
  />
  <EditorLinkPreview
    :host="host"
    :enabled="mode === 'inline' && !readOnly && !hasEditingOverlay"
    :document-key="documentKey"
    :revision="modelValue"
    :resolve-link="resolveLinkPreview"
  />

  <EditorContextMenu
    v-if="contextMenu && !commandContext"
    :key="contextMenu.id"
    :x="contextMenu.x"
    :y="contextMenu.y"
    :groups="menuGroups"
    :link-url="contextMenu.link?.url"
    @dismiss="dismissMenu"
  />
  <EditorCommandPalette
    v-if="commandContext"
    :items="paletteItems"
    :initial-query="initialCommand"
    :line-count="commandContext.lineCount"
    @select="selectPaletteCommand"
    @preview-line="commandContext?.previewLine($event)"
    @select-line="selectPaletteLine"
    @close="closeCommandPalette"
  />
  <EditorHelpDialog
    v-if="helpContext"
    :initial-topic="helpContext.topic"
    :format-shortcuts="app.editorFormatShortcuts"
    @close="closeHelp"
  />
  <CalloutKindDialog
    v-if="calloutRequest"
    :title="calloutTitles[calloutRequest.action]"
    :kind="calloutRequest.kind"
    :insert="calloutRequest.action === 'insert'"
    @apply="applyCalloutKind"
    @close="closeCalloutPicker"
  />
  <SnippetDialog
    v-if="snippetRequest"
    :title="snippetNoteTitle(notePath)"
    :selection="snippetRequest.selection"
    @close="closeSnippetPicker"
    @insert="insertSnippet"
  />
  <ImageSizeDialog
    v-if="imageResize"
    :image="imageResize"
    @close="closeImageResize"
    @apply="applyImageResize"
  />
  <NoteImageViewer
    v-if="imageView"
    :items="imageView.items"
    :initial-index="imageView.initialIndex"
    @close="closeImageView"
  />
  <ImageMetadataDialog v-if="imageMetadata" :request="imageMetadata" @close="closeImageMetadata" />
  <LinkPickerDialog
    v-if="linkPick"
    :source-path="notePath"
    :text="linkPick.request.text"
    :href="linkPick.request.href"
    :notes="linkPick.catalog.notes"
    :load-headings="loadLinkHeadings"
    :pick-attachment="linkPick.catalog.pickAttachment"
    @close="closeLinkPicker"
    @apply="applyLinkPick"
  />
</template>

<style scoped>
.editor-host {
  min-height: 0;
  overflow: hidden;
  background: var(--color-surface);
}
</style>

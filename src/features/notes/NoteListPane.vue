<script setup lang="ts">
import { computed, shallowRef, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { useRowWindow } from "./row-window";
import ContextActions from "@/components/ui/ContextActions.vue";
import { copyLocation, diskPath, markdownLink, menuPoint } from "./file-actions";
import ActionMenu from "@/components/ui/ActionMenu.vue";
import AppIcon from "@/components/ui/AppIcon.vue";
import BaseDialog from "@/components/ui/BaseDialog.vue";
import ConfirmDialog from "@/components/ui/ConfirmDialog.vue";
import RecoveryReview from "./RecoveryReview.vue";
import SelectionReview from "@/features/export/SelectionReview.vue";
import OrganizeDialog from "./OrganizeDialog.vue";
import type { OrganizeRequest } from "./organization";
import { markdownToClipboardHtml } from "@/features/editor/markdown/rich-clipboard";
import { flushActiveTableEdit } from "@/features/editor/markdown/table-widget";
import { normalizeApiError } from "@/services/ipc";
import { noteService } from "@/services/note.service";
import ScreenshotSearch from "./ScreenshotSearch.vue";
import { searchKeyword } from "@/services/search.service";
import { useNoteSessionStore } from "@/stores/note-session";
import { useToastStore } from "@/stores/toast";
import { useWorkspaceStore, type FolderNode } from "@/stores/workspace";
import type {
  NoteSummary,
  RecoveryDraft,
  SearchHit,
  SearchContentMatch,
  SearchOptions,
  SearchTextRange,
  TrashItem,
} from "@/types/api";
import {
  builtinNoteTemplates,
  noteTemplateService,
  renderNoteTemplate,
  type CreatedFromTemplate,
} from "./note-templates";

interface HighlightPart {
  text: string;
  match: boolean;
}

const props = defineProps<{ rowsHidden?: boolean }>();
const workspace = useWorkspaceStore();
const listHost = ref<HTMLElement | null>(null);
const virtualList = computed(() => workspace.visibleNotes.length > 160);
const windowRows = useRowWindow(
  listHost,
  () => (props.rowsHidden ? 0 : workspace.visibleNotes.length),
  88,
  ".note-item",
);
const rows = computed(() => {
  if (props.rowsHidden) return [];
  const notes = workspace.visibleNotes;
  return virtualList.value ? windowRows.indices.value.map((i) => notes[i]!) : notes;
});
async function revealListNote() {
  if (!virtualList.value || props.rowsHidden) return;
  const i = workspace.visibleNotes.findIndex(
    (note) => note.relativePath === workspace.selectedPath,
  );
  await nextTick();
  await windowRows.reveal(i < 0 ? 0 : i);
}
watch(
  [
    () => workspace.selectedPath,
    () => workspace.selectedFolder,
    () => workspace.viewMode,
    () => props.rowsHidden,
  ],
  () => void revealListNote(),
  { flush: "post" },
);
const session = useNoteSessionStore();
const toast = useToastStore();

const emit = defineEmits<{
  "opened-screenshot": [match: SearchContentMatch, path: string, id: string, root: string];
  "opened-from-search": [hit: SearchHit, workspaceId: string, root: string, generation: number];
  "opened-note": [];
  locate: [path: string];
  duplicate: [];
  history: [];
  "created-from-template": [document: CreatedFromTemplate];
}>();
const searchInput = ref(workspace.viewMode === "search" ? workspace.searchQuery : "");
const screenshotOpen = ref(false);
const canSearchScreenshots = computed(
  () => workspace.configured && !["trash", "recovery"].includes(workspace.viewMode),
);
async function openScreenshot(hit: { relativePath: string; contentMatch: SearchContentMatch }) {
  const id = workspace.currentWorkspaceId;
  const root = workspace.root;
  if (!id || !root || session.exitLocked) return;
  if (await openNote(hit.relativePath)) {
    screenshotOpen.value = false;
    emit("opened-screenshot", hit.contentMatch, hit.relativePath, id, root);
  }
}
const searchBox = ref<HTMLInputElement | null>(null);
const searchFocused = ref(false);
const searchTimer = ref<number | null>(null);
const searchToggles = [
  { key: "caseSensitive", label: "区分大小写", symbol: "Aa" },
  { key: "wholeWord", label: "整词匹配", symbol: "Ab" },
  { key: "regexp", label: "正则表达式", symbol: ".*" },
] as const;
const invalidSearch = computed(() => workspace.searchError?.code === "INVALID_ARGUMENT");
const pane = ref<HTMLElement | null>(null);
let openingSearchResult = false;
const createTarget = ref<{ id: string | null; root: string | null } | null>(null);
const createTitle = ref("");
const createTitleInput = ref<HTMLInputElement | null>(null);
const createParent = ref("Inbox");
const createError = ref("");
const creating = ref(false);
const templateChoice = ref("");
const templateNow = ref(new Date());
const templateEntries = ref<Awaited<ReturnType<typeof noteTemplateService.list>>>([]);
const templateLoading = ref(false);
const templateError = ref("");
const templateReading = ref(false);
const templateReadError = ref("");
const openingTemplateFolder = ref(false);
const localTemplate = ref<{ id: string; path: string; markdown: string } | null>(null);
const templatePreview = ref<HTMLElement | null>(null);
let templateListRequest = 0;
let templateReadRequest = 0;
const organization = shallowRef<OrganizeRequest | null>(null);
const selectionMode = ref<"move" | "delivery" | null>(null);
const selectingNotes = computed(() => !!selectionMode.value);
const delivery = shallowRef<{ workspaceId: string; workspaceRoot: string; paths: string[] } | null>(
  null,
);
function previewDelivery() {
  const { currentWorkspaceId, root } = workspace;
  if (
    !currentWorkspaceId ||
    !root ||
    session.exitLocked ||
    batchPaths.value.length < 2 ||
    batchPaths.value.length > 48
  )
    return;
  delivery.value = {
    workspaceId: currentWorkspaceId,
    workspaceRoot: root,
    paths: [...batchPaths.value],
  };
}
const batchPaths = ref<string[]>([]);
function stopSelecting() {
  delivery.value = null;
  selectionMode.value = null;
  batchPaths.value = [];
}
function organize(mode: OrganizeRequest["mode"], paths: string[]) {
  menu.value = null;
  organization.value = { mode, paths: [...paths] };
}
interface NoteTarget {
  note: NoteSummary;
  workspaceId: string;
  root: string;
}
const deleteTarget = ref<NoteTarget | null>(null);
const menu = shallowRef<(NoteTarget & { x: number; y: number }) | null>(null);
const rebuilding = ref(false);

const emptyTrashTarget = ref<{ id: string; root: string; ids: string[] } | null>(null);
const emptyTrashBusy = ref(false);
const emptyTrashError = ref("");
watch(
  () => [workspace.currentWorkspaceId, workspace.root, workspace.viewMode],
  () => {
    emptyTrashTarget.value = null;
    emptyTrashError.value = "";
  },
);
async function prepareEmptyTrash() {
  const id = workspace.currentWorkspaceId,
    root = workspace.root;
  if (!id || !root || emptyTrashBusy.value || session.exitLocked) return;
  emptyTrashBusy.value = true;
  emptyTrashError.value = "";
  try {
    const items = await noteService.listTrash(id);
    if (
      workspace.currentWorkspaceId !== id ||
      workspace.root !== root ||
      workspace.viewMode !== "trash"
    )
      return;
    workspace.trashItems = items;
    if (items.length) emptyTrashTarget.value = { id, root, ids: items.map((item) => item.trashId) };
  } catch (error) {
    if (
      workspace.currentWorkspaceId === id &&
      workspace.root === root &&
      workspace.viewMode === "trash"
    ) {
      emptyTrashError.value = `无法读取回收站：${errorMessage(error)}`;
    }
  } finally {
    emptyTrashBusy.value = false;
  }
}
async function confirmEmptyTrash() {
  const target = emptyTrashTarget.value;
  if (!target || emptyTrashBusy.value || session.exitLocked) return;
  if (
    target.id !== workspace.currentWorkspaceId ||
    target.root !== workspace.root ||
    workspace.viewMode !== "trash"
  ) {
    emptyTrashTarget.value = null;
    toast.error("工作区已变化，请重新确认清空范围");
    return;
  }
  emptyTrashBusy.value = true;
  emptyTrashError.value = "";
  const current = () =>
    target.id === workspace.currentWorkspaceId && target.root === workspace.root;
  try {
    const removed = await noteService.emptyTrash(target.ids, target.id, target.root);
    if (current()) {
      workspace.trashItems = workspace.trashItems.filter(
        (item) => !target.ids.includes(item.trashId),
      );
      toast.success(`已永久清理 ${removed} 条回收站笔记`);
    }
  } catch (error) {
    const message = `清空回收站失败：${errorMessage(error)}`;
    toast.error(message);
    if (current()) emptyTrashError.value = message;
  } finally {
    emptyTrashTarget.value = null;
    try {
      const items = await noteService.listTrash(target.id);
      if (current()) workspace.trashItems = items;
    } catch (error) {
      if (current()) emptyTrashError.value += ` 刷新失败：${errorMessage(error)}`;
    }
    emptyTrashBusy.value = false;
  }
}

const workspaceFolders = computed(() => {
  const list: Array<{ path: string; label: string }> = [{ path: "", label: "根目录" }];
  const walk = (nodes: FolderNode[], prefix: string) => {
    for (const node of nodes) {
      list.push({ path: node.path, label: `${prefix}${node.name}` });
      walk(node.children, `${prefix}${node.name} / `);
    }
  };
  walk(workspace.folderTree, "");
  return list;
});

const createFolders = computed(() =>
  workspaceFolders.value.some((folder) => folder.path === "Inbox")
    ? workspaceFolders.value
    : [...workspaceFolders.value, { path: "Inbox", label: "Inbox" }],
);

const chosenTemplate = computed(() => {
  const id = templateChoice.value;
  if (localTemplate.value?.id === id) return localTemplate.value;
  const builtin = builtinNoteTemplates.find((item) => item.id === id);
  return builtin ? { id, path: null, markdown: builtin.markdown } : null;
});

const preparedTemplate = computed(() => {
  if (!chosenTemplate.value) return { preview: null, error: "" };
  try {
    return {
      preview: renderNoteTemplate(chosenTemplate.value.markdown, {
        title: createTitle.value.trim(),
        now: templateNow.value,
      }),
      error: "",
    };
  } catch (error) {
    return { preview: null, error: errorMessage(error) };
  }
});
const previewLimit = 12_000;

const selectedLocalEntry = computed(() =>
  templateEntries.value.find(({ path }) => localTemplateId(path) === templateChoice.value),
);

function localTemplateId(path: string): string {
  return `local:${path}`;
}

async function readSelectedTemplate() {
  const request = ++templateReadRequest;
  const target = createTarget.value;
  const id = templateChoice.value;
  const entry = selectedLocalEntry.value;
  localTemplate.value = null;
  templateReadError.value = "";
  templateReading.value = false;
  if (!target || !id.startsWith("local:")) return;
  if (!entry) {
    templateReadError.value = "所选模板已不在列表中，请重新选择";
    return;
  }
  const isCurrent = () =>
    createTarget.value === target && templateChoice.value === id && request === templateReadRequest;
  templateReading.value = true;
  try {
    const markdown = await noteTemplateService.read(entry.path);
    if (isCurrent()) localTemplate.value = { id, path: entry.path, markdown };
  } catch (error) {
    if (isCurrent()) templateReadError.value = `无法读取模板：${errorMessage(error)}`;
  } finally {
    if (isCurrent()) templateReading.value = false;
  }
}

watch(
  templateChoice,
  () => {
    createError.value = "";
    void readSelectedTemplate();
  },
  { flush: "sync" },
);

async function refreshTemplates() {
  const target = createTarget.value;
  if (!target || templateLoading.value || creating.value) return;
  const request = ++templateListRequest;
  const isCurrent = () => createTarget.value === target && request === templateListRequest;
  templateLoading.value = true;
  templateError.value = "";
  try {
    const entries = await noteTemplateService.list();
    if (!isCurrent()) return;
    templateEntries.value = entries;
    if (!creating.value) await readSelectedTemplate();
  } catch (error) {
    if (isCurrent()) templateError.value = `无法加载本地模板：${errorMessage(error)}`;
  } finally {
    if (isCurrent()) templateLoading.value = false;
  }
}

async function openTemplateFolder() {
  const target = createTarget.value;
  if (!target || openingTemplateFolder.value || creating.value) return;
  openingTemplateFolder.value = true;
  templateError.value = "";
  try {
    await noteTemplateService.openFolder();
  } catch (error) {
    if (createTarget.value === target)
      templateError.value = `无法打开模板文件夹：${errorMessage(error)}`;
  } finally {
    if (createTarget.value === target) openingTemplateFolder.value = false;
  }
}

watch(
  [templatePreview, preparedTemplate],
  ([host, { preview }]) => {
    if (!host) return;
    const shadow = host.shadowRoot ?? host.attachShadow({ mode: "open" });
    const style = host.ownerDocument.createElement("style");
    style.textContent = `
      :host { display: block; font-size: 13px; line-height: 1.6; }
      article > :first-child { margin-top: 0; }
      article > :last-child { margin-bottom: 0; }
      h1, h2, h3, h4, h5, h6 { margin: .55em 0 .25em; line-height: 1.3; }
      h1 { font-size: 1.4em; } h2 { font-size: 1.2em; }
      ul, ol { padding-inline-start: 1.4em; }
      pre { white-space: pre-wrap; }
      table { border-collapse: collapse; }
      th, td, blockquote { border: 1px solid var(--color-border); padding: .2em .5em; }
    `;
    const article = host.ownerDocument.createElement("article");
    article.innerHTML = preview
      ? markdownToClipboardHtml(preview.markdown.slice(0, previewLimit))
      : "";
    for (const link of article.querySelectorAll("a[href]")) link.removeAttribute("href");
    shadow.replaceChildren(style, article);
  },
  { flush: "post" },
);

function cancelSearchTimer() {
  if (searchTimer.value === null) return;
  window.clearTimeout(searchTimer.value);
  searchTimer.value = null;
}

watch(
  searchInput,
  (value) => {
    cancelSearchTimer();
    if (!searchKeyword(value, workspace.searchOptions)) {
      void workspace.runSearch("");
      return;
    }
    workspace.invalidateSearchResults();
    const { currentWorkspaceId, root, selectedFolder } = workspace;
    searchTimer.value = window.setTimeout(() => {
      searchTimer.value = null;
      if (
        workspace.configured &&
        workspace.currentWorkspaceId === currentWorkspaceId &&
        workspace.root === root &&
        workspace.selectedFolder === selectedFolder
      ) {
        void workspace.runSearch(value);
      }
    }, 250);
  },
  { flush: "sync" },
);

watch(
  () => workspace.viewMode,
  (mode) => {
    if (mode !== "search") searchInput.value = "";
    if (mode === "trash" || mode === "recovery") {
      searchFocused.value = false;
      screenshotOpen.value = false;
    }
    menu.value = null;
  },
);

watch([() => workspace.currentWorkspaceId, () => workspace.root], () => {
  searchInput.value = "";
  screenshotOpen.value = false;
  deleteTarget.value = null;
  if (!creating.value) createTarget.value = null;
  organization.value = null;
  stopSelecting();
  menu.value = null;
});

watch(
  () => workspace.selectedFolder,
  () => (searchInput.value = ""),
);

function formatDate(iso: string | null): string {
  if (!iso) return "未知时间";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "未知时间";
  return date.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function errorMessage(error: unknown): string {
  return normalizeApiError(error).message;
}

function highlightParts(text: string, exact?: SearchTextRange): HighlightPart[] {
  if (
    exact &&
    Number.isInteger(exact.from) &&
    Number.isInteger(exact.to) &&
    exact.from >= 0 &&
    exact.to > exact.from &&
    exact.to <= text.length
  ) {
    return [
      { text: text.slice(0, exact.from), match: false },
      { text: text.slice(exact.from, exact.to), match: true },
      { text: text.slice(exact.to), match: false },
    ];
  }
  // Advanced matching is evaluated against the indexed source by the backend.
  if (Object.values(workspace.searchOptions).some(Boolean)) return [{ text, match: false }];
  const keyword = workspace.searchQuery;
  if (!keyword) return [{ text, match: false }];
  const lower = text.toLowerCase();
  const needle = keyword.toLowerCase();
  // An expanded lowercase character such as İ still occupies one source character.
  const original: Array<{ from: number; to: number }> = [];
  if (lower.length !== text.length) {
    let from = 0;
    for (const character of text) {
      const to = from + character.length;
      for (let index = 0; index < character.toLowerCase().length; index += 1) {
        original.push({ from, to });
      }
      from = to;
    }
  }
  const parts: HighlightPart[] = [];
  let cursor = 0;
  for (let index = lower.indexOf(needle); index >= 0;) {
    const next = index + needle.length;
    const from = Math.max(cursor, original[index]?.from ?? index);
    const to = original[next - 1]?.to ?? next;
    index = lower.indexOf(needle, next);
    if (to <= cursor) continue;
    if (from > cursor) parts.push({ text: text.slice(cursor, from), match: false });
    parts.push({ text: text.slice(from, to), match: true });
    cursor = to;
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor), match: false });
  return parts;
}

function finishTableEdit(): boolean {
  if (flushActiveTableEdit()) return true;
  toast.error("表格单元格仍有未提交的编辑，请完成输入后重试。");
  return false;
}

async function chooseRoot() {
  if (!finishTableEdit()) return;
  const selected = await workspace.chooseRoot();
  if (!selected && workspace.error) toast.error(workspace.error.message);
}

async function openNote(relativePath: string, announce = true) {
  if (session.loading || session.exitLocked || !finishTableEdit()) return false;
  const { currentWorkspaceId: id, root } = workspace;
  if (!id || !root) return false;
  if (
    session.path !== relativePath ||
    session.workspaceId !== id ||
    session.workspaceRoot !== root
  ) {
    const opened = await session.open(relativePath, id);
    if (id !== workspace.currentWorkspaceId || root !== workspace.root) return false;
    if (!opened) {
      toast.error(session.saveError?.message ?? "无法打开笔记");
      return false;
    }
  }
  if (
    session.workspaceId !== id ||
    session.workspaceRoot !== root ||
    session.path !== relativePath ||
    session.loading ||
    session.exitLocked
  )
    return false;
  workspace.selectNote(relativePath);
  if (announce) emit("opened-note");
  return true;
}

async function focusSearch() {
  if (!finishTableEdit()) return;
  if (
    workspace.selectedFolder ||
    workspace.viewMode === "trash" ||
    workspace.viewMode === "recovery"
  ) {
    workspace.selectFolder(null);
  }
  await nextTick();
  searchBox.value?.focus();
  searchBox.value?.select();
}

async function focusArticleList() {
  const workspaceId = workspace.currentWorkspaceId;
  const root = workspace.root;
  await nextTick();
  if (workspace.currentWorkspaceId !== workspaceId || workspace.root !== root) return;
  await revealListNote();
  const target =
    pane.value?.querySelector<HTMLButtonElement>(".note-item.active") ??
    pane.value?.querySelector<HTMLButtonElement>(".note-item") ??
    searchBox.value ??
    pane.value;
  target?.focus();
}

async function openSearchResult(hit: SearchHit) {
  const { currentWorkspaceId, root, selectedFolder, searchQuery, searchGeneration } = workspace;
  const current = () =>
    !session.exitLocked &&
    workspace.currentWorkspaceId === currentWorkspaceId &&
    workspace.root === root &&
    workspace.selectedFolder === selectedFolder &&
    workspace.viewMode === "search" &&
    workspace.searchGeneration === searchGeneration &&
    workspace.searchHits.includes(hit) &&
    workspace.searchQuery === searchQuery &&
    searchKeyword(searchInput.value, workspace.searchOptions) === searchQuery;
  if (!currentWorkspaceId || !root || session.loading || !current()) return;
  if (!(await openNote(hit.relativePath, false)) || !current()) return;
  emit("opened-note");
  emit("opened-from-search", hit, currentWorkspaceId, root, searchGeneration);
}

async function openFirstSearchResult(event: KeyboardEvent) {
  if (
    event.isComposing ||
    event.keyCode === 229 ||
    event.repeat ||
    openingSearchResult ||
    session.exitLocked
  )
    return;
  const query = searchKeyword(searchInput.value, workspace.searchOptions);
  if (!query) return;
  event.preventDefault();
  if (!finishTableEdit()) return;
  cancelSearchTimer();
  openingSearchResult = true;
  try {
    const search = workspace.runSearch(query);
    const { searchGeneration, currentWorkspaceId, root, selectedFolder } = workspace;
    await search;
    if (
      workspace.searchGeneration !== searchGeneration ||
      workspace.currentWorkspaceId !== currentWorkspaceId ||
      workspace.root !== root ||
      workspace.selectedFolder !== selectedFolder ||
      searchKeyword(searchInput.value, workspace.searchOptions) !== query ||
      workspace.searchQuery !== query ||
      session.exitLocked
    )
      return;
    const first = workspace.searchHits[0];
    if (first) await openSearchResult(first);
  } finally {
    openingSearchResult = false;
  }
}

function searchFocusOut(event: FocusEvent) {
  if (
    event.currentTarget instanceof HTMLElement &&
    event.relatedTarget instanceof Node &&
    event.currentTarget.contains(event.relatedTarget)
  )
    return;
  searchFocused.value = false;
}

function toggleSearchOption(key: keyof SearchOptions) {
  cancelSearchTimer();
  void workspace.toggleSearchOption(key, searchInput.value);
}

function clearSearchInput() {
  searchInput.value = "";
  searchBox.value?.focus();
}

async function promptCreate(parent?: string) {
  if (createTarget.value || session.exitLocked) return;
  if (!workspace.configured) {
    void chooseRoot();
    return;
  }
  if (!finishTableEdit()) return;
  createTitle.value = "未命名笔记";
  createError.value = "";
  createParent.value = parent ?? workspace.selectedFolder ?? "Inbox";
  templateChoice.value = "";
  localTemplate.value = null;
  templateEntries.value = [];
  templateLoading.value = false;
  templateReading.value = false;
  openingTemplateFolder.value = false;
  templateError.value = "";
  templateReadError.value = "";
  templateNow.value = new Date();
  createTarget.value = { id: workspace.currentWorkspaceId, root: workspace.root };
  void refreshTemplates();
  await nextTick();
  createTitleInput.value?.focus();
  createTitleInput.value?.select();
}

function cancelCreate() {
  if (!creating.value) createTarget.value = null;
}

async function submitCreate() {
  const target = createTarget.value;
  if (!target || creating.value || session.exitLocked || !finishTableEdit()) return;
  const isCurrentWorkspace = () =>
    workspace.currentWorkspaceId === target.id && workspace.root === target.root;
  const isCurrentTarget = () => createTarget.value === target && isCurrentWorkspace();
  if (!isCurrentTarget()) return;
  const title = createTitle.value.trim();
  if (!title) {
    createError.value = "请输入标题";
    return;
  }
  const parent = createParent.value === "Inbox" ? null : createParent.value;
  const selected = chosenTemplate.value;
  const prepared = preparedTemplate.value.preview;
  if (templateChoice.value && (!selected || !prepared)) return;
  const previous = { path: session.path, id: session.workspaceId, root: session.workspaceRoot };
  creating.value = true;
  createError.value = "";
  try {
    if (selected?.path) {
      try {
        const markdown = await noteTemplateService.read(selected.path);
        if (!isCurrentTarget() || session.exitLocked) return;
        if (markdown !== selected.markdown) {
          localTemplate.value = { ...selected, path: selected.path, markdown };
          createError.value = "模板文件已更新，请查看预览后再次创建";
          return;
        }
      } catch (error) {
        if (isCurrentTarget()) {
          localTemplate.value = null;
          templateReadError.value = `无法读取模板：${errorMessage(error)}`;
        }
        return;
      }
    }
    if (
      session.path !== previous.path ||
      session.workspaceId !== previous.id ||
      session.workspaceRoot !== previous.root
    ) {
      createError.value = "当前笔记已切换，请重新确认创建";
      return;
    }
    if (!(await (previous.path ? session.flushUntilClean() : session.close()))) {
      createError.value = "当前笔记尚未保存，请保存后重试";
      return;
    }
    if (!isCurrentTarget() || session.exitLocked) return;
    if (
      session.path !== previous.path ||
      session.workspaceId !== previous.id ||
      session.workspaceRoot !== previous.root
    ) {
      createError.value = "当前笔记已切换，请重新确认创建";
      return;
    }
    const document = await workspace.createNote(parent, title, prepared?.markdown);
    if (!isCurrentTarget()) return;
    const opened = await session.open(document.relativePath, target.id);
    if (!isCurrentTarget()) return;
    createTarget.value = null;
    if (opened) {
      toast.success("已新建笔记");
      emit("opened-note");
    } else if (!session.exitLocked) {
      toast.error(session.saveError?.message ?? "笔记已创建，但暂时无法打开");
    }
    if (
      opened &&
      (!prepared || prepared.cursor !== null) &&
      target.id &&
      target.root &&
      (!prepared || document.content === prepared.markdown)
    ) {
      await nextTick();
      if (
        isCurrentWorkspace() &&
        !session.exitLocked &&
        session.path === document.relativePath &&
        session.workspaceId === target.id &&
        session.workspaceRoot === target.root &&
        session.content === document.content
      ) {
        emit("created-from-template", {
          path: document.relativePath,
          workspaceId: target.id,
          root: target.root,
          markdown: document.content,
          cursor: prepared?.cursor ?? document.content.replace(/\r\n?/g, "\n").length,
        });
      }
    }
  } catch (error) {
    if (!isCurrentTarget()) return;
    createError.value = `新建失败：${errorMessage(error)}`;
    if (workspace.selectedPath) await session.open(workspace.selectedPath, target.id);
  } finally {
    if (!isCurrentTarget()) createTarget.value = null;
    creating.value = false;
  }
}

function handleNoteAction(event: MouseEvent | KeyboardEvent, note: NoteSummary) {
  const { currentWorkspaceId: workspaceId, root } = workspace;
  if (!workspaceId || !root || session.exitLocked || session.loading) return;
  const target = { note, workspaceId, root };
  if (event instanceof KeyboardEvent && !event.shiftKey) {
    if (event.key === "F2") organize("rename", [note.relativePath]);
    else if (event.key === "Delete") deleteTarget.value = target;
    return;
  }
  menu.value = { ...menuPoint(event), ...target };
}

function sameTarget(target: NoteTarget) {
  return (
    target.workspaceId === workspace.currentWorkspaceId &&
    target.root === workspace.root &&
    !session.exitLocked
  );
}
function organizeRequest(request: OrganizeRequest) {
  organization.value = request;
}
async function act(
  action:
    | "open"
    | "reader"
    | "pin"
    | "rename"
    | "move"
    | "locate"
    | "duplicate"
    | "history"
    | "link"
    | "path"
    | "reveal"
    | "trash",
  target: NoteTarget | null = menu.value,
) {
  menu.value = null;
  if (!target) return;
  if (!sameTarget(target)) {
    toast.error("工作区已变化，请重新右击笔记");
    return;
  }
  const { root, workspaceId, note } = target;
  const path = note.relativePath;
  try {
    switch (action) {
      case "open":
        await openNote(path);
        break;
      case "reader":
        if (!finishTableEdit()) return;
        if (
          session.workspaceId === workspaceId &&
          session.path === path &&
          !(await session.flushUntilClean())
        ) {
          toast.error("请先保存正在编辑的笔记");
          return;
        }
        if (!sameTarget(target)) return;
        if (
          session.openSessions.some(
            (t) => t.workspaceId === workspaceId && t.path === path && t.dirty,
          )
        ) {
          toast.error("请先保存该笔记再在独立窗口查看");
          return;
        }
        await noteService.openReader(path, workspaceId, root);
        break;
      case "pin":
        await workspace.setPinned(path, !note.pinned);
        if (sameTarget(target)) toast.success(note.pinned ? "已取消置顶" : "已置顶");
        break;
      case "rename":
      case "move":
        organize(action, [path]);
        break;
      case "history":
      case "duplicate":
        if (await openNote(path)) {
          await nextTick();
          if (sameTarget(target) && session.path === path && session.workspaceId === workspaceId) {
            if (action === "history") emit("history");
            else emit("duplicate");
          }
        }
        break;
      case "link":
        await copyLocation(
          markdownLink(
            session.workspaceId === workspaceId && session.workspaceRoot === root
              ? session.path
              : null,
            path,
          ),
          "Markdown 链接",
        );
        break;
      case "path":
        await copyLocation(diskPath(root, path), "文件路径");
        break;
      case "reveal":
        await noteService.reveal(path, workspaceId, root);
        break;
      case "locate":
        emit("locate", path);
        break;
      case "trash":
        deleteTarget.value = target;
        break;
    }
  } catch (error) {
    toast.error(
      (action === "reveal" ? "无法在资源管理器中显示：" : "操作失败：") + errorMessage(error),
    );
  }
}

async function confirmDelete() {
  const target = deleteTarget.value;
  deleteTarget.value = null;
  if (!target || !sameTarget(target) || !finishTableEdit()) return;
  try {
    await session.trashDocument(target.note.relativePath, target.workspaceId, target.root);
    if (sameTarget(target)) toast.info("已移入回收站，可在回收站中恢复");
  } catch (error) {
    toast.error("删除失败：" + errorMessage(error));
  }
}

async function restore(item: TrashItem) {
  if (!finishTableEdit()) return;
  const closed = await session.close();
  if (!closed) {
    toast.error("当前笔记尚未保存，无法恢复笔记");
    return;
  }
  try {
    const document = await workspace.restoreNote(item.trashId);
    workspace.selectNote(document.relativePath);
    await session.open(document.relativePath);
    toast.success("笔记已恢复");
  } catch (error) {
    toast.error(`恢复失败：${errorMessage(error)}`);
  }
}

function draftTitle(draft: RecoveryDraft): string {
  const name = draft.relativePath.split("/").pop() ?? draft.relativePath;
  return name.replace(/\.md$/i, "");
}

function draftPreview(draft: RecoveryDraft): string {
  const text = draft.content.replace(/\s+/g, " ").trim();
  return text.length > 160 ? `${text.slice(0, 160)}…` : text || "（空草稿）";
}

const draftAction = shallowRef<{ draft: RecoveryDraft; removing: boolean } | null>(null);

async function refresh() {
  await workspace.refreshAll();
  if (workspace.viewMode === "search" && workspace.searchQuery) {
    await workspace.runSearch(workspace.searchQuery);
  }
  if (workspace.error) toast.error(workspace.error.message);
  else toast.success("工作区已刷新");
}

async function rebuildIndex() {
  if (rebuilding.value) return;
  rebuilding.value = true;
  try {
    const count = await workspace.rebuildSearchIndex();
    toast.success(`索引已重建：${count} 篇笔记`);
  } catch (error) {
    toast.error(`重建索引失败：${errorMessage(error)}`);
  } finally {
    rebuilding.value = false;
  }
}

onBeforeUnmount(() => {
  createTarget.value = null;
  cancelSearchTimer();
});

defineExpose({
  async restoreSearch(text: string) {
    searchInput.value = text;
    cancelSearchTimer();
    await workspace.runSearch(text);
  },
  promptCreate,
  focusSearch,
  focusArticleList,
  handleNoteAction,
  tabAction: (path: string, id: string, action: "reveal" | "reader" | "locate") => {
    const note = workspace.notes.find((n) => n.relativePath === path);
    if (!note || workspace.currentWorkspaceId !== id || !workspace.root) {
      toast.info("文件已变更，请重新定位");
      return;
    }
    return act(action, { note, workspaceId: id, root: workspace.root });
  },
  organizeRequest,
  openNote,
});
</script>

<template>
  <section
    ref="pane"
    class="note-list-pane"
    tabindex="-1"
    aria-label="笔记列表"
    aria-keyshortcuts="Control+Shift+2"
  >
    <header class="pane-header">
      <div class="pane-title" title="笔记列表（Ctrl+Shift+2）">
        <h2>{{ workspace.viewTitle }}</h2>
        <p class="muted">{{ workspace.viewSubtitle }}</p>
      </div>
      <div class="pane-actions">
        <button
          v-if="workspace.viewMode === 'trash'"
          type="button"
          class="btn btn-danger empty-trash-button"
          :disabled="
            !workspace.configured ||
            !workspace.trashItems.length ||
            emptyTrashBusy ||
            session.exitLocked
          "
          @click="prepareEmptyTrash"
        >
          {{ emptyTrashBusy ? "处理中…" : "清空回收站" }}
        </button>
        <ActionMenu
          v-if="workspace.configured"
          :key="`${workspace.currentWorkspaceId}:${workspace.root}`"
          label="列表操作"
          icon-only
          :disabled="session.exitLocked"
        >
          <button role="menuitem" type="button" :disabled="workspace.notesLoading" @click="refresh">
            <AppIcon name="refresh" :size="15" />刷新工作区
          </button>
          <button
            v-if="!['trash', 'recovery', 'search'].includes(workspace.viewMode)"
            type="button"
            role="menuitem"
            :disabled="!selectingNotes && workspace.visibleNotes.length === 0"
            @click="selectionMode === 'move' ? stopSelecting() : (selectionMode = 'move')"
          >
            <AppIcon name="check" :size="15" />{{
              selectionMode === "move" ? "取消批量移动" : "批量移动笔记"
            }}
          </button>
          <button
            v-if="!['trash', 'recovery', 'search'].includes(workspace.viewMode)"
            type="button"
            role="menuitem"
            :disabled="!selectingNotes && workspace.visibleNotes.length === 0"
            @click="selectionMode === 'delivery' ? stopSelecting() : (selectionMode = 'delivery')"
          >
            <AppIcon name="save" :size="15" />{{
              selectionMode === "delivery" ? "取消打包" : "打包多篇笔记"
            }}
          </button>
          <hr v-if="canSearchScreenshots" />
          <button
            v-if="canSearchScreenshots"
            role="menuitem"
            type="button"
            :disabled="session.exitLocked"
            @click="screenshotOpen = true"
          >
            <AppIcon name="search" :size="15" />搜索截图文字
          </button>
          <button
            v-if="workspace.viewMode === 'search' && !invalidSearch"
            role="menuitem"
            type="button"
            :disabled="rebuilding"
            @click="rebuildIndex"
          >
            <AppIcon name="list" :size="15" />{{ rebuilding ? "重建中…" : "重建搜索索引" }}
          </button>
        </ActionMenu>
      </div>
    </header>

    <div
      v-if="workspace.viewMode !== 'trash' && workspace.viewMode !== 'recovery'"
      class="search-tools"
      @focusin="searchFocused = true"
      @focusout="searchFocusOut"
    >
      <div class="search-box">
        <AppIcon name="search" />
        <input
          ref="searchBox"
          v-model="searchInput"
          type="search"
          :placeholder="workspace.selectedFolder ? '搜索当前文件夹…' : '搜索标题与正文…'"
          :aria-label="workspace.selectedFolder ? '搜索当前文件夹的标题与正文' : '搜索标题与正文'"
          :title="workspace.selectedFolder ?? '跨笔记搜索（Ctrl+Shift+F）'"
          @keydown.enter="openFirstSearchResult"
        />
        <button
          v-if="searchInput"
          class="search-clear"
          type="button"
          aria-label="清空搜索"
          @click="clearSearchInput"
        >
          <AppIcon name="x" :size="15" />
        </button>
      </div>
      <div
        v-if="searchFocused || searchInput || workspace.viewMode === 'search'"
        class="search-options"
        role="group"
        aria-label="搜索选项"
      >
        <button
          v-for="toggle in searchToggles"
          :key="toggle.key"
          class="search-option"
          type="button"
          :aria-label="toggle.label"
          :title="toggle.label"
          :aria-pressed="workspace.searchOptions[toggle.key]"
          :disabled="session.exitLocked"
          @click="toggleSearchOption(toggle.key)"
        >
          {{ toggle.symbol }}
        </button>
      </div>
    </div>

    <ScreenshotSearch
      v-if="
        canSearchScreenshots && screenshotOpen && workspace.currentWorkspaceId && workspace.root
      "
      :workspace-id="workspace.currentWorkspaceId"
      :root="workspace.root"
      :initial-query="searchInput"
      @open="openScreenshot"
      @close="screenshotOpen = false"
    />

    <div
      v-if="selectingNotes && !['trash', 'recovery', 'search'].includes(workspace.viewMode)"
      class="batch-actions"
    >
      <button type="button" class="btn" @click="stopSelecting">取消</button>
      <template v-if="selectionMode === 'delivery'">
        <button
          type="button"
          class="btn btn-primary"
          :disabled="session.exitLocked || batchPaths.length < 2 || batchPaths.length > 48"
          @click="previewDelivery"
        >
          预览交付包（{{ batchPaths.length }}）
        </button>
        <small class="muted">可跨文件夹选择 2 至 48 篇</small>
      </template>
      <button
        v-else
        type="button"
        class="btn btn-primary"
        :disabled="!batchPaths.length"
        @click="organize('move', batchPaths)"
      >
        移动所选（{{ batchPaths.length }}）
      </button>
    </div>
    <SelectionReview
      v-if="delivery"
      :source="delivery"
      @close="delivery = null"
      @done="stopSelecting"
    />
    <div v-if="!workspace.configured" class="pane-empty">
      <AppIcon name="folder" class="empty-icon" />
      <h3>选择笔记根目录</h3>
      <button class="btn btn-primary" @click="chooseRoot">选择本地文件夹</button>
      <RouterLink class="btn" to="/sync?tab=open">从另一台电脑接入笔记库</RouterLink>
    </div>

    <div v-else-if="workspace.viewMode === 'trash'" class="pane-scroll">
      <p v-if="emptyTrashError" class="trash-error" role="alert">{{ emptyTrashError }}</p>
      <div v-if="!workspace.trashItems.length" class="pane-empty">
        <AppIcon name="trash" class="empty-icon" />
        <h3>回收站为空</h3>
      </div>
      <ul v-else class="note-list trash-list">
        <li v-for="item in workspace.trashItems" :key="item.trashId">
          <div class="trash-item">
            <div class="trash-info">
              <span class="note-title">{{ item.title }}</span>
              <span class="note-meta">
                <span class="note-path">{{ item.originalRelativePath }}</span>
                <span>删除于 {{ formatDate(item.deletedAt) }} · {{ formatSize(item.size) }}</span>
              </span>
            </div>
            <button class="btn" type="button" @click="restore(item)">恢复</button>
          </div>
        </li>
      </ul>
    </div>

    <div v-else-if="workspace.viewMode === 'recovery'" class="pane-scroll">
      <div v-if="!workspace.recoveryDrafts.length" class="pane-empty">
        <AppIcon name="clock" class="empty-icon" />
        <h3>没有恢复草稿</h3>
      </div>
      <ul v-else class="note-list recovery-list">
        <li v-for="draft in workspace.recoveryDrafts" :key="draft.draftId ?? draft.relativePath">
          <div class="recovery-item">
            <div class="recovery-info">
              <span class="note-title">{{ draftTitle(draft) }}</span>
              <span class="note-path mono">{{ draft.relativePath }}</span>
              <span class="note-meta">保存于 {{ formatDate(draft.savedAt) }}</span>
              <span class="recovery-preview">{{ draftPreview(draft) }}</span>
            </div>
            <div class="recovery-actions">
              <button class="btn" type="button" @click="draftAction = { draft, removing: true }">
                删除
              </button>
              <button
                class="btn btn-primary"
                type="button"
                @click="draftAction = { draft, removing: false }"
              >
                恢复
              </button>
            </div>
          </div>
        </li>
      </ul>
    </div>

    <div v-else-if="workspace.notesLoading" class="skeleton-list" aria-label="加载中">
      <div v-for="index in 6" :key="index" class="skeleton-item" />
    </div>

    <div v-else-if="workspace.viewMode === 'search'" class="pane-scroll">
      <div v-if="workspace.searchPending || searchTimer !== null" class="pane-empty">
        <p class="muted">正在搜索标题与正文…</p>
      </div>
      <div v-else-if="workspace.searchError && !workspace.searchHits.length" class="pane-empty">
        <AppIcon name="alert" class="empty-icon" />
        <h3>{{ invalidSearch ? "搜索条件无效" : "搜索失败" }}</h3>
        <p class="muted">{{ workspace.searchError.message }}</p>
        <button v-if="!invalidSearch" class="btn" type="button" @click="rebuildIndex">
          重建索引并重试
        </button>
      </div>
      <div v-else-if="!workspace.searchHits.length" class="pane-empty">
        <AppIcon name="search" class="empty-icon" />
        <h3>没有匹配的笔记</h3>
      </div>
      <ul v-else class="note-list">
        <li v-for="hit in workspace.searchHits" :key="hit.relativePath">
          <button
            class="note-item"
            :class="{ active: hit.relativePath === workspace.selectedPath }"
            @click="openSearchResult(hit)"
          >
            <span class="note-title-row">
              <span class="note-title">
                <template
                  v-for="(part, index) in highlightParts(hit.title, hit.titleMatch)"
                  :key="index"
                >
                  <mark v-if="part.match">{{ part.text }}</mark>
                  <template v-else>{{ part.text }}</template>
                </template>
              </span>
              <span v-if="hit.matchInTitle" class="match-badge">标题</span>
            </span>
            <span class="note-snippet">
              <template
                v-for="(part, index) in highlightParts(hit.snippet, hit.snippetMatch)"
                :key="index"
              >
                <mark v-if="part.match">{{ part.text }}</mark>
                <template v-else>{{ part.text }}</template>
              </template>
            </span>
            <span class="note-meta">
              <span class="note-path">{{ hit.relativePath }}</span>
              <span>{{ formatDate(hit.modifiedAt) }}</span>
            </span>
          </button>
        </li>
        <li v-if="workspace.hasMore" class="more-results">
          <span v-if="workspace.searchError" role="alert">{{ workspace.searchError.message }}</span>
          <button
            type="button"
            class="btn"
            :disabled="workspace.morePending"
            @click="workspace.loadMoreHits()"
          >
            {{ workspace.morePending ? "正在加载…" : "加载更多结果" }}
          </button>
        </li>
      </ul>
    </div>

    <div v-else-if="!workspace.visibleNotes.length" class="pane-empty">
      <AppIcon name="file" class="empty-icon" />
      <h3>
        {{
          workspace.viewMode === "pinned"
            ? "还没有置顶笔记"
            : workspace.viewMode === "recent"
              ? "还没有最近打开的笔记"
              : "这个位置没有 Markdown 笔记"
        }}
      </h3>
      <button
        v-if="workspace.viewMode === 'folder'"
        class="btn btn-primary"
        type="button"
        @click="promptCreate()"
      >
        新建第一篇笔记
      </button>
    </div>

    <div
      v-else
      ref="listHost"
      class="pane-scroll"
      @keydown="virtualList && windowRows.onKey($event)"
    >
      <ul
        class="note-list"
        :class="{ windowed: virtualList }"
        :style="virtualList ? windowRows.extent.value : undefined"
      >
        <li
          v-for="(note, i) in rows"
          :data-index="virtualList ? windowRows.indices.value[i] : undefined"
          :aria-setsize="virtualList ? workspace.visibleNotes.length : undefined"
          :aria-posinset="virtualList ? windowRows.indices.value[i]! + 1 : undefined"
          :style="virtualList ? windowRows.style(windowRows.indices.value[i]!) : undefined"
          :key="note.relativePath"
          :class="{ 'batch-row': selectingNotes }"
        >
          <input
            v-if="selectingNotes"
            v-model="batchPaths"
            :disabled="
              selectionMode === 'delivery' &&
              batchPaths.length >= 48 &&
              !batchPaths.includes(note.relativePath)
            "
            type="checkbox"
            :value="note.relativePath"
            :aria-label="'选择 ' + note.relativePath"
          />
          <button
            class="note-item"
            :class="{ active: note.relativePath === workspace.selectedPath }"
            @click="openNote(note.relativePath)"
            @contextmenu.prevent="handleNoteAction($event, note)"
            @keydown.f2.prevent="handleNoteAction($event, note)"
            @keydown.delete.prevent="handleNoteAction($event, note)"
            @keydown.shift.f10.prevent="handleNoteAction($event, note)"
          >
            <span class="note-title-row">
              <span class="note-title">{{ note.title }}</span>
              <span
                v-if="note.pinned"
                class="pin-badge"
                role="img"
                aria-label="已置顶"
                title="已置顶"
              >
                <AppIcon name="star" :size="14" />
              </span>
            </span>
            <span class="note-meta">
              <span class="note-path">{{ note.relativePath }}</span>
              <span>{{ formatDate(note.modifiedAt) }} · {{ formatSize(note.size) }}</span>
            </span>
          </button>
        </li>
      </ul>
    </div>

    <ContextActions v-if="menu" label="笔记操作" :point="menu" @close="menu = null">
      <button type="button" role="menuitem" @click="act('open')">打开</button>
      <button type="button" role="menuitem" @click="act('reader')">在独立窗口查看</button>
      <button type="button" role="menuitem" @click="act('locate')">在文件树中定位</button>
      <hr />
      <button type="button" role="menuitem" @click="act('pin')">
        {{ menu.note.pinned ? "取消置顶" : "置顶笔记" }}
      </button>
      <button type="button" role="menuitem" @click="act('rename')">
        重命名<kbd aria-hidden="true">F2</kbd>
      </button>
      <button type="button" role="menuitem" @click="act('move')">移动到…</button>
      <button type="button" role="menuitem" @click="act('duplicate')">创建副本…</button>
      <hr />
      <button type="button" role="menuitem" @click="act('path')">复制文件路径</button>
      <button type="button" role="menuitem" @click="act('link')">复制 Markdown 链接</button>
      <button type="button" role="menuitem" @click="act('reveal')">在资源管理器中显示</button>
      <hr />
      <button type="button" role="menuitem" @click="act('history')">历史版本</button>
      <button class="danger" type="button" role="menuitem" @click="act('trash')">
        删除到回收站<kbd aria-hidden="true">Del</kbd>
      </button>
    </ContextActions>

    <BaseDialog :open="createTarget !== null" title="新建笔记" @close="cancelCreate">
      <form id="create-note-form" class="create-form" @submit.prevent="submitCreate">
        <label class="field">
          <span>标题</span>
          <input ref="createTitleInput" v-model="createTitle" type="text" :disabled="creating" />
        </label>
        <label class="field">
          <span>保存位置</span>
          <select v-model="createParent" :disabled="creating">
            <option v-for="folder in createFolders" :key="folder.path" :value="folder.path">
              {{ folder.label }}
            </option>
          </select>
        </label>
        <label class="field">
          <span>模板</span>
          <select v-model="templateChoice" :disabled="creating">
            <option value="">空白笔记</option>
            <optgroup label="内置模板">
              <option v-for="item in builtinNoteTemplates" :key="item.id" :value="item.id">
                {{ item.title }}
              </option>
            </optgroup>
            <optgroup v-if="templateEntries.length" label="本地模板">
              <option
                v-for="item in templateEntries"
                :key="item.path"
                :value="localTemplateId(item.path)"
              >
                {{ item.title }}
              </option>
            </optgroup>
            <option
              v-if="templateChoice.startsWith('local:') && !selectedLocalEntry"
              :value="templateChoice"
            >
              所选模板（无法读取）
            </option>
          </select>
        </label>
        <div class="template-actions">
          <button
            class="btn btn-ghost"
            type="button"
            :disabled="creating || openingTemplateFolder"
            @click="openTemplateFolder"
          >
            {{ openingTemplateFolder ? "正在打开…" : "打开模板文件夹" }}
          </button>
          <button
            class="btn btn-ghost"
            type="button"
            :disabled="creating || templateLoading"
            @click="refreshTemplates"
          >
            刷新模板
          </button>
        </div>
        <p v-if="templateLoading" class="field-hint" role="status">正在加载本地模板…</p>
        <p v-if="templateError" class="field-error" role="alert">{{ templateError }}</p>
        <p v-if="templateReading" class="field-hint" role="status">正在读取模板…</p>
        <p v-if="templateReadError || preparedTemplate.error" class="field-error" role="alert">
          {{ templateReadError || preparedTemplate.error }}
        </p>
        <section
          v-if="preparedTemplate.preview"
          class="template-preview-pane"
          aria-label="模板预览"
        >
          <div class="field-hint">模板预览</div>
          <div
            ref="templatePreview"
            class="template-preview"
            tabindex="0"
            aria-label="预览正文"
          ></div>
          <p v-if="preparedTemplate.preview.markdown.length > previewLimit" class="field-hint">
            仅显示模板开头，创建时保留完整内容。
          </p>
        </section>
        <p v-if="createError" class="field-error" role="alert">{{ createError }}</p>
        <p v-else class="field-hint">同名笔记会自动添加序号。</p>
      </form>
      <template #footer>
        <button class="btn" type="button" :disabled="creating" @click="cancelCreate">取消</button>
        <button
          class="btn btn-primary"
          type="submit"
          form="create-note-form"
          :disabled="
            creating || session.exitLocked || (!!templateChoice && !preparedTemplate.preview)
          "
        >
          {{ creating ? "正在创建…" : "创建" }}
        </button>
      </template>
    </BaseDialog>

    <OrganizeDialog
      v-if="organization"
      :request="organization"
      @close="organization = null"
      @completed="stopSelecting"
    />

    <BaseDialog
      :open="emptyTrashTarget !== null"
      title="清空回收站"
      width="460px"
      :dismissible="!emptyTrashBusy"
      @close="!emptyTrashBusy && (emptyTrashTarget = null)"
    >
      <p>
        将永久删除此工作区回收站中的
        <strong>{{ emptyTrashTarget?.ids.length ?? 0 }}</strong> 条笔记。
      </p>
      <p class="trash-root">{{ emptyTrashTarget?.root }}</p>
      <p>清空后无法从回收站恢复。仅清理当前工作区的回收站。</p>
      <template #footer>
        <button
          class="btn"
          type="button"
          :disabled="emptyTrashBusy"
          @click="emptyTrashTarget = null"
        >
          取消
        </button>
        <button
          class="btn btn-danger"
          type="button"
          :disabled="emptyTrashBusy || session.exitLocked"
          @click="confirmEmptyTrash"
        >
          {{ emptyTrashBusy ? "正在清空…" : "确认永久清空" }}
        </button>
      </template>
    </BaseDialog>

    <RecoveryReview v-if="draftAction" v-bind="draftAction" @close="draftAction = null" />
    <ConfirmDialog
      :open="deleteTarget !== null"
      title="删除到回收站"
      :message="`确定将“${deleteTarget?.note.relativePath ?? ''}”移入回收站吗？\n\n笔记不会永久删除，可以稍后从回收站恢复。`"
      confirm-text="移入回收站"
      danger
      @confirm="confirmDelete"
      @cancel="deleteTarget = null"
    />
  </section>
</template>

<style scoped>
.empty-trash-button {
  padding: 4px 8px;
  font-size: 12px;
  white-space: nowrap;
}
.trash-root {
  overflow-wrap: anywhere;
  color: var(--color-text-muted);
}
.trash-error {
  padding: 12px;
  color: var(--color-danger);
  overflow-wrap: anywhere;
}

.batch-actions,
.batch-row {
  display: flex;
  align-items: center;
  gap: 6px;
}
.batch-actions {
  flex-wrap: wrap;
  padding: 6px 10px;
  border-bottom: 1px solid var(--color-border);
}
.batch-actions small {
  width: 100%;
  font-size: 12px;
}
.batch-row .note-item {
  min-width: 0;
  flex: 1;
}
.note-list-pane {
  display: flex;
  min-width: 0;
  min-height: 0;
  flex-direction: column;
  border-right: 1px solid var(--color-border);
  background: var(--color-surface);
}

.pane-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-3) 0 var(--space-4);
}

.pane-title {
  min-width: 0;
}

.pane-header h2 {
  margin: 0;
  overflow: hidden;
  font-size: 15px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pane-header p {
  margin: 4px 0 0;
  font-size: 12px;
}

.pane-actions {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  gap: 4px;
}

.search-tools {
  margin: var(--space-3);
}

.search-box {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface-muted);
  color: var(--color-text-muted);
}

.search-box:focus-within {
  border-color: var(--color-accent);
  background: var(--color-surface);
}

.search-box input {
  min-width: 0;
  width: 100%;
  border: 0;
  background: transparent;
  color: var(--color-text);
  font: inherit;
  font-size: 13px;
  outline: none;
}

.search-box input::-webkit-search-cancel-button {
  display: none;
}

.search-clear {
  display: grid;
  place-items: center;
  flex: 0 0 24px;
  height: 24px;
  margin-block: -2px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--color-text-muted);
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
}

.search-options {
  display: flex;
  gap: 4px;
  justify-content: flex-end;
  margin-top: 4px;
}

.search-option {
  min-width: 30px;
  min-height: 26px;
  padding: 2px 5px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface);
  color: var(--color-text-muted);
  font-size: 12px;
  cursor: pointer;
}

.search-option:hover:not(:disabled),
.search-option[aria-pressed="true"] {
  border-color: var(--color-accent);
  background: var(--color-accent-soft);
  color: var(--color-accent);
}

.pane-scroll {
  display: flex;
  min-height: 0;
  flex: 1;
  flex-direction: column;
  overflow-y: auto;
}

.pane-empty {
  margin: auto;
  max-width: 260px;
  padding: var(--space-5);
  text-align: center;
}

.empty-icon {
  width: 28px;
  height: 28px;
  color: var(--color-text-muted);
  opacity: 0.7;
}

.pane-empty h3 {
  margin: var(--space-3) 0 var(--space-2);
  font-size: 14px;
}

.pane-empty p {
  margin: 0 0 var(--space-4);
  font-size: 12px;
  line-height: 1.6;
}

.more-results {
  display: grid;
  gap: 6px;
  justify-content: center;
  padding: 8px;
}
.note-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  padding: 0 var(--space-2) var(--space-3);
  list-style: none;
}

.note-list.windowed {
  padding-inline: 0;
  overflow-anchor: none;
}
.note-list.windowed > li {
  padding: 0 var(--space-2) 2px;
}
.note-list.windowed .note-item {
  height: 86px;
}
.note-list.windowed .note-meta {
  overflow: hidden;
  white-space: nowrap;
}
.note-item {
  display: flex;
  width: 100%;
  flex-direction: column;
  gap: 5px;
  padding: 10px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.note-item:hover {
  background: var(--color-surface-muted);
}

.note-item.active {
  box-shadow: inset 3px 0 var(--color-accent);
  background: var(--color-accent-soft);
}

.note-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.note-title {
  overflow: hidden;
  font-size: 14px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pin-badge {
  display: inline-flex;
  flex-shrink: 0;
  color: var(--color-accent);
}

.pin-badge :deep(svg) {
  fill: currentColor;
}

.match-badge {
  flex-shrink: 0;
  border-radius: 999px;
  background: var(--color-accent-soft);
  padding: 1px 6px;
  color: var(--color-accent);
  font-size: 11px;
}

.note-snippet {
  display: -webkit-box;
  overflow: hidden;
  color: var(--color-text-muted);
  font-size: 12px;
  line-height: 1.5;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}

.note-snippet mark,
.note-title mark {
  border-radius: 2px;
  background: color-mix(in srgb, var(--color-accent) 26%, transparent);
  color: inherit;
}

.note-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 12px;
  color: var(--color-text-muted);
}

.note-path {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.trash-list {
  padding-top: var(--space-2);
}

.trash-item {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface-muted);
}

.trash-info {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  gap: 4px;
}

.trash-item .btn {
  flex-shrink: 0;
}

.recovery-list {
  padding-top: var(--space-2);
}

.recovery-item {
  display: flex;
  align-items: flex-start;
  gap: var(--space-3);
  padding: 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface-muted);
}

.recovery-info {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  gap: 3px;
}

.recovery-preview {
  display: -webkit-box;
  overflow: hidden;
  margin-top: 3px;
  color: var(--color-text-muted);
  font-size: 12px;
  line-height: 1.5;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
}

.recovery-actions {
  display: flex;
  flex-shrink: 0;
  gap: 4px;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 12px;
  color: var(--color-text-muted);
}

.create-form {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.template-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.template-preview-pane {
  display: grid;
  gap: var(--space-2);
}

.template-preview {
  max-height: 180px;
  overflow: auto;
  overscroll-behavior: contain;
  overflow-wrap: anywhere;
  padding: var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface-muted);
}

.field select,
.field input {
  width: 100%;
  padding: 8px 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface-muted);
  color: var(--color-text);
  font-size: 12px;
}

.field-hint {
  margin: var(--space-2) 0 0;
  color: var(--color-text-muted);
  font-size: 12px;
}

.field-error {
  margin: 0;
  color: var(--color-danger);
  font-size: 12px;
}

.skeleton-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: var(--space-3);
}

.skeleton-item {
  height: 58px;
  border-radius: var(--radius-sm);
  background: linear-gradient(
    90deg,
    var(--color-surface-muted),
    var(--color-border),
    var(--color-surface-muted)
  );
  background-size: 200% 100%;
  animation: shimmer 1.4s linear infinite;
}

@media (prefers-reduced-motion: reduce) {
  .skeleton-item {
    animation: none;
    background: var(--color-surface-muted);
  }
}

@keyframes shimmer {
  from {
    background-position: 200% 0;
  }
  to {
    background-position: -200% 0;
  }
}
</style>

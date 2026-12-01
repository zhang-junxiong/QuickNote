<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from "vue";
import { quickOpenFileName, rankQuickOpenNotes } from "@/features/notes/quick-open";
import { normalizeApiError } from "@/services/ipc";
import type { NoteSummary } from "@/types/api";
import {
  formatLinkPickerTarget,
  isLinkPickerHref,
  linkPickerLocalTarget,
  type LinkPickerHeading,
} from "./link-picker-target";
import {
  externalMarkdownPath,
  isExternalAttachmentLink,
  resolveWorkspaceAttachmentLink,
} from "./markdown/link-utils";

const props = defineProps<{
  sourcePath: string;
  text: string;
  href: string;
  notes: NoteSummary[];
  loadHeadings: (path: string) => Promise<LinkPickerHeading[]>;
  pickAttachment?: () => Promise<{ href: string; label: string } | null>;
}>();
const emit = defineEmits<{ close: []; apply: [text: string, href: string] }>();

const id = useId();
const external = externalMarkdownPath(props.sourcePath);
const title = props.href ? "编辑链接" : "插入链接";
const samePath = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const initialTarget = linkPickerLocalTarget(props.sourcePath, props.href);
const initialNote =
  initialTarget &&
  (samePath(initialTarget.path, props.sourcePath)
    ? props.sourcePath
    : props.notes.find((note) => samePath(note.relativePath, initialTarget.path))?.relativePath);

const mode = ref<"notes" | "address">(!props.href || initialNote ? "notes" : "address");
const text = ref(props.text);
const address = ref(props.href);
const query = ref("");
const path = ref(initialNote || props.sourcePath);
const originalFragment =
  initialNote && initialTarget?.fragment !== "#" ? initialTarget?.fragment : null;
const fragment = ref(originalFragment ?? "");
let inspectExistingAnchor = Boolean(originalFragment);
const headings = ref<LinkPickerHeading[]>([]);
const loading = ref(false);
const loadError = ref(false);
const pickingAttachment = ref(false);
const attachmentError = ref("");
let attachmentRevision = 0;
const composing = ref(false);
const active = ref(0);
const dialog = ref<HTMLDialogElement | null>(null);
const searchInput = ref<HTMLInputElement | null>(null);
const addressInput = ref<HTMLInputElement | null>(null);
const headingInput = ref<HTMLSelectElement | null>(null);
const noteList = ref<HTMLElement | null>(null);

const normalized = (value: string) => value.normalize("NFKC").trim().toLowerCase();
const fileName = (value: string) => quickOpenFileName(value).replace(/\.(?:md|markdown)$/i, "");
const resultNotes = computed(() => {
  if (external) return [];
  const queryText = normalized(query.value);
  const otherNotes = props.notes.filter((note) => !samePath(note.relativePath, props.sourcePath));
  const ranked = rankQuickOpenNotes(otherNotes, query.value);
  const matchingPath = new Set(ranked.map((note) => note.relativePath));
  const titleMatches =
    queryText && ranked.length < 50
      ? otherNotes.filter(
          (note) =>
            !matchingPath.has(note.relativePath) && normalized(note.title).includes(queryText),
        )
      : [];
  const notes = [...ranked, ...titleMatches].slice(0, 50).map((note) => ({
    path: note.relativePath,
    title: note.title || fileName(note.relativePath),
    current: false,
  }));
  const currentTitle = props.notes.find((note) =>
    samePath(note.relativePath, props.sourcePath),
  )?.title;
  if (
    !queryText ||
    normalized(props.sourcePath).includes(queryText) ||
    normalized(currentTitle ?? "").includes(queryText)
  ) {
    notes.unshift({
      path: props.sourcePath,
      title: currentTitle || fileName(props.sourcePath),
      current: true,
    });
  }
  return notes;
});

const currentNote = computed(() => samePath(path.value, props.sourcePath));
const selected = computed(() =>
  headings.value.find((heading) => heading.fragment === fragment.value),
);
const headingUnavailable = computed(() => Boolean(fragment.value && !selected.value));
const target = computed(() => {
  if (mode.value === "address") return address.value.trim();
  if (headingUnavailable.value) return "";
  if (
    initialNote &&
    samePath(path.value, initialNote) &&
    fragment.value === (originalFragment ?? "")
  ) {
    return props.href;
  }
  return formatLinkPickerTarget(props.sourcePath, path.value, fragment.value || null) ?? "";
});
const placeholder = computed(() =>
  mode.value === "address"
    ? "输入显示文字"
    : (selected.value?.label ??
      props.notes.find((note) => samePath(note.relativePath, path.value))?.title ??
      fileName(path.value)),
);
const display = computed(() =>
  text.value.trim() ? text.value : mode.value === "notes" ? placeholder.value : target.value,
);
const valid = computed(
  () =>
    isLinkPickerHref(props.sourcePath, target.value) &&
    Boolean(display.value.trim()) &&
    !/[\r\n]/.test(display.value),
);
const invalidAddress = computed(
  () => Boolean(address.value.trim()) && !isLinkPickerHref(props.sourcePath, address.value.trim()),
);

watch(
  [mode, path],
  async ([kind, selectedPath], _previous, onCleanup) => {
    let activeRequest = true;
    onCleanup(() => {
      activeRequest = false;
    });
    headings.value = [];
    loadError.value = false;
    loading.value = kind === "notes";
    if (kind !== "notes") return;
    try {
      const loaded = await props.loadHeadings(selectedPath);
      if (!activeRequest) return;
      headings.value = loaded;
      if (
        inspectExistingAnchor &&
        selectedPath === initialNote &&
        fragment.value === originalFragment
      ) {
        inspectExistingAnchor = false;
        if (!loaded.some((heading) => heading.fragment === originalFragment)) {
          // Named anchors remain editable as addresses even though the picker lists headings only.
          void chooseMode("address");
        }
      }
    } catch {
      if (activeRequest) loadError.value = true;
    } finally {
      if (activeRequest) loading.value = false;
    }
  },
  { immediate: true },
);

watch(query, () => {
  active.value = 0;
});
watch(resultNotes, (results) => {
  active.value = Math.min(active.value, Math.max(0, results.length - 1));
});
watch(
  [mode, path, fragment, address, () => props.sourcePath, () => props.pickAttachment],
  () => {
    attachmentRevision += 1;
    attachmentError.value = "";
  },
  { flush: "sync" },
);

function focusTarget() {
  if (mode.value === "address") addressInput.value?.focus();
  else (external ? headingInput : searchInput).value?.focus();
}

onMounted(() => {
  dialog.value?.showModal();
  const selectedIndex = resultNotes.value.findIndex((note) => samePath(note.path, path.value));
  if (selectedIndex >= 0) active.value = selectedIndex;
  focusTarget();
});
onBeforeUnmount(() => {
  attachmentRevision += 1;
});

function close() {
  attachmentRevision += 1;
  emit("close");
}

async function chooseAttachment(event: MouseEvent) {
  const picker = props.pickAttachment;
  const owner = dialog.value;
  const trigger = event.currentTarget;
  if (
    !picker ||
    !owner?.open ||
    !(trigger instanceof HTMLButtonElement) ||
    pickingAttachment.value ||
    composing.value
  ) {
    return;
  }
  const revision = attachmentRevision;
  const document = owner.ownerDocument;
  const focused = document.activeElement;
  const previous = owner.contains(focused) ? focused : null;
  const stillOpen = () => dialog.value === owner && owner.open;
  const isCurrent = () => stillOpen() && revision === attachmentRevision;
  let selection: Awaited<ReturnType<typeof picker>> = null;
  pickingAttachment.value = true;
  attachmentError.value = "";
  try {
    const chosen = await picker();
    if (isCurrent() && chosen) {
      const allowed = external
        ? isExternalAttachmentLink(props.sourcePath, chosen.href)
        : resolveWorkspaceAttachmentLink(props.sourcePath, chosen.href);
      if (allowed) {
        selection = chosen;
      } else {
        attachmentError.value = external
          ? "请选择当前文档目录内受支持的附件。"
          : "请选择当前工作区内受支持的附件。";
      }
    }
  } catch (error) {
    if (isCurrent()) attachmentError.value = normalizeApiError(error).message;
  } finally {
    if (dialog.value === owner) pickingAttachment.value = false;
  }
  if (!isCurrent()) return;
  if (selection) {
    address.value = selection.href;
    if (!text.value.trim()) text.value = selection.label;
    mode.value = "address";
  }
  const focusRevision = attachmentRevision;
  await nextTick();
  const current = document.activeElement;
  if (
    stillOpen() &&
    focusRevision === attachmentRevision &&
    (!current || current === document.body || current === previous || current === trigger)
  ) {
    if (selection) focusTarget();
    else trigger.focus();
  }
}

async function chooseMode(next: typeof mode.value) {
  mode.value = next;
  await nextTick();
  focusTarget();
}

async function selectNote(nextPath: string, index: number) {
  if (!samePath(path.value, nextPath)) {
    inspectExistingAnchor = false;
    path.value = nextPath;
    fragment.value = "";
  }
  active.value = index;
  await nextTick();
  headingInput.value?.focus();
}

function isComposing(event: KeyboardEvent) {
  return event.isComposing || composing.value || event.keyCode === 229;
}

function noteKeydown(event: KeyboardEvent) {
  if (isComposing(event) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
    return;
  if (event.key !== "ArrowUp" && event.key !== "ArrowDown" && event.key !== "Enter") return;
  event.preventDefault();
  const count = resultNotes.value.length;
  if (!count) return;
  if (event.key === "Enter") {
    const note = resultNotes.value[active.value];
    if (!event.repeat && note) void selectNote(note.path, active.value);
    return;
  }
  active.value = (active.value + (event.key === "ArrowDown" ? 1 : -1) + count) % count;
  void nextTick(() =>
    noteList.value?.children[active.value]?.scrollIntoView?.({ block: "nearest" }),
  );
}

function keydown(event: KeyboardEvent) {
  if (isComposing(event)) event.stopPropagation();
}

function apply() {
  if (valid.value && !composing.value && !pickingAttachment.value)
    emit("apply", display.value, target.value);
}
</script>

<template>
  <Teleport to="body">
    <dialog
      ref="dialog"
      class="link-picker"
      role="dialog"
      :aria-label="title"
      aria-modal="true"
      @cancel.prevent="!composing && close()"
      @compositionstart="composing = true"
      @compositionend="composing = false"
      @keydown="keydown"
    >
      <header>
        <h2>{{ title }}</h2>
        <button type="button" class="icon-btn" aria-label="关闭" @click="close">×</button>
      </header>
      <form class="picker-form" @submit.prevent="apply">
        <div class="picker-content">
          <label class="field">
            <span>显示文字</span>
            <input v-model="text" type="text" :placeholder="placeholder" autocomplete="off" />
          </label>
          <div class="picker-switch" role="group" aria-label="链接目标类型">
            <button
              type="button"
              class="btn"
              :aria-pressed="mode === 'notes'"
              @click="chooseMode('notes')"
            >
              {{ external ? "本文章节" : "笔记与章节" }}
            </button>
            <button
              type="button"
              class="btn"
              :aria-pressed="mode === 'address'"
              @click="chooseMode('address')"
            >
              输入链接
            </button>
            <button
              v-if="pickAttachment"
              type="button"
              class="btn"
              data-action="choose-attachment"
              :disabled="pickingAttachment"
              :aria-busy="pickingAttachment"
              @click="chooseAttachment"
            >
              选择附件…
            </button>
          </div>
          <p
            v-if="attachmentError"
            class="picker-status is-error"
            role="alert"
            data-attachment-error
          >
            {{ attachmentError }}
          </p>
          <template v-if="mode === 'notes'">
            <template v-if="!external">
              <input
                ref="searchInput"
                v-model="query"
                type="text"
                role="combobox"
                aria-label="搜索笔记"
                aria-autocomplete="list"
                aria-expanded="true"
                :aria-controls="`${id}-notes`"
                :aria-activedescendant="resultNotes.length ? `${id}-note-${active}` : undefined"
                placeholder="搜索笔记名称或路径…"
                autocomplete="off"
                spellcheck="false"
                @keydown="noteKeydown"
              />
              <ul
                :id="`${id}-notes`"
                ref="noteList"
                class="picker-results"
                role="listbox"
                aria-label="笔记"
              >
                <li
                  v-for="(note, index) in resultNotes"
                  :id="`${id}-note-${index}`"
                  :key="note.path"
                  role="option"
                  :class="{ 'is-active': index === active }"
                  :aria-selected="samePath(path, note.path)"
                  :title="note.path"
                  @mousedown.prevent
                  @click="selectNote(note.path, index)"
                >
                  <strong>{{ note.current ? "当前笔记" : note.title }}</strong>
                  <span>{{ note.path }}</span>
                </li>
              </ul>
              <p v-if="!resultNotes.length" class="picker-status" role="status">没有匹配的笔记</p>
            </template>
            <label class="field">
              <span>章节</span>
              <select ref="headingInput" v-model="fragment" :aria-busy="loading">
                <option value="">{{ currentNote ? "文档开头" : "整篇笔记" }}</option>
                <option v-if="headingUnavailable" :value="fragment" disabled>
                  {{ loading ? "正在读取原章节…" : "原章节未找到" }}
                </option>
                <option
                  v-for="heading in headings"
                  :key="heading.fragment"
                  :value="heading.fragment"
                >
                  {{
                    `${"\u3000".repeat(Math.max(0, heading.level - 1))}${heading.label}${heading.context ? ` · ${heading.context}` : ""}`
                  }}
                </option>
              </select>
            </label>
            <p v-if="loading" class="picker-status" role="status">正在读取章节…</p>
            <p v-else-if="loadError" class="picker-status" role="status">
              {{ external ? "无法读取章节，可链接到文档开头。" : "无法读取章节，可选择整篇笔记。" }}
            </p>
            <output v-if="target" class="picker-target" :title="target">{{ target }}</output>
          </template>
          <template v-else>
            <label class="field">
              <span>链接地址</span>
              <input
                ref="addressInput"
                v-model="address"
                type="text"
                placeholder="网址、笔记或附件相对路径、#章节"
                autocomplete="off"
                spellcheck="false"
                :aria-invalid="invalidAddress"
              />
            </label>
            <p v-if="invalidAddress" class="picker-status is-error" role="status">
              {{
                external
                  ? "请输入网址、Markdown 相对路径、章节锚点或当前文档目录内的附件相对路径。"
                  : "请输入网址、章节锚点、Markdown 相对路径或工作区内的附件相对路径。"
              }}
            </p>
          </template>
        </div>
        <footer>
          <button type="button" class="btn" @click="close">取消</button>
          <button type="submit" class="btn btn-primary" :disabled="!valid || pickingAttachment">
            {{ href ? "保存链接" : "插入链接" }}
          </button>
        </footer>
      </form>
    </dialog>
  </Teleport>
</template>

<style scoped>
.link-picker {
  width: min(540px, calc(100vw - 32px));
  max-height: calc(100vh - 32px);
  padding: 0;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  background: var(--color-surface);
  color: var(--color-text);
  box-shadow: var(--shadow-md);
  overscroll-behavior: contain;
}

.link-picker::backdrop {
  background: rgb(15 23 42 / 38%);
}

.link-picker header,
.link-picker footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-4);
  border-bottom: 1px solid var(--color-border);
}

.link-picker h2 {
  margin: 0;
  font-size: 16px;
}

.link-picker footer {
  justify-content: flex-end;
  border: 0;
  border-top: 1px solid var(--color-border);
  background: var(--color-surface-muted);
}

.picker-content,
.field {
  display: grid;
  gap: var(--space-3);
}

.picker-content {
  padding: var(--space-4);
}

.field {
  gap: 4px;
}

.picker-content input,
.picker-content select {
  width: 100%;
  min-width: 0;
  padding: 8px 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface-muted);
  color: var(--color-text);
  font: inherit;
}

.picker-switch {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.picker-switch button[aria-pressed="true"] {
  border-color: var(--color-accent);
  background: var(--color-accent-soft);
  color: var(--color-accent);
}

.picker-results {
  display: grid;
  gap: 2px;
  max-height: 144px;
  margin: 0;
  padding: 2px;
  overflow: auto;
  list-style: none;
}

.picker-results li {
  display: grid;
  gap: 2px;
  padding: 6px 8px;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  cursor: pointer;
}

.picker-results li[aria-selected="true"],
.picker-results li:hover {
  background: var(--color-accent-soft);
}

.picker-results li.is-active {
  border-color: var(--color-accent);
}

.picker-results span,
.picker-status,
.picker-target {
  color: var(--color-text-muted);
  font-size: 12px;
  overflow-wrap: anywhere;
}

.picker-status {
  margin: 0;
}

.picker-status.is-error {
  color: var(--color-danger);
}

.picker-target {
  font-family: var(--font-mono);
}
</style>

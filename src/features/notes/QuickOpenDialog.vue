<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import BaseDialog from "@/components/ui/BaseDialog.vue";
import QuickOpenNotePreview from "./QuickOpenNotePreview.vue";
import type { NoteSummary } from "@/types/api";
import type { QuickOpenHeading } from "./document-outline";
import { quickOpenFileName, rankQuickOpenHeadings, rankQuickOpenNotes } from "./quick-open";

const props = defineProps<{
  open: boolean;
  notes?: readonly NoteSummary[];
  previewTarget?: { workspaceId: string; root: string } | null;
  readDraft?: (path: string, workspaceId: string, root: string) => string | null;
  busy: boolean;
  headings?: readonly QuickOpenHeading[];
}>();
const emit = defineEmits<{
  close: [];
  select: [path: string];
  selectHeading: [heading: QuickOpenHeading];
}>();

type Scope = "notes" | "headings";
type Result = { key: string; label: string; context?: string } & (
  { note: NoteSummary } | { heading: QuickOpenHeading }
);

const query = ref("");
const explicitScope = ref<Scope>("notes");
const active = ref(0);
const composing = ref(false);
const input = ref<HTMLInputElement | null>(null);
const list = ref<HTMLElement | null>(null);
const canSearchHeadings = computed(() => props.headings !== undefined);
const canSearchNotes = computed(() => props.notes !== undefined);
const headingPrefix = computed(() => canSearchHeadings.value && /^[@＠]/.test(query.value));
const searchingHeadings = computed(
  () =>
    canSearchHeadings.value &&
    (!canSearchNotes.value || headingPrefix.value || explicitScope.value === "headings"),
);
const searchText = computed(() => (headingPrefix.value ? query.value.slice(1) : query.value));
const results = computed<Result[]>(() => {
  if (!props.open) return [];
  if (searchingHeadings.value) {
    return rankQuickOpenHeadings(props.headings ?? [], searchText.value).map((heading) => ({
      key: `heading-${heading.position}`,
      label: heading.label,
      context: heading.context,
      heading,
    }));
  }
  return rankQuickOpenNotes(props.notes ?? [], searchText.value).map((note) => ({
    key: `note-${note.relativePath}`,
    label: quickOpenFileName(note.relativePath),
    context: note.relativePath,
    note,
  }));
});
const highlightedNote = computed(() => {
  const result = results.value[active.value];
  return result && "note" in result ? result.note : null;
});

const emptyMessage = computed(() => {
  if (searchingHeadings.value) {
    return searchText.value.trim() ? "没有匹配的标题。" : "当前文档没有标题。";
  }
  return searchText.value.trim() ? "没有匹配的文件名或路径。" : "当前工作区没有笔记。";
});

watch(
  () => props.open,
  async (open) => {
    if (!open) return;
    query.value = "";
    explicitScope.value = "notes";
    active.value = 0;
    composing.value = false;
    await nextTick();
    input.value?.focus();
  },
  { immediate: true },
);
watch([query, searchingHeadings], () => {
  active.value = 0;
});
watch(results, (matches) => {
  active.value = Math.min(active.value, Math.max(0, matches.length - 1));
});

function resultId(index: number) {
  return "quick-open-option-" + index;
}

function select(result: Result) {
  if (props.busy || composing.value) return;
  if ("heading" in result) emit("selectHeading", result.heading);
  else emit("select", result.note.relativePath);
}

function setScope(scope: Scope) {
  if (props.busy || composing.value) return;
  explicitScope.value = scope;
  if (headingPrefix.value) query.value = query.value.slice(1).trimStart();
  input.value?.focus();
}

async function onKeydown(event: KeyboardEvent) {
  if (event.isComposing || composing.value || event.keyCode === 229) {
    event.stopPropagation();
    return;
  }
  if (
    !canSearchNotes.value &&
    (event.ctrlKey || event.metaKey) &&
    !event.altKey &&
    !event.shiftKey &&
    event.key.toLowerCase() === "p"
  ) {
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat && !props.busy) emit("close");
    return;
  }
  if (!["Escape", "ArrowUp", "ArrowDown", "Enter"].includes(event.key)) return;
  if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
  event.preventDefault();
  event.stopPropagation();
  if (props.busy) return;
  if (event.key === "Escape") {
    emit("close");
    return;
  }
  const count = results.value.length;
  if (!count) return;
  if (event.key === "Enter") {
    const result = results.value[active.value];
    if (!event.repeat && result) select(result);
    return;
  }
  const offset = event.key === "ArrowDown" ? 1 : -1;
  active.value = (active.value + count + offset) % count;
  await nextTick();
  list.value?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
}
</script>

<template>
  <BaseDialog
    :open="open"
    :title="searchingHeadings ? '快速打开标题' : '快速打开笔记'"
    width="560px"
    @close="emit('close')"
  >
    <div class="quick-open" :aria-busy="busy">
      <div
        v-if="canSearchNotes && canSearchHeadings"
        class="quick-open-scope"
        role="group"
        aria-label="搜索范围"
      >
        <button
          type="button"
          :aria-pressed="!searchingHeadings"
          :disabled="busy"
          @click="setScope('notes')"
        >
          笔记
        </button>
        <button
          type="button"
          :aria-pressed="searchingHeadings"
          :disabled="busy"
          @click="setScope('headings')"
        >
          当前文档标题
        </button>
      </div>
      <input
        ref="input"
        v-model="query"
        class="quick-open-input"
        type="text"
        role="combobox"
        :aria-label="searchingHeadings ? '搜索当前文档标题' : '按文件名或路径查找笔记'"
        aria-autocomplete="list"
        aria-controls="quick-open-results"
        :aria-expanded="open"
        :aria-activedescendant="results.length ? resultId(active) : undefined"
        :aria-describedby="highlightedNote && previewTarget ? 'quick-open-preview' : undefined"
        :placeholder="
          searchingHeadings
            ? '搜索标题或上级标题…'
            : canSearchHeadings
              ? '搜索文件名或路径，@ 搜索当前文档标题…'
              : '搜索文件名或路径…'
        "
        autocomplete="off"
        spellcheck="false"
        :readonly="busy"
        @compositionstart="composing = true"
        @compositionend="composing = false"
        @keydown="onKeydown"
      />
      <ul
        id="quick-open-results"
        ref="list"
        class="quick-open-results"
        role="listbox"
        :aria-label="searchingHeadings ? '当前文档标题' : '笔记'"
      >
        <li
          v-for="(result, index) in results"
          :id="resultId(index)"
          :key="result.key"
          role="option"
          :aria-selected="index === active"
          :aria-disabled="busy"
          :title="result.context ?? result.label"
          @mousedown.prevent
          @pointermove="!busy && (active = index)"
          @click="select(result)"
        >
          <strong>{{ result.label }}</strong>
          <span v-if="result.context" class="muted">{{ result.context }}</span>
        </li>
      </ul>
      <QuickOpenNotePreview
        v-if="highlightedNote && previewTarget"
        :note="highlightedNote"
        :target="previewTarget"
        :draft="
          readDraft?.(
            highlightedNote.relativePath,
            previewTarget.workspaceId,
            previewTarget.root,
          ) ?? null
        "
      />
      <p v-if="!results.length" class="quick-open-message muted" role="status">
        {{ emptyMessage }}
      </p>
      <p v-else-if="busy" class="quick-open-message muted" role="status">
        {{ searchingHeadings ? "正在跳转…" : "正在打开笔记…" }}
      </p>
    </div>
  </BaseDialog>
</template>

<style scoped>
.quick-open {
  display: grid;
  gap: var(--space-3);
}

.quick-open-input {
  width: 100%;
  padding: 8px 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface);
  color: var(--color-text);
  font: inherit;
}

.quick-open-scope {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1);
}

.quick-open-scope button {
  padding: 4px 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface);
  color: var(--color-text);
  font: inherit;
}

.quick-open-scope button[aria-pressed="true"] {
  background: var(--color-accent-soft);
  color: var(--color-accent);
}

.quick-open-results {
  display: grid;
  gap: var(--space-1);
  max-height: min(340px, 50vh);
  overflow-y: auto;
  margin: 0;
  padding: 0;
  list-style: none;
}

.quick-open-results li {
  display: grid;
  gap: 2px;
  padding: 6px var(--space-2);
  border-radius: var(--radius-sm);
  cursor: pointer;
  overflow-wrap: anywhere;
}

.quick-open-results li[aria-selected="true"] {
  background: var(--color-accent-soft);
}

.quick-open-results li[aria-disabled="true"] {
  cursor: wait;
}

.quick-open-results .muted {
  font-size: 12px;
}

.quick-open-message {
  margin: 0;
}
</style>

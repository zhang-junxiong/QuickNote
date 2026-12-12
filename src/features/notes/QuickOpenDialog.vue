<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import BaseDialog from "@/components/ui/BaseDialog.vue";
import QuickOpenNotePreview from "./QuickOpenNotePreview.vue";
import type { NoteSummary, SearchContentMatch } from "@/types/api";
import { parseEditorLineJump, type EditorLineTarget } from "@/features/editor/editor-line-jump";
import { frequentCommands, type WindowCommand } from "@/features/editor/command-history";
import { useQuickBody } from "./use-quick-body";
import ScreenshotSearch from "./ScreenshotSearch.vue";
import type { QuickOpenHeading } from "./document-outline";
import { quickOpenFileName, rankQuickOpenHeadings, rankQuickOpenNotes } from "./quick-open";

const props = defineProps<{
  open: boolean;
  notes?: readonly NoteSummary[];
  previewTarget?: { workspaceId: string; root: string } | null;
  readDraft?: (path: string, workspaceId: string, root: string) => string | null;
  busy: boolean;
  headings?: readonly QuickOpenHeading[];
  commands?: readonly WindowCommand[];
  lineCount?: number;
}>();
const emit = defineEmits<{
  close: [];
  select: [path: string];
  selectHeading: [heading: QuickOpenHeading];
  selectMatch: [path: string, match: SearchContentMatch];
  selectCommand: [id: string, query: string];
  selectLine: [target: EditorLineTarget];
}>();

type Scope = "notes" | "headings" | "body" | "screens" | "commands" | "line";
type Result = { key: string; label: string; context?: string } & (
  | { note: NoteSummary }
  | { heading: QuickOpenHeading }
  | { command: string }
  | { line: EditorLineTarget }
  | { path: string; match: SearchContentMatch }
);

const query = ref("");
const explicitScope = ref<Scope>("notes");
const active = ref(0);
const composing = ref(false);
const input = ref<HTMLInputElement | null>(null);
const list = ref<HTMLElement | null>(null);
const canSearchHeadings = computed(() => props.headings !== undefined);
const canSearchNotes = computed(() => props.notes !== undefined);
const prefix = computed<Scope | null>(() => {
  if (canSearchHeadings.value && /^[@＠]/.test(query.value)) return "headings";
  if (props.commands && /^[>＞]/.test(query.value)) return "commands";
  if (props.lineCount && /^[:：]/.test(query.value)) return "line";
  return null;
});
const scope = computed<Scope>(() =>
  !canSearchNotes.value ? "headings" : (prefix.value ?? explicitScope.value),
);
const searchingHeadings = computed(() => scope.value === "headings");
const searchText = computed(() => (prefix.value ? query.value.slice(1) : query.value));
const previous = ref<{ q: string; scope: Scope }[]>([]);
watch([() => props.previewTarget?.workspaceId, () => props.previewTarget?.root], ([id, root]) => {
  if (!id || !root) return;
  if (previousWorkspace !== id || previousRoot !== root) previous.value = [];
  previousWorkspace = id;
  previousRoot = root;
});
let previousWorkspace = "",
  previousRoot = "";
const body = useQuickBody(
  () => (props.open && !composing.value ? scope.value : ""),
  () => props.previewTarget,
  () => searchText.value.trim(),
);
const results = computed<Result[]>(() => {
  if (!props.open) return [];
  if (scope.value === "screens") return [];
  if (scope.value === "body")
    return body.hits.value.flatMap((hit) =>
      hit.contentMatch
        ? [
            {
              key: "body-" + hit.relativePath,
              path: hit.relativePath,
              label: hit.snippet || hit.title,
              context: hit.relativePath,
              match: hit.contentMatch,
            },
          ]
        : [],
    );
  if (scope.value === "line") {
    const result = parseEditorLineJump(query.value, props.lineCount ?? 0);
    if (result?.kind !== "valid") return [];
    return [
      {
        key: "line",
        label:
          "跳到第 " +
          result.target.line +
          " 行" +
          (result.target.column ? "，第 " + result.target.column + " 列" : ""),
        line: result.target,
      },
    ];
  }
  if (scope.value === "commands") {
    const term = searchText.value.trim().normalize("NFKC").toLowerCase();
    const items = frequentCommands(props.commands ?? [])
      .filter((c) => (c.label + " " + c.id + " " + (c.shortcut ?? "")).toLowerCase().includes(term))
      .map((c) => ({
        key: "cmd-" + c.id,
        label: c.label,
        context: c.shortcut,
        command: c.id,
      }));
    if (props.lineCount && term)
      items.push({
        key: "cmd-editor-all",
        label: "搜索其他编辑命令",
        context: searchText.value.trim(),
        command: "editor-all",
      });
    return items;
  }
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
  if (scope.value === "body")
    return body.busy.value
      ? "正在搜索本机正文…"
      : body.error.value ||
          (searchText.value.trim() ? "没有匹配的正文。" : "输入关键词搜索当前工作区正文。");
  if (scope.value === "line")
    return "输入 :行号 或 :行号:列号。当前文档共 " + props.lineCount + " 行。";
  if (scope.value === "commands") return "没有匹配的命令。";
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
watch([query, scope], () => {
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
  const q = searchText.value.trim();
  if (
    q &&
    q.length <= 80 &&
    props.previewTarget &&
    ["notes", "headings", "body"].includes(scope.value)
  ) {
    previous.value = [
      { q, scope: scope.value },
      ...previous.value.filter((v) => v.q !== q || v.scope !== scope.value),
    ].slice(0, 4);
  }
  if ("command" in result) emit("selectCommand", result.command, q);
  else if ("line" in result) emit("selectLine", result.line);
  else if ("match" in result) emit("selectMatch", result.path, result.match);
  else if ("heading" in result) emit("selectHeading", result.heading);
  else emit("select", result.note.relativePath);
}

function setScope(scope: Scope) {
  if (props.busy || composing.value) return;
  if (prefix.value) query.value = searchText.value.trimStart();
  explicitScope.value = scope;
  if (scope !== "screens") void nextTick(() => input.value?.focus());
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
    :title="
      searchingHeadings
        ? '快速打开标题'
        : scope === 'screens'
          ? '搜索截图文字'
          : scope === 'commands'
            ? '快捷命令'
            : '快速打开笔记'
    "
    width="560px"
    @close="emit('close')"
  >
    <div class="quick-open" :aria-busy="busy">
      <div
        v-if="canSearchNotes && (canSearchHeadings || previewTarget || commands)"
        class="quick-open-scope"
        role="group"
        aria-label="搜索范围"
      >
        <button
          type="button"
          :aria-pressed="scope === 'notes'"
          :disabled="busy"
          @click="setScope('notes')"
        >
          笔记
        </button>
        <button
          v-if="previewTarget"
          type="button"
          :aria-pressed="scope === 'body'"
          :disabled="busy"
          @click="setScope('body')"
        >
          正文
        </button>
        <button
          v-if="previewTarget"
          type="button"
          :aria-pressed="scope === 'screens'"
          :disabled="busy"
          @click="setScope('screens')"
        >
          截图
        </button>
        <button
          v-if="canSearchHeadings"
          type="button"
          :aria-pressed="searchingHeadings"
          :disabled="busy"
          @click="setScope('headings')"
        >
          当前文档标题
        </button>
        <button
          v-if="commands"
          type="button"
          :aria-pressed="scope === 'commands'"
          :disabled="busy"
          @click="setScope('commands')"
        >
          命令
        </button>
      </div>
      <ScreenshotSearch
        v-if="scope === 'screens' && previewTarget"
        embedded
        :workspace-id="previewTarget.workspaceId"
        :root="previewTarget.root"
        :initial-query="query"
        @close="emit('close')"
        @open="(hit) => emit('selectMatch', hit.relativePath, hit.contentMatch)"
      />
      <template v-else>
        <input
          ref="input"
          v-model="query"
          class="quick-open-input"
          type="text"
          role="combobox"
          :aria-label="
            scope === 'body'
              ? '搜索正文'
              : scope === 'commands'
                ? '搜索快捷命令'
                : scope === 'line'
                  ? '跳转到行'
                  : searchingHeadings
                    ? '搜索当前文档标题'
                    : '按文件名或路径查找笔记'
          "
          aria-autocomplete="list"
          aria-controls="quick-open-results"
          :aria-expanded="open"
          :aria-activedescendant="results.length ? resultId(active) : undefined"
          :aria-describedby="highlightedNote && previewTarget ? 'quick-open-preview' : undefined"
          :placeholder="
            scope === 'commands'
              ? '输入命令或快捷键…'
              : scope === 'body'
                ? '搜索本工作区笔记正文…'
                : searchingHeadings
                  ? '搜索标题或上级标题…'
                  : canSearchHeadings
                    ? '文件名或路径，@ 标题，> 命令，: 行号…'
                    : '搜索文件名或路径…'
          "
          autocomplete="off"
          spellcheck="false"
          :readonly="busy"
          @compositionstart="composing = true"
          @compositionend="composing = false"
          @keydown="onKeydown"
        />
        <div v-if="previous.length && !query && scope === 'notes'" class="recent-terms">
          <span>最近搜索</span>
          <button
            v-for="h in previous"
            :key="h.scope + h.q"
            type="button"
            :title="h.q"
            @click="
              setScope(h.scope);
              query = h.q;
            "
          >
            {{ h.q }}
          </button>
          <button type="button" @click="previous = []">清空</button>
        </div>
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
      </template>
    </div>
  </BaseDialog>
</template>

<style scoped>
.recent-terms {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  color: var(--color-text-muted);
  font-size: 12px;
}
.recent-terms button {
  font: inherit;
  color: inherit;
  padding: 3px 6px;
  max-width: 110px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  border: none;
  background: var(--color-surface-muted);
  border-radius: 4px;
  cursor: pointer;
}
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

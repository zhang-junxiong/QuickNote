<script setup lang="ts">
import { computed, nextTick, onMounted, ref, useId, watch } from "vue";
import { frequentCommands, recordCommand } from "./command-history";
import BaseDialog from "@/components/ui/BaseDialog.vue";
import type { EditorMenuItem } from "./EditorContextMenu.vue";
import { parseEditorLineJump, type EditorLineTarget } from "./editor-line-jump";

type PaletteItem = Pick<EditorMenuItem, "id" | "label" | "shortcut">;

const props = defineProps<{
  items: readonly PaletteItem[];
  lineCount?: number;
  initialQuery?: string;
  globalOnly?: boolean;
}>();
const emit = defineEmits<{
  close: [];
  select: [id: string];
  previewLine: [target: EditorLineTarget | null];
  selectLine: [target: EditorLineTarget];
}>();

const aliases: Record<string, string> = {
  find: "搜索 find search",
  replace: "搜索替换 find replace search",
  copyMarkdown: "copy source markdown",
  "copy-markdown": "copy source markdown",
  "copy-table-markdown": "copy table source markdown",
  copyHtmlCode: "copy html code markup html 源码",
  "copy-html-code": "copy html code markup html 源码",
  "copy-table-html-code": "copy table html code markup html 源码",
  selectBlock: "选择段落 select paragraph block",
  deleteBlock: "删除段落 delete paragraph block",
  paragraphBefore: "insert paragraph before block",
  paragraphAfter: "insert paragraph after block",
  chineseSpacing: "中文排版 中英混排 chinese latin spacing",
  chineseCornerQuotes: "中文排版 引号 chinese corner quotes",
  copyCode: "copy code content fence",
  indentCodeSelection: "auto indent selected code",
  indentCodeBlock: "auto indent whole code block",
  "select-table-block": "select table block",
  "delete-table-block": "delete table block",
  pastePlain: "paste plain text",
  pasteTable: "paste table tsv spreadsheet",
  table: "insert create table grid",
  callout: "alert admonition note tip important warning caution 提示块 转换 类型",
  jumpLinkDefinition: "reference definition source link 引用式链接 跳转",
  insertSnippet: "insert snippet reusable 片段",
  resize: "resize table grid",
  "select-current-row": "select table row",
  "select-current-column": "select table column",
  "add-row": "insert add table row",
  "add-row-before": "insert add table row above before",
  "delete-row": "delete remove table row",
  "add-column": "insert add table column",
  "add-column-before": "insert add table column left before",
  "delete-column": "delete remove table column",
  "paragraph-before": "insert paragraph before table",
  "paragraph-after": "insert paragraph after table",
  link: "insert edit hyperlink url link",
  openLink: "open hyperlink link url",
  localImages: "insert image picture attachment",
  bold: "strong bold",
  italic: "italic emphasis",
  strike: "strikethrough strike",
  orderedList: "ordered numbered list",
  bulletList: "unordered bullet list",
  taskList: "待办 清单 复选框 task list todo checklist checkbox",
  taskStatus: "完成待办 勾选 取消勾选 toggle task status complete incomplete",
  tableOfContents: "outline table of contents toc",
  inlineFormula: "formula math inline latex",
  formulaBlock: "formula math block latex",
  pageBreak: "page break pagination print 打印 换页",
  help: "help shortcuts keyboard",
  "jump-line": "跳到行 跳转行 定位 行号 列号 goto go to line number column",
};

const listId = useId();
const lineDescriptionId = `${listId}-line`;
const query = ref(props.initialQuery ?? "");
const active = ref(0);
const composing = ref(false);
const input = ref<HTMLInputElement | null>(null);
const list = ref<HTMLUListElement | null>(null);
const normalize = (text: string) => text.normalize("NFKC").toLowerCase();
const compactKeys = (text: string) => normalize(text).replace(/[\s+]/g, "");
const lineQuery = computed(() =>
  props.lineCount === undefined ? null : parseEditorLineJump(query.value, props.lineCount),
);
const lineTarget = computed(() =>
  lineQuery.value?.kind === "valid" ? lineQuery.value.target : null,
);
const lineMessage = computed(() => {
  if (lineQuery.value?.kind !== "invalid") return "输入行号，可加冒号或逗号指定列号。";
  switch (lineQuery.value.reason) {
    case "line-zero":
      return "行号从 1 开始。";
    case "column-zero":
      return "列号从 1 开始。";
    case "overflow":
      return "行号或列号太大。";
    case "line-limit":
      return `当前文档只有 ${props.lineCount} 行。`;
    default:
      return "请输入 :行号、:行号:列号 或 :行号,列号。";
  }
});
const matches = computed(() => {
  if (lineQuery.value) return [];
  const items: readonly PaletteItem[] =
    props.lineCount === undefined || props.items.some(({ id }) => id === "jump-line")
      ? props.items
      : [...props.items, { id: "jump-line", label: "跳转到行…" }];
  const search = normalize(query.value).trim();
  if (!search) return frequentCommands(items);
  const words = search.split(/\s+/);
  const keys = compactKeys(search);
  return items.filter((item) => {
    const description = normalize(`${item.label} ${item.id} ${aliases[item.id] ?? ""}`);
    return (
      words.every((word) => description.includes(word)) ||
      Boolean(item.shortcut && keys && compactKeys(item.shortcut).includes(keys))
    );
  });
});

onMounted(() => input.value?.focus());
watch(query, () => {
  active.value = 0;
});
watch(matches, (items) => {
  active.value = Math.min(active.value, Math.max(0, items.length - 1));
});
let previewed: EditorLineTarget | null = null;
watch([lineTarget, composing], ([target, isComposing]) => {
  if (isComposing) return;
  if (previewed?.line === target?.line && previewed?.column === target?.column) return;
  previewed = target;
  emit("previewLine", target);
});

const optionId = (index: number) => `${listId}-option-${index}`;

function select(id: string) {
  if (composing.value) return;
  if (id === "jump-line" && props.lineCount !== undefined) {
    query.value = ":";
    void nextTick(() => input.value?.focus());
    return;
  }
  recordCommand(id);
  emit("select", id);
}

function selectLine() {
  if (!composing.value && lineTarget.value) emit("selectLine", lineTarget.value);
}

async function onKeydown(event: KeyboardEvent) {
  if (composing.value || event.isComposing || event.keyCode === 229) {
    event.stopPropagation();
    return;
  }
  if (!["ArrowUp", "ArrowDown", "Enter", "Escape"].includes(event.key)) return;
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
  event.preventDefault();
  event.stopPropagation();
  if (event.key === "Escape") {
    emit("close");
    return;
  }
  if (lineQuery.value) {
    if (event.key === "Enter" && !event.repeat) selectLine();
    return;
  }
  const { length } = matches.value;
  if (!length) return;
  if (event.key === "Enter") {
    const item = matches.value[active.value];
    if (!event.repeat && item) select(item.id);
    return;
  }
  const step = event.key === "ArrowDown" ? 1 : -1;
  active.value = (active.value + length + step) % length;
  await nextTick();
  list.value?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
}
</script>

<template>
  <BaseDialog
    :open="true"
    :title="globalOnly ? '全局命令' : '编辑命令'"
    width="520px"
    @close="emit('close')"
  >
    <div class="command-palette">
      <input
        ref="input"
        v-model="query"
        class="command-filter"
        type="text"
        :role="lineQuery ? undefined : 'combobox'"
        :aria-label="lineQuery ? '输入行号或行和列' : globalOnly ? '搜索全局命令' : '搜索编辑命令'"
        :aria-autocomplete="lineQuery ? undefined : 'list'"
        :aria-controls="lineQuery ? undefined : listId"
        :aria-expanded="lineQuery ? undefined : true"
        :aria-activedescendant="matches.length ? optionId(active) : undefined"
        :aria-describedby="lineQuery ? lineDescriptionId : undefined"
        :aria-invalid="lineQuery?.kind === 'invalid' ? true : undefined"
        :placeholder="lineQuery ? '例如 :12 或 :12:5' : '搜索命令或快捷键…'"
        autocomplete="off"
        spellcheck="false"
        @compositionstart="composing = true"
        @compositionend="composing = false"
        @keydown="onKeydown"
      />
      <div v-if="lineQuery" :id="lineDescriptionId">
        <button v-if="lineTarget" class="btn line-action" type="button" @click="selectLine">
          跳到第 {{ lineTarget.line }} 行{{
            lineTarget.column ? `，第 ${lineTarget.column} 列` : ""
          }}
          <kbd>Enter</kbd>
        </button>
        <p v-else class="muted" role="status">{{ lineMessage }}</p>
      </div>
      <ul
        v-else
        :id="listId"
        ref="list"
        class="command-results"
        role="listbox"
        aria-label="编辑命令"
      >
        <li
          v-for="(item, index) in matches"
          :id="optionId(index)"
          :key="item.id"
          role="option"
          :aria-selected="index === active"
          @pointermove="active = index"
          @mousedown.prevent
          @click="select(item.id)"
        >
          <span>{{ item.label }}</span>
          <kbd v-if="item.shortcut">{{ item.shortcut }}</kbd>
        </li>
      </ul>
      <p v-if="!lineQuery && !matches.length" class="muted" role="status">
        {{ query.trim() ? "没有匹配的命令。" : "当前位置没有可用命令。" }}
      </p>
    </div>
  </BaseDialog>
</template>

<style scoped>
.command-palette {
  display: grid;
  gap: var(--space-2);
}

.command-filter {
  width: 100%;
  min-width: 0;
  padding: 8px 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface);
  color: var(--color-text);
  font: inherit;
}

.command-results {
  display: grid;
  gap: var(--space-1);
  max-height: min(330px, 48vh);
  overflow-y: auto;
  margin: 0;
  padding: 0;
  list-style: none;
}

.command-results li {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  padding: 6px var(--space-2);
  border-radius: var(--radius-sm);
  cursor: pointer;
  overflow-wrap: anywhere;
}

.command-results li[aria-selected="true"] {
  background: var(--color-accent-soft);
}

.line-action {
  display: flex;
  justify-content: space-between;
  width: 100%;
}

.command-palette kbd {
  flex-shrink: 0;
  color: var(--color-text-muted);
  font-size: 12px;
}

.command-palette p {
  margin: 0;
}
</style>

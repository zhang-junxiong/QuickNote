<script setup lang="ts">
import {
  computed,
  defineComponent,
  h,
  nextTick,
  ref,
  shallowRef,
  watch,
  watchPostEffect,
  type PropType,
  type SlotsType,
  type VNode,
} from "vue";
import AppIcon from "@/components/ui/AppIcon.vue";
import { useAppStore } from "@/stores/app";
import { numberDocumentHeadings, type DocumentHeading } from "./document-outline";
import type { OutlineSectionMove } from "./outline-section-move";

const props = defineProps<{
  headings: DocumentHeading[];
  activePosition: number | null;
  documentKey: string | null;
  collapsedByDocument: Map<string, Set<string>>;
  displayMode: "tree" | "flat";
  closeLabel?: string;
  markdown?: string;
  sectionSiblings?: ReadonlyMap<number, readonly number[]>;
}>();
const emit = defineEmits<{
  close: [];
  jump: [index: number];
  "move-section": [request: OutlineSectionMove, markdown: string, documentKey: string];
  "update:displayMode": [mode: "tree" | "flat"];
}>();
const app = useAppStore();
const outline = ref<HTMLElement | null>(null);
const filterInput = ref<HTMLInputElement | null>(null);
const closeOutline = ref<HTMLButtonElement | null>(null);
const headingList = ref<HTMLUListElement | null>(null);
const query = ref("");
const dragSection = shallowRef<{ source: number; markdown: string; documentKey: string } | null>(
  null,
);
const dropHint = shallowRef<Pick<OutlineSectionMove, "target" | "placement"> | null>(null);

function focusFilter() {
  (filterInput.value ?? closeOutline.value)?.focus();
}

defineExpose({ focusFilter });

interface OutlineRow {
  heading: DocumentHeading;
  index: number;
  context: string;
  key: string;
  parents: string[];
  children: OutlineRow[];
}

// Keep the nested list structure while sharing the same heading button in both views.
const OutlineBranch = defineComponent({
  props: {
    row: { type: Object as PropType<OutlineRow>, required: true },
    grouped: Boolean,
    collapsed: { type: Object as PropType<ReadonlySet<string>>, required: true },
  },
  slots: Object as SlotsType<{ default: { row: OutlineRow } }>,
  setup(branch, { slots }): () => VNode {
    return () =>
      h("li", [
        slots.default({ row: branch.row }),
        branch.grouped && branch.row.children.length && !branch.collapsed.has(branch.row.key)
          ? h(
              "ul",
              { class: "heading-children" },
              branch.row.children.map((row) =>
                h(
                  OutlineBranch,
                  { row, key: row.key, grouped: true, collapsed: branch.collapsed },
                  { default: slots.default },
                ),
              ),
            )
          : null,
      ]);
  },
});

function comparable(text: string) {
  return text.normalize("NFC").trim().toLowerCase();
}

type HeadingShape = [level: number, title: string, children: HeadingShape[]];

function headingShape({ heading, children }: OutlineRow): HeadingShape {
  return [heading.level, heading.text, children.map(headingShape)];
}

function assignBranchKeys(rows: OutlineRow[], parents: string[] = []) {
  const groups = new Map<string, OutlineRow[]>();
  for (const row of rows) {
    const signature = JSON.stringify([row.heading.level, row.heading.text]);
    const group = groups.get(signature);
    if (group) group.push(row);
    else groups.set(signature, [row]);
  }

  const parent = parents[parents.length - 1] ?? "";
  for (const [signature, group] of groups) {
    // An ordinal alone would transfer a fold to another section on duplicate insertion or reordering.
    const duplicateShape = group.length > 1 ? JSON.stringify(group.map(headingShape)) : "";
    group.forEach((row, index) => {
      row.key = `${parent}/${signature}:${index}:${duplicateShape}`;
      row.parents = parents;
      if (row.children.length) assignBranchKeys(row.children, [...parents, row.key]);
    });
  }
}

const filter = computed(() => comparable(query.value));
const grouped = computed(() => props.displayMode === "tree" && !filter.value);
const headingNumbers = computed(() =>
  app.editorHeadingNumbering ? numberDocumentHeadings(props.headings) : null,
);
const rows = computed(() => {
  const titleCounts = new Map<string, number>();
  const seenTitles = new Map<string, number>();
  const ancestors: OutlineRow[] = [];
  const roots: OutlineRow[] = [];
  for (const { text } of props.headings) titleCounts.set(text, (titleCounts.get(text) ?? 0) + 1);

  const list = props.headings.map((heading, index) => {
    while (ancestors.length && ancestors[ancestors.length - 1]!.heading.level >= heading.level) {
      ancestors.pop();
    }
    const parent = ancestors[ancestors.length - 1];
    const section = ancestors.map(({ heading: ancestor }) => ancestor.text).join(" / ");
    const occurrence = (seenTitles.get(heading.text) ?? 0) + 1;
    seenTitles.set(heading.text, occurrence);
    const duplicate = (titleCounts.get(heading.text) ?? 0) > 1 ? `同名标题 ${occurrence}` : "";
    const context = [section, duplicate].filter(Boolean).join(" · ");

    const row: OutlineRow = {
      heading,
      index,
      context,
      key: "",
      parents: [],
      children: [],
    };
    (parent?.children ?? roots).push(row);
    ancestors.push(row);
    return row;
  });
  assignBranchKeys(roots);
  return { list, roots };
});
const visibleRows = computed(() =>
  grouped.value ? rows.value.roots : rows.value.list.filter(matchesFilter),
);
const activeRow = computed(() =>
  rows.value.list.find(({ heading }) => heading.position === props.activePosition),
);
const emptyBranches = new Set<string>();
const collapsed = computed(() =>
  props.documentKey === null
    ? emptyBranches
    : (props.collapsedByDocument.get(props.documentKey) ?? emptyBranches),
);

function matchesFilter({ heading }: OutlineRow) {
  return !filter.value || comparable(heading.text).includes(filter.value);
}

function siblingSections(position: number) {
  if (filter.value || !props.documentKey || props.markdown === undefined) return undefined;
  const siblings = props.sectionSiblings?.get(position);
  return siblings && siblings.length > 1 ? siblings : undefined;
}

function clearSectionDrag() {
  dragSection.value = null;
  dropHint.value = null;
}

function startSectionDrag(row: OutlineRow, event: DragEvent) {
  const { position: source } = row.heading;
  const { documentKey, markdown } = props;
  if (!event.dataTransfer || !documentKey || markdown === undefined || !siblingSections(source)) {
    event.preventDefault();
    return;
  }
  event.dataTransfer.effectAllowed = "move";
  event.dataTransfer.setData("application/x-quicknote-outline-section", "section");
  dragSection.value = { source, documentKey, markdown };
}

function sectionDropAt(row: OutlineRow, event: DragEvent): OutlineSectionMove | null {
  const current = dragSection.value;
  if (!current || current.documentKey !== props.documentKey || current.markdown !== props.markdown)
    return null;
  const target = row.heading.position;
  const siblings = siblingSections(current.source);
  const from = siblings?.indexOf(current.source) ?? -1;
  const to = siblings?.indexOf(target) ?? -1;
  if (from < 0 || to < 0 || from === to) return null;
  const { top, height } = (event.currentTarget as HTMLElement).getBoundingClientRect();
  const placement = event.clientY < top + height / 2 ? "before" : "after";
  const destination = to + (placement === "after" ? 1 : 0) - (to > from ? 1 : 0);
  if (destination === from) return null;
  return { source: current.source, target, placement };
}

function onSectionDragOver(row: OutlineRow, event: DragEvent) {
  const request = sectionDropAt(row, event);
  dropHint.value = request;
  if (!request) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
}

function onSectionDragLeave(row: OutlineRow, event: DragEvent) {
  const next = event.relatedTarget;
  if (
    dropHint.value?.target === row.heading.position &&
    (!(next instanceof Node) || !(event.currentTarget as Node).contains(next))
  ) {
    dropHint.value = null;
  }
}

function dropSection(row: OutlineRow, event: DragEvent) {
  const request = sectionDropAt(row, event);
  const current = dragSection.value;
  if (current) event.preventDefault();
  clearSectionDrag();
  if (request && current) emit("move-section", request, current.markdown, current.documentKey);
}

async function moveSectionWithKey(row: OutlineRow, event: KeyboardEvent) {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.keyCode === 229 ||
    !event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    (event.key !== "ArrowUp" && event.key !== "ArrowDown")
  )
    return;
  const { position: source } = row.heading;
  const { documentKey, markdown } = props;
  const siblings = siblingSections(source);
  if (!siblings || !documentKey || markdown === undefined) return;
  event.preventDefault();
  event.stopPropagation();
  const direction = event.key === "ArrowUp" ? -1 : 1;
  const target = siblings[siblings.indexOf(source) + direction];
  if (target === undefined) return;
  const button = event.currentTarget as HTMLButtonElement;
  emit(
    "move-section",
    { source, target, placement: direction < 0 ? "before" : "after" },
    markdown,
    documentKey,
  );
  await nextTick();
  if (
    props.documentKey === documentKey &&
    button.isConnected &&
    document.activeElement === document.body
  ) {
    button.focus({ preventScroll: true });
  }
}

watch(
  [() => props.documentKey, () => props.markdown, () => props.sectionSiblings, filter],
  clearSectionDrag,
);

function updateCollapsed(branches: Set<string>) {
  if (props.documentKey === null) return;
  if (branches.size) props.collapsedByDocument.set(props.documentKey, branches);
  else props.collapsedByDocument.delete(props.documentKey);
}

function toggleBranch(row: OutlineRow) {
  const next = new Set(collapsed.value);
  if (!next.delete(row.key)) next.add(row.key);
  updateCollapsed(next);
}

function containsHiddenActive(row: OutlineRow) {
  return collapsed.value.has(row.key) && activeRow.value?.parents.includes(row.key);
}

function headingLabel(row: OutlineRow) {
  const number = headingNumbers.value?.get(row.heading.position);
  return number ? `${number} ${row.heading.text}` : row.heading.text;
}

function branchLabel(row: OutlineRow) {
  const action = collapsed.value.has(row.key) ? "展开" : "收起";
  return [`${action} ${headingLabel(row)}`, row.context, containsHiddenActive(row) && "含当前标题"]
    .filter(Boolean)
    .join("，");
}

async function revealActive() {
  const row = activeRow.value;
  if (!row) return;
  const documentKey = props.documentKey;
  if (!matchesFilter(row)) query.value = "";
  if (grouped.value && row.parents.some((key) => collapsed.value.has(key))) {
    const next = new Set(collapsed.value);
    for (const key of row.parents) next.delete(key);
    updateCollapsed(next);
  }
  await nextTick();
  if (documentKey === props.documentKey && row.heading.position === props.activePosition) {
    headingList.value?.querySelector<HTMLButtonElement>('[aria-current="location"]')?.focus();
  }
}

watch(
  () => props.documentKey,
  () => {
    query.value = "";
  },
);

watch(
  [() => props.documentKey, rows],
  ([, { list }]) => {
    if (!collapsed.value.size) return;
    const foldable = new Set(list.filter(({ children }) => children.length).map(({ key }) => key));
    const valid = new Set([...collapsed.value].filter((key) => foldable.has(key)));
    if (valid.size !== collapsed.value.size) updateCollapsed(valid);
  },
  { immediate: true },
);

watchPostEffect(() => {
  if (
    filter.value ||
    props.activePosition === null ||
    outline.value?.contains(document.activeElement)
  )
    return;
  const list = headingList.value;
  const active = list?.querySelector<HTMLButtonElement>('[aria-current="location"]');
  if (!list || !active || !list.clientHeight) return;

  const listRect = list.getBoundingClientRect();
  const activeRect = active.getBoundingClientRect();
  if (activeRect.top < listRect.top) list.scrollTop += activeRect.top - listRect.top;
  else if (activeRect.bottom > listRect.bottom)
    list.scrollTop += activeRect.bottom - listRect.bottom;
});

function onOutlineKeydown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
  if (event.key === "Escape" && dragSection.value) {
    event.preventDefault();
    event.stopPropagation();
    clearSectionDrag();
  } else if (event.key === "Escape" && query.value) {
    event.preventDefault();
    event.stopPropagation();
    query.value = "";
    filterInput.value?.focus();
  } else if (event.key === "ArrowDown" && event.target === filterInput.value) {
    const first = headingList.value?.querySelector<HTMLButtonElement>(".heading-button");
    if (!first) return;
    event.preventDefault();
    first.focus();
  }
}
</script>

<template>
  <section ref="outline" class="document-outline" aria-label="文档大纲" @keydown="onOutlineKeydown">
    <div class="outline-title">
      <span>文档大纲</span>
      <button
        class="icon-btn"
        type="button"
        ref="closeOutline"
        :title="closeLabel ?? '返回文件夹'"
        :aria-label="closeLabel ?? '返回文件夹'"
        @click="emit('close')"
      >
        <span v-if="closeLabel" aria-hidden="true">×</span>
        <AppIcon v-else name="back" :size="14" />
      </button>
    </div>
    <input
      v-if="headings.length"
      ref="filterInput"
      v-model="query"
      class="outline-filter"
      type="text"
      placeholder="筛选标题…"
      aria-label="筛选大纲标题"
      autocomplete="off"
      spellcheck="false"
    />
    <div v-if="headings.length" class="outline-actions">
      <div class="outline-modes" role="group" aria-label="大纲显示方式">
        <button
          type="button"
          :aria-pressed="displayMode === 'tree'"
          @click="emit('update:displayMode', 'tree')"
        >
          树形
        </button>
        <button
          type="button"
          :aria-pressed="displayMode === 'flat'"
          @click="emit('update:displayMode', 'flat')"
        >
          列表
        </button>
      </div>
      <button type="button" :disabled="!activeRow" @click="revealActive">定位当前标题</button>
    </div>
    <ul v-if="visibleRows.length" ref="headingList" class="heading-list" aria-label="标题">
      <OutlineBranch
        v-for="entryRoot in visibleRows"
        :key="entryRoot.key"
        :row="entryRoot"
        :grouped="grouped"
        :collapsed="collapsed"
      >
        <template #default="{ row: entry }">
          <div
            class="heading-row"
            :style="{ paddingInlineStart: grouped ? 10 * entry.parents.length + 'px' : '0' }"
            :class="{
              'section-drop-before':
                dropHint?.target === entry.heading.position && dropHint.placement === 'before',
              'section-drop-after':
                dropHint?.target === entry.heading.position && dropHint.placement === 'after',
            }"
            @dragover="onSectionDragOver(entry, $event)"
            @dragleave="onSectionDragLeave(entry, $event)"
            @drop="dropSection(entry, $event)"
          >
            <button
              v-if="grouped && entry.children.length"
              class="branch-toggle"
              type="button"
              :aria-expanded="!collapsed.has(entry.key)"
              :class="{ 'contains-active': containsHiddenActive(entry) }"
              :aria-label="branchLabel(entry)"
              @click="toggleBranch(entry)"
            >
              <AppIcon name="chevron" :size="13" />
            </button>
            <span v-else-if="grouped" class="branch-placeholder" />
            <button
              class="heading-button"
              type="button"
              :title="entry.heading.text"
              :draggable="!!siblingSections(entry.heading.position)"
              :aria-keyshortcuts="
                siblingSections(entry.heading.position) ? 'Alt+ArrowUp Alt+ArrowDown' : undefined
              "
              :aria-label="`${headingLabel(entry)}，${entry.heading.level} 级标题${entry.context ? '，' + entry.context : ''}`"
              :aria-current="entry.heading.position === activePosition ? 'location' : undefined"
              @dragstart="startSectionDrag(entry, $event)"
              @dragend="clearSectionDrag"
              @keydown="moveSectionWithKey(entry, $event)"
              @click="emit('jump', entry.index)"
            >
              <span
                v-if="headingNumbers?.has(entry.heading.position)"
                class="outline-heading-number"
                aria-hidden="true"
                >{{ headingNumbers.get(entry.heading.position) }}</span
              >
              <span>{{ entry.heading.text }}</span>
              <span
                v-if="siblingSections(entry.heading.position)"
                class="section-grip"
                title="拖动章节或按 Alt+↑ / Alt+↓"
                aria-hidden="true"
              />
              <span v-if="filter && entry.context" class="heading-context" aria-hidden="true">{{
                entry.context
              }}</span>
            </button>
          </div>
        </template>
      </OutlineBranch>
    </ul>
    <p v-else class="outline-empty muted" role="status">
      {{ headings.length ? "没有匹配的标题。" : "当前笔记没有标题。" }}
    </p>
  </section>
</template>

<style scoped>
.document-outline {
  display: flex;
  min-height: 0;
  flex: 1;
  flex-direction: column;
}

.outline-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 var(--space-2) var(--space-2);
  color: var(--color-text-muted);
  font-size: 12px;
  font-weight: 600;
}

.heading-list {
  min-height: 0;
  overflow-y: auto;
  margin: 0;
  padding: 0;
  list-style: none;
}

.heading-list :deep(.heading-children) {
  margin: 0;
  padding: 0;
  list-style: none;
}

.outline-filter {
  min-width: 0;
  margin: 0 var(--space-2) var(--space-2);
  padding: 6px var(--space-2);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface);
  color: var(--color-text);
  font: inherit;
  font-size: 12px;
}

.outline-actions,
.outline-modes {
  display: flex;
  align-items: center;
  gap: 2px;
}

.outline-actions {
  flex-wrap: wrap;
  justify-content: space-between;
  margin: 0 var(--space-2) var(--space-1);
}

.outline-actions button,
.branch-toggle {
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-muted);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.outline-actions button {
  padding: 4px 6px;
  white-space: nowrap;
}

.outline-actions button:hover:not(:disabled),
.branch-toggle:hover {
  background: var(--color-surface);
}

.outline-actions button:disabled {
  opacity: 0.55;
  cursor: default;
}

.outline-actions button[aria-pressed="true"],
.branch-toggle.contains-active {
  background: var(--color-accent-soft);
  color: var(--color-accent);
}

.heading-row {
  position: relative;
  display: flex;
  align-items: flex-start;
}

.branch-toggle,
.branch-placeholder {
  display: grid;
  width: 22px;
  height: 26px;
  flex: 0 0 auto;
  place-items: center;
  padding: 0;
}

.branch-toggle[aria-expanded="true"] :deep(svg) {
  transform: rotate(90deg);
}

.heading-button {
  position: relative;
  width: 100%;
  min-width: 0;
  padding: 6px var(--space-2);
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text);
  font: inherit;
  font-size: 13px;
  text-align: left;
  overflow-wrap: anywhere;
  cursor: pointer;
}

.heading-button[draggable="true"] {
  padding-inline-end: 24px;
}

.section-grip {
  position: absolute;
  inset: 8px 6px auto auto;
  width: 9px;
  height: 12px;
  background: radial-gradient(circle, currentColor 1px, transparent 1.5px) 0 0 / 4px 4px;
  color: var(--color-text-muted);
  cursor: grab;
}

.section-drop-before {
  box-shadow: inset 0 2px var(--color-accent);
}

.section-drop-after {
  box-shadow: inset 0 -2px var(--color-accent);
}

.heading-button:hover,
.heading-button:focus-visible {
  background: var(--color-surface);
}

.heading-button[aria-current="location"] {
  background: var(--color-accent-soft);
  color: var(--color-accent);
  font-weight: 600;
}

.outline-heading-number {
  display: inline-block;
  margin-inline-end: 0.45em;
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  user-select: none;
}

.heading-context {
  display: block;
  color: var(--color-text-muted);
  font-size: 11px;
  font-weight: 400;
}

.outline-empty {
  margin: 0 var(--space-2);
  font-size: 12px;
}
</style>

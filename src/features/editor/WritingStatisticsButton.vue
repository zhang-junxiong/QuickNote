<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useId } from "vue";
import type { WritingStatistics, WritingStatisticsSnapshot } from "./writing-statistics";

type Metric = keyof WritingStatistics | "readingTime";
const metrics: { key: Metric; label: string; unit: string }[] = [
  { key: "words", label: "字词", unit: "字词" },
  { key: "characters", label: "正文字符", unit: "正文字符" },
  { key: "sourceCharacters", label: "Markdown 字符", unit: "Markdown 字符" },
  { key: "lines", label: "行数", unit: "行" },
  { key: "readingTime", label: "预计阅读", unit: "" },
];
const props = defineProps<{ statistics: WritingStatisticsSnapshot }>();
const currentMetric = defineModel<Metric>({ default: "words" });
const id = useId();
const root = ref<HTMLElement | null>(null);
const trigger = ref<HTMLButtonElement | null>(null);
const open = ref(false);
const readingWordsPerMinute = 300;
const number = new Intl.NumberFormat("zh-CN");

function formatMetric(stats: WritingStatistics, metric: Metric) {
  if (metric !== "readingTime") return number.format(stats[metric]);
  if (!stats.words) return "0 分钟";
  if (stats.words < readingWordsPerMinute) return "不到 1 分钟";
  return number.format(Math.ceil(stats.words / readingWordsPerMinute)) + " 分钟";
}

const summary = computed(() => {
  const metric = metrics.find((item) => item.key === currentMetric.value) ?? metrics[0]!;
  const value = formatMetric(props.statistics.selection ?? props.statistics.document, metric.key);
  return metric.unit ? `${value} ${metric.unit}` : value;
});

function dismissOutside(event: PointerEvent) {
  if (event.target instanceof Node && !root.value?.contains(event.target)) open.value = false;
}

function escape(event: KeyboardEvent) {
  if (!open.value || event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
  open.value = false;
  if (document.querySelector('dialog[open], [role="dialog"][aria-modal="true"], [role="menu"]')) {
    return;
  }
  if (root.value?.contains(document.activeElement)) trigger.value?.focus();
  event.preventDefault();
  event.stopPropagation();
}

onMounted(() => {
  window.addEventListener("pointerdown", dismissOutside, true);
  window.addEventListener("keydown", escape, true);
});

onBeforeUnmount(() => {
  window.removeEventListener("pointerdown", dismissOutside, true);
  window.removeEventListener("keydown", escape, true);
});
</script>

<template>
  <div ref="root" class="writing-statistics">
    <button
      ref="trigger"
      class="writing-statistics-trigger"
      type="button"
      aria-label="写作统计"
      :aria-expanded="open"
      :aria-controls="open ? id : undefined"
      title="写作统计"
      @mousedown.prevent
      @click="open = !open"
    >
      {{ statistics.selection ? "选区 " : "" }}{{ summary }}
    </button>
    <section v-if="open" :id="id" class="writing-statistics-panel" aria-label="写作统计">
      <table aria-label="写作统计明细">
        <thead>
          <tr>
            <th scope="col">统计项目</th>
            <th scope="col">全文</th>
            <th v-if="statistics.selection" scope="col">选区</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="metric in metrics" :key="metric.key" :data-stat="metric.key">
            <th scope="row">
              <button
                class="metric-button"
                type="button"
                :aria-pressed="currentMetric === metric.key"
                :title="`在底栏显示${metric.label}`"
                @mousedown.prevent
                @click="currentMetric = metric.key"
              >
                {{ metric.label }}
              </button>
            </th>
            <td data-scope="document">{{ formatMetric(statistics.document, metric.key) }}</td>
            <td v-if="statistics.selection" data-scope="selection">
              {{ formatMetric(statistics.selection, metric.key) }}
            </td>
          </tr>
        </tbody>
      </table>
      <p>按每分钟 300 字词估算。正文字符统计可见字形。</p>
    </section>
  </div>
</template>

<style scoped>
.writing-statistics {
  position: relative;
  flex-shrink: 0;
}

.writing-statistics-trigger,
.metric-button {
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}

.writing-statistics-trigger {
  padding: 2px 5px;
}

.writing-statistics-trigger:is(:hover, [aria-expanded="true"]),
.metric-button:hover {
  background: var(--color-surface-muted);
  color: var(--color-text);
}

.writing-statistics-panel {
  position: absolute;
  z-index: 65;
  left: 0;
  bottom: calc(100% + 8px);
  min-width: max-content;
  padding: var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-surface);
  color: var(--color-text);
  box-shadow: var(--shadow-md);
  font-size: 12px;
}

.writing-statistics-panel table {
  width: 100%;
  border-collapse: collapse;
  font-variant-numeric: tabular-nums;
}

.writing-statistics-panel :is(th, td) {
  padding: 2px 6px;
  text-align: right;
  white-space: nowrap;
}

.writing-statistics-panel th:first-child {
  padding-left: 0;
  text-align: left;
}

.writing-statistics-panel thead {
  color: var(--color-text-muted);
  border-bottom: 1px solid var(--color-border);
}

.writing-statistics-panel p {
  margin: 6px 0 0;
  color: var(--color-text-muted);
  white-space: normal;
}

.metric-button {
  padding: 2px 4px;
}

.metric-button[aria-pressed="true"] {
  color: var(--color-accent);
}

@media (max-width: 480px) {
  .writing-statistics-panel {
    position: fixed;
    left: 8px;
    bottom: 36px;
    width: max-content;
    min-width: 0;
    max-width: calc(100vw - 16px);
    max-height: calc(100vh - 44px);
    overflow: auto;
  }
}
</style>

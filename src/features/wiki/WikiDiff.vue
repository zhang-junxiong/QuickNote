<script setup lang="ts">
import { computed } from "vue";

const props = withDefaults(
  defineProps<{
    before: string | null;
    after: string | null;
    beforeLabel?: string;
    afterLabel?: string;
  }>(),
  { beforeLabel: "磁盘原文", afterLabel: "候选内容" },
);

const lines = computed(() => {
  const before = props.before?.split(/\r?\n/) ?? [];
  const after = props.after?.split(/\r?\n/) ?? [];
  const width = after.length + 1;
  const unchangedBefore = new Set<number>();
  const unchangedAfter = new Set<number>();
  // 长篇文档仍可逐字阅读，避免构建过大的差异表阻塞界面。
  const highlighted = (before.length + 1) * width <= 100_000;
  if (highlighted) {
    const lengths = new Uint32Array((before.length + 1) * width);
    for (let left = before.length - 1; left >= 0; left -= 1) {
      for (let right = after.length - 1; right >= 0; right -= 1) {
        lengths[left * width + right] =
          before[left] === after[right]
            ? lengths[(left + 1) * width + right + 1]! + 1
            : Math.max(lengths[(left + 1) * width + right]!, lengths[left * width + right + 1]!);
      }
    }
    let left = 0;
    let right = 0;
    while (left < before.length && right < after.length) {
      if (before[left] === after[right]) {
        unchangedBefore.add(left++);
        unchangedAfter.add(right++);
      } else if (lengths[(left + 1) * width + right]! >= lengths[left * width + right + 1]!) {
        left += 1;
      } else {
        right += 1;
      }
    }
  }
  return { before, after, unchangedBefore, unchangedAfter, highlighted };
});
</script>

<template>
  <p v-if="!lines.highlighted" class="muted">文档较长，显示并排全文。</p>
  <div class="diff-panes">
    <section :aria-label="beforeLabel">
      <h3>{{ beforeLabel }}</h3>
      <div v-if="before === null" class="blank muted">无现有文件</div>
      <pre v-else-if="!lines.highlighted" tabindex="0" :aria-label="beforeLabel">{{ before }}</pre>
      <pre v-else tabindex="0" :aria-label="beforeLabel + '内容'"><span
        v-for="(line, index) in lines.before"
        :key="index"
        :class="{ removed: lines.highlighted && !lines.unchangedBefore.has(index) }"
      ><span aria-hidden="true" class="line-no">{{ index + 1 }}</span>{{ line || " " }}</span></pre>
    </section>
    <section :aria-label="afterLabel">
      <h3>{{ afterLabel }}</h3>
      <div v-if="after === null" class="blank muted">确认将移除这篇发布文档</div>
      <pre v-else-if="!lines.highlighted" tabindex="0" :aria-label="afterLabel">{{ after }}</pre>
      <pre
        v-else
        tabindex="0"
        :aria-label="afterLabel === '候选内容' ? '候选文档内容' : afterLabel + '内容'"
      ><span
        v-for="(line, index) in lines.after"
        :key="index"
        :class="{ added: lines.highlighted && !lines.unchangedAfter.has(index) }"
      ><span aria-hidden="true" class="line-no">{{ index + 1 }}</span>{{ line || " " }}</span></pre>
    </section>
  </div>
</template>

<style scoped>
.diff-panes {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-2);
}

.diff-panes section {
  min-width: 0;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  overflow: hidden;
}

h3 {
  margin: 0;
  padding: var(--space-1) var(--space-2);
  border-bottom: 1px solid var(--color-border);
  font-size: 12px;
}

pre {
  margin: 0;
  max-height: 240px;
  min-height: 90px;
  overflow: auto;
  font-size: 12px;
  line-height: 1.6;
}

pre > span {
  display: block;
  min-width: max-content;
  padding-right: 8px;
}

.line-no {
  display: inline-block;
  min-width: 42px;
  padding-right: 8px;
  color: var(--color-text-muted);
  text-align: right;
  user-select: none;
}

.blank {
  padding: var(--space-2);
}

.removed {
  background: color-mix(in srgb, var(--color-danger) 12%, transparent);
}

.added {
  background: color-mix(in srgb, var(--color-success) 13%, transparent);
}
</style>

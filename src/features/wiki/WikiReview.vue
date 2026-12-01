<script setup lang="ts">
import { computed, reactive, ref } from "vue";
import BaseDialog from "@/components/ui/BaseDialog.vue";
import type { WikiReviewBatch, WikiReviewDecision } from "@/services/wiki.service";
import WikiDiff from "./WikiDiff.vue";

const props = defineProps<{
  batch: WikiReviewBatch;
  busy: boolean;
  error: string | null;
}>();

const emit = defineEmits<{
  cancel: [];
  publish: [decisions: WikiReviewDecision[]];
}>();

const selected = ref(props.batch.entries[0]?.relativePath ?? "");
const decisions = reactive(new Map<string, WikiReviewDecision>());
const entry = computed(() =>
  props.batch.entries.find((item) => item.relativePath === selected.value),
);
const decision = computed(() => decisions.get(selected.value));
const chosen = computed(() => [...decisions.values()]);
const isWrite = (item: WikiReviewDecision) => !["reject", "keep"].includes(item.action);
const writes = computed(() => chosen.value.filter(isWrite).length);
const unresolved = computed(
  () =>
    props.batch.entries.filter((item) => item.conflict && !decisions.has(item.relativePath)).length,
);
const all = computed<WikiReviewDecision[]>(() =>
  props.batch.entries.map(
    (item) =>
      decisions.get(item.relativePath) ?? {
        relativePath: item.relativePath,
        action: "accept",
      },
  ),
);
const canPublishAll = computed(() => unresolved.value === 0 && all.value.some(isWrite));

function setAction(event: Event) {
  const current = entry.value;
  if (!current) return;
  const action = (event.target as HTMLSelectElement).value as WikiReviewDecision["action"] | "";
  if (!action) decisions.delete(current.relativePath);
  else {
    decisions.set(current.relativePath, {
      relativePath: current.relativePath,
      action,
      ...(action === "edit" ? { content: current.before ?? current.after ?? "" } : {}),
    });
  }
}

function editResult(event: Event) {
  const current = decision.value;
  if (current?.action === "edit") current.content = (event.target as HTMLTextAreaElement).value;
}
</script>

<template>
  <BaseDialog :open="true" title="审阅 Wiki 变更" width="1050px" @close="!busy && emit('cancel')">
    <p v-if="error" class="review-error" role="alert">{{ error }}</p>
    <p v-if="!entry" class="muted">没有需要发布的文档。</p>
    <div v-else class="review-grid">
      <nav class="review-list" aria-label="候选文档">
        <button
          v-for="item in batch.entries"
          :key="item.relativePath"
          type="button"
          class="review-item"
          :aria-pressed="item.relativePath === selected"
          :disabled="busy"
          @click="selected = item.relativePath"
        >
          <strong>{{ item.relativePath }}</strong>
          <span class="muted">{{
            decisions.has(item.relativePath)
              ? "已选择"
              : item.conflict
                ? "待处理冲突"
                : item.after === null
                  ? "移除"
                  : item.before === null
                    ? "新增"
                    : "更新"
          }}</span>
        </button>
      </nav>
      <section class="review-document" aria-label="当前候选差异">
        <header class="row wrap">
          <strong>{{ entry.relativePath }}</strong>
          <span v-if="entry.conflict" class="badge">冲突</span>
        </header>
        <p v-if="entry.reason" class="muted">{{ entry.reason }}</p>
        <WikiDiff :before="entry.before" :after="entry.after" />
        <label class="decision-label">
          处理方式
          <select :value="decision?.action ?? ''" :disabled="busy" @change="setAction">
            <option value="">暂不选择</option>
            <option v-if="!entry.conflict" value="accept">接受候选</option>
            <option v-else value="replace">明确采用候选版本</option>
            <option v-if="entry.before !== null" value="keep">保留磁盘原文</option>
            <option v-if="entry.after !== null" value="edit">编辑最终内容</option>
            <option value="reject">拒绝并跳过</option>
          </select>
        </label>
        <label v-if="decision?.action === 'edit'" class="edited-output">
          最终 Markdown
          <textarea
            :value="decision.content ?? ''"
            :disabled="busy"
            rows="5"
            spellcheck="false"
            @input="editResult"
          />
        </label>
        <button
          class="btn"
          type="button"
          :disabled="busy || !decision || !isWrite(decision)"
          @click="decision && emit('publish', [decision])"
        >
          仅发布当前文档
        </button>
      </section>
    </div>
    <template #footer>
      <button class="btn" type="button" :disabled="busy" @click="emit('cancel')">取消审阅</button>
      <button
        class="btn"
        type="button"
        :disabled="busy || !writes"
        @click="emit('publish', chosen)"
      >
        发布所选（{{ writes }}）
      </button>
      <button
        class="btn btn-primary"
        type="button"
        :disabled="busy || !canPublishAll"
        @click="emit('publish', all)"
      >
        全部确认
      </button>
    </template>
  </BaseDialog>
</template>

<style scoped>
.review-grid {
  display: grid;
  grid-template-columns: minmax(140px, 23%) minmax(0, 1fr);
  gap: var(--space-3);
}

.review-list {
  max-height: 430px;
  overflow: auto;
}

.review-item {
  width: 100%;
  display: grid;
  text-align: left;
  gap: 2px;
  overflow-wrap: anywhere;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  background: transparent;
  margin-bottom: 3px;
  padding: var(--space-2);
  cursor: pointer;
}

.review-item[aria-pressed="true"] {
  background: var(--color-surface-muted);
  border-color: var(--color-border);
}

.review-document {
  display: grid;
  gap: var(--space-2);
  justify-items: start;
}

.review-document > * {
  width: 100%;
}

.review-document p {
  margin: 0;
}

.review-document > .btn {
  width: auto;
}

.decision-label select {
  margin-left: var(--space-2);
}

.edited-output {
  display: grid;
  gap: 2px;
}

select,
textarea {
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface);
  padding: var(--space-1) var(--space-2);
}

.review-error {
  color: var(--color-danger);
  margin-top: 0;
}
</style>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import BaseDialog from "@/components/ui/BaseDialog.vue";
import { invokeCommand, normalizeApiError } from "@/services/ipc";
import type { SearchContentMatch } from "@/types/api";

const props = defineProps<{
  workspaceId: string;
  root: string;
  initialQuery: string;
  embedded?: boolean;
}>();
const input = ref<HTMLInputElement | null>(null);
onMounted(() => input.value?.focus());
type Hit = {
  relativePath: string;
  image: string;
  snippet: string;
  contentMatch: SearchContentMatch;
};
type Cursor = { path: string; image: number };
type Page = {
  hits: Hit[];
  next: Cursor | null;
  checked: number;
  skipped: number;
  scanIncomplete: boolean;
  languages: string;
  bundled: boolean;
};
const emit = defineEmits<{ close: []; open: [hit: Hit] }>();
const query = ref(props.initialQuery);
const hits = ref<Hit[]>([]);
const checked = ref(0);
const skipped = ref(0);
const languages = ref("");
const partial = ref(false);
const busy = ref(false);
const searched = ref(false);
const error = ref("");
let generation = 0;

function stop() {
  generation++;
  if (busy.value) partial.value = true;
  busy.value = false;
}
watch(
  () => [props.workspaceId, props.root],
  () => {
    stop();
    emit("close");
  },
);
onBeforeUnmount(stop);

async function search() {
  const term = query.value.trim();
  if (!term || busy.value) return;
  const current = ++generation;
  const { workspaceId, root: expectedWorkspaceRoot } = props;
  hits.value = [];
  skipped.value = checked.value = 0;
  partial.value = false;
  languages.value = error.value = "";
  searched.value = busy.value = true;
  try {
    let cursor: Cursor | null = null;
    do {
      const page: Page = await invokeCommand("screenshot_search", {
        workspaceId,
        expectedWorkspaceRoot,
        query: term,
        cursor,
      });
      if (current !== generation) return;
      hits.value.push(...page.hits);
      checked.value += page.checked;
      skipped.value += page.skipped;
      partial.value ||= page.scanIncomplete;
      const names: Record<string, string> = {
        chi_sim: "简体中文",
        chi_tra: "繁体中文",
        eng: "英文",
      };
      languages.value = [
        page.bundled ? "内置 OCR" : "系统 OCR",
        page.languages
          .split("+")
          .map((id) => names[id] ?? id)
          .join("、"),
      ].join(" · ");
      cursor = page.next;
    } while (cursor);
  } catch (cause) {
    if (current === generation) error.value = normalizeApiError(cause).message;
  } finally {
    if (current === generation) busy.value = false;
  }
}
</script>

<template>
  <component
    :is="embedded ? 'section' : BaseDialog"
    v-bind="embedded ? {} : { open: true, title: '搜索截图文字', width: '560px' }"
    @close="emit('close')"
  >
    <form class="query" @submit.prevent="search">
      <input
        ref="input"
        v-model="query"
        aria-label="截图关键词"
        placeholder="输入截图中的错误码、型号或文字"
        :disabled="busy"
        autofocus
      />
      <button class="btn btn-primary" type="submit" :disabled="busy || !query.trim()">搜索</button>
      <button v-if="busy" class="btn" type="button" @click="stop">停止</button>
    </form>
    <p class="muted">在本机离线识别笔记引用的 PNG 和 JPEG。安装版已内置简体中文、英文识别。</p>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="searched && !error" aria-live="polite">
      {{ busy ? "正在识别…" : partial ? "部分结果" : "搜索完成" }} · 已检查
      {{ checked }} 处图片，匹配 {{ hits.length }} 处<span v-if="skipped"
        >，跳过 {{ skipped }} 项</span
      ><span v-if="languages"> · {{ languages }}</span>
    </p>
    <ul class="results">
      <li v-for="hit in hits" :key="hit.relativePath + ':' + hit.contentMatch.from">
        <button type="button" @click="emit('open', hit)">
          <strong>{{ hit.snippet }}</strong><span>{{ hit.relativePath }} · {{ hit.image }}</span>
        </button>
      </li>
    </ul>
  </component>
</template>

<style scoped>
.query {
  display: flex;
  gap: 8px;
}
.query input {
  min-width: 0;
  flex: 1;
  padding: 6px 10px;
}
.results {
  list-style: none;
  padding: 0;
  max-height: 45vh;
  overflow: auto;
}
.results button {
  width: 100%;
  text-align: left;
  display: grid;
  gap: 3px;
  padding: 8px;
  overflow-wrap: anywhere;
}
.results span {
  color: var(--color-text-muted);
}
</style>

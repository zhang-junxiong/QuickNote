<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from "vue";
import BaseDialog from "@/components/ui/BaseDialog.vue";
import { normalizeApiError } from "@/services/ipc";
import {
  builtinNoteSnippets,
  noteSnippetService,
  renderNoteSnippet,
  type PreparedSnippet,
} from "./note-snippets";

const props = defineProps<{ title: string; selection: string }>();
const emit = defineEmits<{ insert: [plan: PreparedSnippet]; close: [] }>();

const formId = useId();
const now = new Date();
const previewLimit = 12_000;
const query = ref("");
const search = ref<HTMLInputElement | null>(null);
const choice = ref(builtinNoteSnippets[0]?.id ?? "");
const localEntries = ref<Awaited<ReturnType<typeof noteSnippetService.list>>>([]);
const localSource = ref<{ id: string; markdown: string } | null>(null);
const loading = ref(false);
const reading = ref(false);
const opening = ref(false);
const confirming = ref(false);
const composing = ref(false);
const libraryError = ref("");
const selectionError = ref("");
const confirmationMessage = ref("");
let active = true;
let readRequest = 0;

const localId = (path: string) => `local:${path}`;
const words = computed(() => query.value.normalize("NFKC").toLowerCase().trim().split(/\s+/u));
function matches(label: string): boolean {
  const normalized = label.normalize("NFKC").toLowerCase();
  return words.value.every((word) => normalized.includes(word));
}

const filteredBuiltins = computed(() =>
  builtinNoteSnippets.filter((item) => matches([item.title, ...item.keywords].join(" "))),
);
const filteredLocals = computed(() =>
  localEntries.value.filter(({ path, title }) => matches(`${title} ${path}`)),
);
const selectedLocal = computed(() =>
  localEntries.value.find(({ path }) => localId(path) === choice.value),
);
const source = computed(() => {
  const id = choice.value;
  if (localSource.value?.id === id && selectedLocal.value) return localSource.value.markdown;
  return builtinNoteSnippets.find((item) => item.id === id)?.markdown ?? null;
});
const prepared = computed(() => {
  if (source.value === null) return { plan: null, error: "" };
  try {
    return {
      plan: renderNoteSnippet(source.value, {
        title: props.title,
        now,
        selection: props.selection,
      }),
      error: "",
    };
  } catch (error) {
    return { plan: null, error: normalizeApiError(error).message };
  }
});

watch(
  query,
  () => {
    if (
      !filteredBuiltins.value.some(({ id }) => id === choice.value) &&
      !filteredLocals.value.some(({ path }) => localId(path) === choice.value)
    )
      choice.value = "";
  },
  { flush: "sync" },
);

async function readLocalChoice() {
  const id = choice.value;
  const entry = selectedLocal.value;
  const request = ++readRequest;
  const isCurrent = () => active && request === readRequest && choice.value === id;
  localSource.value = null;
  reading.value = false;
  selectionError.value = "";
  confirmationMessage.value = "";
  if (!id.startsWith("local:")) return;
  if (!entry) {
    selectionError.value = "所选片段已不在列表中，请重新选择";
    return;
  }
  reading.value = true;
  try {
    const markdown = await noteSnippetService.read(entry.path);
    if (isCurrent()) localSource.value = { id, markdown };
  } catch (error) {
    if (isCurrent()) selectionError.value = `无法读取片段：${normalizeApiError(error).message}`;
  } finally {
    if (isCurrent()) reading.value = false;
  }
}

watch(choice, () => void readLocalChoice(), { flush: "sync" });

async function refresh() {
  if (!active || loading.value || confirming.value) return;
  loading.value = true;
  libraryError.value = "";
  try {
    const entries = await noteSnippetService.list();
    if (!active) return;
    localEntries.value = entries;
    if (!confirming.value) await readLocalChoice();
  } catch (error) {
    if (active) libraryError.value = `无法加载本地片段：${normalizeApiError(error).message}`;
  } finally {
    if (active) loading.value = false;
  }
}

async function openFolder() {
  if (!active || opening.value || confirming.value) return;
  opening.value = true;
  libraryError.value = "";
  try {
    await noteSnippetService.openFolder();
  } catch (error) {
    if (active) libraryError.value = `无法打开片段文件夹：${normalizeApiError(error).message}`;
  } finally {
    if (active) opening.value = false;
  }
}

async function insert() {
  const plan = prepared.value.plan;
  if (!active || confirming.value || composing.value || !plan) return;
  const raw = source.value;
  const id = choice.value;
  const path = selectedLocal.value?.path;
  const { title, selection } = props;
  const isCurrent = () =>
    active &&
    choice.value === id &&
    props.title === title &&
    props.selection === selection &&
    (!path || selectedLocal.value?.path === path);
  confirming.value = true;
  confirmationMessage.value = "";
  try {
    if (path) {
      const markdown = await noteSnippetService.read(path);
      if (!isCurrent()) return;
      if (markdown !== raw) {
        localSource.value = { id, markdown };
        confirmationMessage.value = "片段文件已更新，请查看预览后再次插入";
        return;
      }
    }
    if (isCurrent()) emit("insert", plan);
  } catch (error) {
    if (isCurrent()) {
      localSource.value = null;
      selectionError.value = `无法读取片段：${normalizeApiError(error).message}`;
    }
  } finally {
    if (active) confirming.value = false;
  }
}

function close() {
  if (!active) return;
  active = false;
  emit("close");
}

function keepComposition(event: KeyboardEvent) {
  if (
    (composing.value || event.isComposing || event.keyCode === 229) &&
    (event.key === "Enter" || event.key === "Escape")
  )
    event.stopPropagation();
}

onMounted(() => {
  search.value?.focus();
  void refresh();
});
onBeforeUnmount(() => {
  active = false;
});
</script>

<template>
  <BaseDialog open title="插入片段" width="520px" @close="close">
    <form :id="formId" class="snippet-form" @submit.prevent="insert">
      <label class="snippet-field">
        <span>搜索片段</span>
        <input
          ref="search"
          v-model="query"
          type="search"
          :disabled="confirming"
          @compositionstart="composing = true"
          @compositionend="composing = false"
          @keydown="keepComposition"
        />
      </label>
      <label class="snippet-field">
        <span>片段</span>
        <select v-model="choice" :disabled="confirming">
          <option value="" disabled>选择片段</option>
          <optgroup v-if="filteredBuiltins.length" label="内置片段">
            <option v-for="item in filteredBuiltins" :key="item.id" :value="item.id">
              {{ item.title }}
            </option>
          </optgroup>
          <optgroup v-if="filteredLocals.length" label="本地片段">
            <option v-for="item in filteredLocals" :key="item.path" :value="localId(item.path)">
              {{ item.title }}
            </option>
          </optgroup>
          <option v-if="choice.startsWith('local:') && !selectedLocal" :value="choice">
            所选片段（无法读取）
          </option>
        </select>
      </label>
      <div class="snippet-actions">
        <button
          class="btn btn-ghost"
          type="button"
          :disabled="opening || confirming"
          @click="openFolder"
        >
          {{ opening ? "正在打开…" : "打开片段文件夹" }}
        </button>
        <button
          class="btn btn-ghost"
          type="button"
          :disabled="loading || confirming"
          @click="refresh"
        >
          刷新片段
        </button>
      </div>
      <p v-if="loading" class="snippet-status" role="status">正在加载本地片段…</p>
      <p v-if="reading" class="snippet-status" role="status">正在读取片段…</p>
      <p v-if="libraryError" class="snippet-error" role="alert">{{ libraryError }}</p>
      <p v-if="selectionError || prepared.error" class="snippet-error" role="alert">
        {{ selectionError || prepared.error }}
      </p>
      <p v-if="confirmationMessage" class="snippet-status" role="status">
        {{ confirmationMessage }}
      </p>
      <p
        v-if="query && !filteredBuiltins.length && !filteredLocals.length && !loading"
        class="snippet-status"
        role="status"
      >
        没有匹配的片段
      </p>
      <div v-if="prepared.plan" class="snippet-field">
        <span>片段预览</span>
        <pre class="snippet-preview" aria-label="片段预览" tabindex="0">{{
          prepared.plan.markdown.slice(0, previewLimit)
        }}</pre>
        <p v-if="prepared.plan.markdown.length > previewLimit" class="snippet-status">
          仅显示片段开头，插入时保留完整内容。
        </p>
      </div>
    </form>
    <template #footer>
      <button class="btn" type="button" @click="close">取消</button>
      <button
        class="btn btn-primary"
        type="submit"
        :form="formId"
        :disabled="confirming || !prepared.plan"
      >
        {{ confirming ? "正在核对…" : "插入" }}
      </button>
    </template>
  </BaseDialog>
</template>

<style scoped>
.snippet-form {
  display: grid;
  gap: var(--space-3);
}

.snippet-field {
  display: grid;
  gap: var(--space-1);
  font-size: 12px;
  color: var(--color-text-muted);
}

.snippet-field input,
.snippet-field select,
.snippet-preview {
  min-width: 0;
  margin: 0;
  padding: 8px 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface-muted);
  color: var(--color-text);
}

.snippet-preview {
  max-height: 200px;
  overflow: auto;
  overscroll-behavior: contain;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.snippet-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.snippet-status,
.snippet-error {
  margin: 0;
  font-size: 12px;
  color: var(--color-text-muted);
}

.snippet-error {
  color: var(--color-danger);
}
</style>

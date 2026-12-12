<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref } from "vue";
import BaseDialog from "@/components/ui/BaseDialog.vue";
import WikiDiff from "@/features/wiki/WikiDiff.vue";
import { invokeCommand, normalizeApiError } from "@/services/ipc";
import { noteService } from "@/services/note.service";
import { rebaseNoteLinks } from "./markdown/rebase-note-links";

const props = defineProps<{
  menuItem?: boolean;
  path: string;
  workspaceId: string;
  workspaceRoot: string;
  current: string;
  prepare: () => boolean;
}>();
const emit = defineEmits<{ restored: [path: string] }>();
interface Version {
  id: string;
  savedAt: number;
  size: number;
}
const visible = ref(false);
const versions = ref<Version[]>([]);
const selected = ref("");
const historical = ref<{ relativePath: string; content: string } | null>(null);
const loading = ref(false);
const saving = ref(false);
const error = ref("");
const restored = ref("");
const copyMode = ref(false);
const copyText = ref<HTMLTextAreaElement>();
const copyName = ref("");
const trigger = ref<HTMLButtonElement>();
const versionSelect = ref<HTMLSelectElement>();
let request = 0;
const input = () => ({
  workspaceId: props.workspaceId,
  expectedWorkspaceRoot: props.workspaceRoot,
  relativePath: props.path,
});
const date = (stamp: number) => new Date(stamp).toLocaleString("zh-CN", { hour12: false });
function close() {
  if (saving.value) return;
  ++request;
  visible.value = false;
  void nextTick(() => {
    const button = trigger.value;
    if (props.menuItem)
      button
        ?.closest(".action-menu")
        ?.querySelector<HTMLButtonElement>(".action-menu-trigger")
        ?.focus();
    else button?.focus();
  });
}
onBeforeUnmount(() => {
  ++request;
});
defineExpose({ open });
async function open() {
  if (!props.prepare()) return;
  const token = ++request;
  visible.value = true;
  versions.value = [];
  historical.value = null;
  selected.value = "";
  restored.value = "";
  error.value = "";
  loading.value = true;
  try {
    const list = await invokeCommand<Version[]>("note_history_list", { input: input() });
    if (request !== token) return;
    versions.value = list;
    if (list[0]) {
      await select(list[0]);
      await nextTick();
      if (visible.value) versionSelect.value?.focus();
    }
  } catch (err) {
    if (request === token) error.value = normalizeApiError(err).message;
  } finally {
    if (request === token) loading.value = false;
  }
}
async function select(version: Version) {
  const token = ++request;
  selected.value = version.id;
  historical.value = null;
  error.value = "";
  restored.value = "";
  copyMode.value = false;
  loading.value = true;
  const stem = props.path
    .split("/")
    .pop()!
    .replace(/\.(md|markdown)$/i, "");
  const stamp = new Date(version.savedAt);
  const suffix = [
    stamp.getFullYear(),
    stamp.getMonth() + 1,
    stamp.getDate(),
    stamp.getHours(),
    stamp.getMinutes(),
    stamp.getSeconds(),
  ]
    .map((n) => String(n).padStart(2, "0"))
    .join("");
  copyName.value = Array.from(stem).slice(0, 55).join("") + "-历史-" + suffix;
  try {
    const content = await invokeCommand<{ relativePath: string; content: string }>(
      "note_history_read",
      {
        input: input(),
        id: version.id,
      },
    );
    if (token === request) historical.value = content;
  } catch (err) {
    if (token === request) error.value = normalizeApiError(err).message;
  } finally {
    if (token === request) loading.value = false;
  }
}
function changeVersion(event: Event) {
  const version = versions.value.find((v) => v.id === (event.target as HTMLSelectElement).value);
  if (version && !saving.value) void select(version);
}
async function toggleCopyMode() {
  copyMode.value = !copyMode.value;
  if (copyMode.value) {
    await nextTick();
    copyText.value?.focus();
  }
}
async function restore() {
  if (saving.value || loading.value || historical.value === null || !copyName.value.trim()) return;
  const token = request;
  saving.value = true;
  error.value = "";
  try {
    const targetParent = props.path.split("/").slice(0, -1).join("/");
    const document = await noteService.duplicate({
      workspaceId: props.workspaceId,
      expectedWorkspaceRoot: props.workspaceRoot,
      sourceRelativePath: props.path,
      targetParent,
      title: copyName.value.trim(),
      content: rebaseNoteLinks(
        historical.value.content,
        historical.value.relativePath,
        targetParent,
      ),
    });
    if (token === request) {
      restored.value = document.relativePath;
      emit("restored", document.relativePath);
    }
  } catch (err) {
    if (token === request) error.value = normalizeApiError(err).message;
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <button
    ref="trigger"
    :role="menuItem ? 'menuitem' : undefined"
    class="btn btn-ghost"
    type="button"
    title="查看这篇笔记的本机历史版本"
    @click="open"
  >
    历史版本
  </button>
  <BaseDialog :open="visible" title="笔记历史版本" width="min(880px, 94vw)" @close="close">
    <p class="history-path">{{ path }}</p>
    <label v-if="versions.length" class="history-field"
      >选择版本
      <select ref="versionSelect" :value="selected" :disabled="saving" @change="changeVersion">
        <option v-for="version in versions" :key="version.id" :value="version.id">
          {{ date(version.savedAt) }} 修改前
        </option>
      </select>
    </label>
    <p v-if="loading" role="status">正在读取本机历史…</p>
    <p v-else-if="!versions.length && !error">
      还没有历史版本。在 QuickNote 修改并保存这篇笔记后，可以在这里找回修改前的内容。
    </p>
    <p v-if="error" role="alert">{{ error }}</p>
    <template v-if="historical !== null">
      <button type="button" class="btn btn-ghost" :aria-pressed="copyMode" @click="toggleCopyMode">
        {{ copyMode ? "返回版本对比" : "选段复制旧版原文" }}
      </button>
      <label v-if="copyMode" class="history-field"
        >选中所需文字，按 Ctrl+C 复制
        <textarea
          ref="copyText"
          readonly
          :value="historical.content"
          spellcheck="false"
          aria-label="旧版原文"
        />
      </label>
      <WikiDiff
        v-else
        :before="historical.content"
        :after="current"
        before-label="历史版本"
        after-label="当前编辑内容"
      />
      <label class="history-field"
        >同目录副本名称
        <input v-model="copyName" maxlength="80" :disabled="saving" @input="restored = ''" />
      </label>
      <p v-if="restored" role="status">副本已保存到 {{ restored }}</p>
    </template>
    <template #footer>
      <button type="button" class="btn btn-ghost" :disabled="saving" @click="close">关闭</button>
      <button
        v-if="historical !== null"
        type="button"
        class="btn btn-primary"
        :disabled="saving || !!restored || !copyName.trim()"
        @click="restore"
      >
        {{ saving ? "正在保存…" : "恢复为副本" }}
      </button>
    </template>
  </BaseDialog>
</template>

<style scoped>
.history-path {
  overflow-wrap: anywhere;
  color: var(--color-text-muted);
}
.history-field {
  display: grid;
  gap: var(--space-1);
  margin-block: var(--space-2);
}
.history-field textarea {
  height: min(32vh, 260px);
  resize: none;
  white-space: pre-wrap;
  user-select: text;
}
[role="alert"] {
  color: var(--color-danger);
}
</style>

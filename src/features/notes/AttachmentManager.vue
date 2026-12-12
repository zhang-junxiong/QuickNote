<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref, watch } from "vue";
import BaseDialog from "@/components/ui/BaseDialog.vue";
import { invokeCommand, normalizeApiError } from "@/services/ipc";
import { systemService } from "@/services/system.service";
import { useNoteSessionStore } from "@/stores/note-session";
import { useWorkspaceStore } from "@/stores/workspace";
import { useToastStore } from "@/stores/toast";
import { flushActiveTableEdit } from "@/features/editor/markdown/table-widget";

interface Entry {
  path: string;
  notes: string[];
  bytes: number | null;
  recyclable: boolean;
}
interface Report {
  files: Entry[];
  incomplete: boolean;
  hasWiki: boolean;
  notes: number;
}
const props = defineProps<{ workspaceId: string; root: string }>();
const emit = defineEmits<{ close: []; open: [path: string] }>();
const workspace = useWorkspaceStore();
const session = useNoteSessionStore();
const toast = useToastStore();
const report = ref<Report>();
const filter = ref<"all" | "missing" | "unused" | "used">("all");
const term = ref("");
const limit = ref(60);
const busy = ref(false);
const error = ref("");
const pending = ref<{ path: string; token: string; bytes: number }>();
const target = { workspaceId: props.workspaceId, expectedWorkspaceRoot: props.root };
let live = true;
const current = () =>
  live &&
  !session.exitLocked &&
  !session.moveLocked &&
  workspace.currentWorkspaceId === target.workspaceId &&
  workspace.root === target.expectedWorkspaceRoot;
const unsaved = computed(() =>
  session.openSessions.some((t) => t.workspaceId === props.workspaceId && t.dirty),
);
const files = computed(() => report.value?.files ?? []);
const filtered = computed(() => {
  const q = term.value.trim().toLowerCase();
  return files.value.filter((item) => {
    if (
      (filter.value === "missing" && item.bytes !== null) ||
      (filter.value === "unused" && (item.notes.length || item.bytes === null)) ||
      (filter.value === "used" && (!item.notes.length || item.bytes === null))
    )
      return false;
    return (
      !q ||
      item.path.toLowerCase().includes(q) ||
      item.notes.some((note) => note.toLowerCase().includes(q))
    );
  });
});
watch([filter, term], () => {
  limit.value = 60;
});
const size = (n: number) =>
  n < 1024
    ? n + " B"
    : n < 1024 * 1024
      ? (n / 1024).toFixed(1) + " KiB"
      : (n / 1048576).toFixed(2) + " MiB";
async function run(task: () => Promise<void>) {
  if (!current() || busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    await task();
  } catch (cause) {
    if (current()) error.value = normalizeApiError(cause).message;
  } finally {
    busy.value = false;
  }
}
async function load() {
  pending.value = undefined;
  report.value = undefined;
  const next = await invokeCommand<Report>("attachment_catalog", target);
  if (current()) report.value = next;
}
function reveal(path: string) {
  void run(() => invokeCommand<void>("attachment_reveal", { ...target, relativePath: path }));
}
function preview(path: string) {
  void run(async () => {
    const ticket = await invokeCommand<{ token: string; bytes: number }>(
      "attachment_recycle_preview",
      { ...target, relativePath: path },
    );
    if (current()) pending.value = { path, ...ticket };
  });
}
function confirm() {
  const review = pending.value;
  if (!review) return;
  void run(async () => {
    pending.value = undefined;
    if (
      !flushActiveTableEdit() ||
      unsaved.value ||
      !(await systemService.flushQuickWindow(target.workspaceId)) ||
      unsaved.value
    )
      throw new Error("请先保存当前工作区的全部笔记和快速记录");
    if (!current()) return;
    await invokeCommand("attachment_recycle", {
      ...target,
      relativePath: review.path,
      token: review.token,
      confirm: true,
    });
    if (!current()) return;
    toast.success("图片已移入 Windows 回收站");
    await load();
  });
}
function close() {
  if (pending.value) pending.value = undefined;
  else emit("close");
}
onMounted(() => void run(load));
onBeforeUnmount(() => {
  live = false;
});
</script>

<template>
  <BaseDialog :open="true" title="附件管理" width="760px" :dismissible="!busy" @close="close">
    <div class="asset-review">
      <p v-if="error" role="alert">{{ error }}</p>
      <p v-if="busy" role="status">正在核对本机文件…</p>
      <template v-if="pending">
        <strong>将这张图片移入 Windows 回收站？</strong>
        <code>{{ pending.path }} · {{ size(pending.bytes) }}</code>
        <p>
          普通笔记中没有找到引用。回收站里的旧笔记、历史版本、外部文档和其他应用仍可能使用它。同步时也可能出现一项删除。
        </p>
      </template>
      <template v-else>
        <div class="asset-form">
          <input
            v-model="term"
            type="search"
            aria-label="查找附件或引用笔记"
            placeholder="查找附件或引用笔记"
          />
          <select v-model="filter" aria-label="附件筛选">
            <option value="all">全部附件</option>
            <option value="used">有引用</option>
            <option value="missing">文件缺失</option>
            <option value="unused">疑似未引用</option>
          </select>
          <button type="button" class="btn" :disabled="busy" @click="run(load)">重新检查</button>
        </div>
        <template v-if="report">
          <div class="muted">
            已检查 {{ report.notes }} 篇已保存笔记 · 当前 {{ filtered.length }} 项 ·
            {{ size(filtered.reduce((n, f) => n + (f.bytes ?? 0), 0)) }}
          </div>
          <p class="muted">
            列出 assets 目录中的常用图片、文档和影音文件，以及其他目录中被普通 Markdown
            引用的附件。仅可单独回收符合软件命名规则的未引用图片。
          </p>
          <p v-if="report.incomplete || report.hasWiki || unsaved" role="status">
            存在{{
              report.incomplete
                ? "未完整扫描的内容"
                : report.hasWiki
                  ? "未检查引用的 Wiki"
                  : "未保存的笔记"
            }}，暂不回收。
          </p>
          <p v-if="!filtered.length">没有符合条件的附件。</p>
          <div v-else class="asset-results">
            <article v-for="item in filtered.slice(0, limit)" :key="item.path">
              <div>
                <strong>{{ item.path }}</strong>
                <p class="muted">
                  {{ item.bytes === null ? "文件缺失" : size(item.bytes) }} ·
                  {{ item.notes.length ? item.notes.length + " 篇笔记引用" : "疑似未引用" }}
                </p>
                <div class="links">
                  <button
                    v-for="note in item.notes"
                    :key="note"
                    type="button"
                    class="btn btn-ghost"
                    :disabled="busy"
                    @click="emit('open', note)"
                  >
                    {{ note }}
                  </button>
                </div>
              </div>
              <div class="actions">
                <button
                  v-if="item.bytes !== null"
                  type="button"
                  class="btn btn-ghost"
                  :disabled="busy"
                  @click="reveal(item.path)"
                >
                  定位文件
                </button>
                <button
                  v-if="item.recyclable && !unsaved"
                  type="button"
                  class="btn"
                  :disabled="busy"
                  @click="preview(item.path)"
                >
                  回收图片…
                </button>
              </div>
            </article>
            <button v-if="filtered.length > limit" type="button" class="btn" @click="limit += 60">
              显示更多
            </button>
          </div>
        </template>
      </template>
    </div>
    <template v-if="pending" #footer>
      <button type="button" class="btn" @click="close">取消</button>
      <button type="button" class="btn btn-danger" :disabled="unsaved || busy" @click="confirm">
        移入系统回收站
      </button>
    </template>
  </BaseDialog>
</template>
<style scoped>
.asset-review {
  display: grid;
  gap: 10px;
  overflow-wrap: anywhere;
  line-height: 1.6;
  min-width: 0;
}
.asset-review p {
  margin: 0;
}
.asset-form,
.links,
.actions {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.asset-form input {
  flex: 1;
  min-width: min(100%, 180px);
}
.asset-form :is(input, select) {
  padding: 6px 8px;
  border-radius: 6px;
  border: 1px solid var(--color-border);
  color: inherit;
  background: var(--color-surface);
}
.asset-results {
  overflow: auto;
  max-height: 45vh;
  min-width: 0;
}
article {
  padding: 12px 0;
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 6px;
  flex-wrap: wrap;
  border-top: 1px solid var(--color-border);
}
article > div {
  min-width: 0;
}
.links .btn {
  white-space: normal;
  overflow-wrap: anywhere;
  text-align: left;
  height: auto;
  padding: 3px 4px;
  color: var(--color-accent);
}
</style>

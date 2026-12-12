<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from "vue";
import TeamConflicts from "./TeamConflicts.vue";
import BaseDialog from "@/components/ui/BaseDialog.vue";
import { flushActiveTableEdit } from "@/features/editor/markdown/table-widget";
import { cloudService } from "@/services/cloud.service";
import { normalizeApiError } from "@/services/ipc";
import { systemService } from "@/services/system.service";
import { teamSyncService, type TeamWorkspaceTarget } from "@/services/team-sync.service";
import { useNoteSessionStore } from "@/stores/note-session";
import { useWorkspaceStore } from "@/stores/workspace";
import type {
  CloudAccount,
  SyncChangeKind,
  TeamBinding,
  TeamPreview,
  TeamDecisions,
  TeamResult,
} from "@/types/api";

const props = defineProps<{ binding: TeamBinding | null; previewOnOpen?: boolean }>();
const emit = defineEmits<{
  "binding-change": [binding: TeamBinding | null];
  "busy-change": [busy: boolean];
}>();

const workspace = useWorkspaceStore();
const session = useNoteSessionStore();
const accounts = ref<CloudAccount[]>([]);
const editing = ref(false);
const savedReview = shallowRef<{
  preview: TeamPreview;
  decisions?: TeamDecisions;
  target: TeamWorkspaceTarget;
  binding: TeamBinding;
} | null>(null);
const result = ref<TeamResult | null>(null);
const confirmation = ref<"sync" | "unbind" | null>(null);
const error = ref("");
const accountError = ref("");
const loadingAccounts = ref(false);
const busy = ref<"bind" | "preview" | "sync" | "unbind" | null>(null);
let mounted = true;

const form = reactive({
  accountId: "",
  owner: "",
  repository: "",
  branch: "main",
  remoteDirectory: "",
});

const eligibleAccounts = computed(() =>
  accounts.value.filter((account) => account.provider === "gitee" && account.status === "active"),
);
const showForm = computed(() => !props.binding || editing.value);
const review = computed(() => {
  const saved = savedReview.value;
  return saved && currentTarget(saved.target, saved.binding) ? saved.preview : null;
});
const canBind = computed(
  () =>
    !busy.value &&
    !loadingAccounts.value &&
    eligibleAccounts.value.some((account) => account.id === form.accountId) &&
    [form.owner, form.repository, form.branch, form.remoteDirectory].every((value) => value.trim()),
);
const canExecute = computed(
  () =>
    !busy.value &&
    review.value?.canExecute &&
    review.value.revision &&
    !review.value.conflicts.length,
);
const bindingFields = computed(() => {
  const fields: Array<[string, string | null]> = [["本地工作区", workspace.root]];
  if (props.binding) {
    fields.push(
      ["账号", props.binding.accountLogin],
      ["仓库", props.binding.remoteUrl],
      ["分支", props.binding.branch],
      ["远端目录", props.binding.remoteDirectory],
    );
  }
  return fields;
});
const changeGroups = computed(() => [
  { label: "上传到团队目录", changes: review.value?.localChanges ?? [] },
  { label: "从团队目录获取", changes: review.value?.remoteChanges ?? [] },
]);
const removals = computed(() =>
  changeGroups.value.reduce(
    (count, group) => count + group.changes.filter((change) => change.kind === "deleted").length,
    0,
  ),
);
const changeLabels: Record<SyncChangeKind, string> = {
  added: "新增",
  modified: "修改",
  deleted: "删除",
  renamed: "重命名",
  conflict: "冲突",
  "delete-modify": "一侧已删除",
};

function clearReview() {
  savedReview.value = null;
  confirmation.value = null;
}

watch(form, clearReview, { flush: "sync" });
watch([() => workspace.currentWorkspaceId, () => workspace.root, () => props.binding], () => {
  clearReview();
  result.value = null;
  error.value = "";
  editing.value = false;
});

async function loadAccounts() {
  if (loadingAccounts.value) return;
  loadingAccounts.value = true;
  accountError.value = "";
  try {
    const next = await cloudService.accounts();
    if (mounted) accounts.value = next;
  } catch (cause) {
    if (mounted) accountError.value = normalizeApiError(cause).message;
  } finally {
    loadingAccounts.value = false;
  }
}

function currentTarget(target: TeamWorkspaceTarget, binding: TeamBinding | null) {
  return (
    mounted &&
    workspace.configured &&
    workspace.currentWorkspaceId === target.workspaceId &&
    workspace.root === target.expectedWorkspaceRoot &&
    props.binding === binding
  );
}

async function run(
  action: NonNullable<typeof busy.value>,
  task: (target: TeamWorkspaceTarget, binding: TeamBinding | null) => Promise<void>,
) {
  const workspaceId = workspace.currentWorkspaceId;
  const expectedWorkspaceRoot = workspace.root;
  if (!mounted || !workspace.configured || !workspaceId || !expectedWorkspaceRoot || busy.value)
    return;
  const target = { workspaceId, expectedWorkspaceRoot };
  const binding = props.binding;
  busy.value = action;
  emit("busy-change", true);
  error.value = "";
  result.value = null;
  try {
    await task(target, binding);
  } catch (cause) {
    if (currentTarget(target, binding)) {
      const failure = normalizeApiError(cause);
      error.value = [failure.message, failure.details].filter(Boolean).join(" · ");
    }
  } finally {
    busy.value = null;
    if (mounted) emit("busy-change", false);
  }
}

function editBinding() {
  if (!props.binding || busy.value) return;
  const { accountId, owner, repository, branch, remoteDirectory } = props.binding;
  Object.assign(form, { accountId, owner, repository, branch, remoteDirectory });
  clearReview();
  result.value = null;
  error.value = "";
  editing.value = true;
}

async function bind() {
  if (!canBind.value) return;
  const selection = {
    accountId: form.accountId,
    owner: form.owner.trim(),
    repository: form.repository.trim(),
    branch: form.branch.trim(),
    remoteDirectory: form.remoteDirectory.trim(),
  };
  clearReview();
  await run("bind", async (target, binding) => {
    const next = await teamSyncService.bind(target, selection, binding?.id ?? null);
    if (!currentTarget(target, binding)) return;
    emit("binding-change", next);
    editing.value = false;
  });
}

async function flushWindows(target: TeamWorkspaceTarget, binding: TeamBinding) {
  if (!flushActiveTableEdit()) throw new Error("请完成表格单元格编辑后再同步");
  if (!(await session.flushUntilClean())) {
    throw new Error(session.saveError?.message ?? "当前笔记保存失败，请保存后重新预览");
  }
  if (!currentTarget(target, binding)) return false;
  if (!(await systemService.flushQuickWindow(target.workspaceId))) {
    throw new Error("快速记录窗口保存失败，请保存后重新预览");
  }
  return currentTarget(target, binding);
}

async function previewSync() {
  if (busy.value || editing.value || !props.binding) return;
  clearReview();
  await run("preview", async (target, binding) => {
    if (!binding || !(await flushWindows(target, binding))) return;
    const next = await teamSyncService.preview({ ...target, bindingId: binding.id });
    if (currentTarget(target, binding)) savedReview.value = { preview: next, target, binding };
  });
}

async function reviewChoices(decisions: TeamDecisions) {
  const before = review.value;
  if (!before || before.revision !== decisions.originalRevision || busy.value || editing.value)
    return;
  await run("preview", async (target, binding) => {
    if (!binding || !(await flushWindows(target, binding)) || review.value !== before) return;
    const next = await teamSyncService.preview({ ...target, bindingId: binding.id }, decisions);
    if (currentTarget(target, binding) && review.value === before)
      savedReview.value = { preview: next, target, binding, decisions };
  });
}

async function executeSync() {
  const decisions = savedReview.value?.decisions;
  const revision = review.value?.revision;
  if (confirmation.value !== "sync" || !canExecute.value || !revision) return;
  clearReview();
  await run("sync", async (target, binding) => {
    if (!binding || !(await flushWindows(target, binding))) return;
    const applied = await teamSyncService.execute(
      { ...target, bindingId: binding.id },
      revision,
      decisions,
    );
    if (!currentTarget(target, binding)) return;
    result.value = applied;
    await workspace.refreshAll();
  });
}

async function unbind() {
  if (confirmation.value !== "unbind" || busy.value) return;
  clearReview();
  await run("unbind", async (target, binding) => {
    if (!binding) return;
    await teamSyncService.unbind({ ...target, bindingId: binding.id });
    if (!currentTarget(target, binding)) return;
    emit("binding-change", null);
    Object.assign(form, {
      accountId: "",
      owner: "",
      repository: "",
      branch: "main",
      remoteDirectory: "",
    });
    editing.value = false;
  });
}

onMounted(() => {
  void loadAccounts();
  if (props.previewOnOpen) void previewSync();
});
onBeforeUnmount(() => {
  mounted = false;
  emit("busy-change", false);
});
</script>

<template>
  <div class="team-directory-sync">
    <section class="panel team-panel">
      <h2>团队目录同步</h2>
      <p v-if="!workspace.configured" class="muted">请先选择本地工作区。</p>
      <template v-else>
        <dl class="team-target">
          <template v-for="[label, value] in bindingFields" :key="label">
            <dt>{{ label }}</dt>
            <dd class="mono">{{ value }}</dd>
          </template>
        </dl>

        <form v-if="showForm" class="team-form" @submit.prevent="bind">
          <p v-if="binding" class="muted">确认换绑后需要为新目录重新预览。</p>
          <p v-if="accountError" role="alert" class="team-error">
            {{ accountError }}
            <button type="button" class="btn" @click="loadAccounts">重试</button>
          </p>
          <p v-else-if="!loadingAccounts && !eligibleAccounts.length" class="muted">
            请在 <RouterLink to="/sync?tab=accounts">账号与仓库</RouterLink> 连接 Gitee 账号。
          </p>
          <fieldset :disabled="busy !== null">
            <label>
              Gitee 账号
              <select v-model="form.accountId" required :disabled="loadingAccounts">
                <option value="" disabled>
                  {{ loadingAccounts ? "正在读取账号…" : "选择账号" }}
                </option>
                <option v-for="account in eligibleAccounts" :key="account.id" :value="account.id">
                  {{ account.login }}
                </option>
              </select>
            </label>
            <label>
              仓库所有者
              <input v-model="form.owner" type="text" required spellcheck="false" />
            </label>
            <label>
              仓库名称
              <input v-model="form.repository" type="text" required spellcheck="false" />
            </label>
            <label>
              分支
              <input v-model="form.branch" type="text" required spellcheck="false" />
            </label>
            <label>
              远端子目录
              <input
                v-model="form.remoteDirectory"
                type="text"
                required
                placeholder="例如 项目/笔记"
                spellcheck="false"
              />
            </label>
          </fieldset>
          <div class="team-actions">
            <button type="submit" class="btn btn-primary" :disabled="!canBind">
              {{ busy === "bind" ? "正在绑定…" : binding ? "确认换绑" : "确认绑定" }}
            </button>
            <button
              v-if="binding"
              type="button"
              class="btn"
              :disabled="busy !== null"
              @click="editing = false"
            >
              取消
            </button>
          </div>
        </form>
        <div v-else class="team-actions">
          <button
            type="button"
            class="btn btn-primary"
            :disabled="busy !== null"
            @click="previewSync"
          >
            {{ busy === "preview" ? "正在预览…" : "预览团队同步" }}
          </button>
          <button type="button" class="btn" :disabled="busy !== null" @click="editBinding">
            更换绑定
          </button>
          <button
            type="button"
            class="btn"
            :disabled="busy !== null"
            @click="confirmation = 'unbind'"
          >
            关闭团队同步
          </button>
        </div>
        <p v-if="error" class="team-error" role="alert">{{ error }}</p>
        <p v-if="busy === 'sync'" class="muted" role="status">正在同步团队目录…</p>
        <p v-if="result" role="status">
          {{ result.message }} · 上传 {{ result.uploaded }} · 获取 {{ result.downloaded }}
        </p>
      </template>
    </section>

    <section v-if="review" class="panel team-panel">
      <h2>团队同步预览</h2>
      <p>
        将从远端获取 {{ review.remoteChanges.length }} 项到
        <code>{{ workspace.root }}</code>，向远端提交 {{ review.localChanges.length }} 项。涉及删除
        {{ removals }} 项。
      </p>
      <div class="team-change-groups">
        <div v-for="group in changeGroups" :key="group.label">
          <h3>{{ group.label }}（{{ group.changes.length }}）</h3>
          <ul v-if="group.changes.length">
            <li v-for="change in group.changes" :key="change.path">
              <strong>{{ changeLabels[change.kind] }}</strong>
              <span v-if="change.oldPath" class="mono">{{ change.oldPath }} → </span>
              <span class="mono">{{ change.path }}</span>
            </li>
          </ul>
          <p v-else class="muted">无变更</p>
        </div>
      </div>
      <TeamConflicts
        v-if="review.conflicts.length"
        :key="review.revision"
        :preview="review"
        :busy="!!busy"
        @review="reviewChoices"
      />
      <div v-else-if="review.resolutions?.length" class="resolution-summary">
        <h3>本次冲突处理</h3>
        <p v-for="entry in review.resolutions" :key="entry.path">
          <code>{{ entry.path }}</code> ·
          {{
            entry.choice === "both"
              ? "保留双方"
              : entry.choice === "local"
                ? "采用本机状态"
                : "采用云端状态"
          }}
          <span v-if="entry.copy"
            >，云端内容另存为 <code>{{ entry.copy }}</code></span
          >
        </p>
        <button type="button" class="btn" :disabled="!!busy" @click="previewSync">
          重新选择处理方式
        </button>
      </div>
      <p v-else-if="!review.canExecute" class="muted">请重新预览以确认当前变更。</p>
      <button
        type="button"
        class="btn btn-primary"
        :disabled="!canExecute"
        @click="confirmation = 'sync'"
      >
        确认变更
      </button>
    </section>

    <BaseDialog
      :open="confirmation !== null && binding !== null"
      :title="confirmation === 'unbind' ? '关闭团队同步' : '确认团队同步'"
      @close="confirmation = null"
    >
      <dl v-if="binding" class="team-target">
        <template v-for="[label, value] in bindingFields" :key="label">
          <dt>{{ label }}</dt>
          <dd class="mono">{{ value }}</dd>
        </template>
      </dl>
      <p v-if="confirmation === 'unbind'">关闭后保留本地文件和远端目录。</p>
      <p v-else-if="removals" class="team-error">将执行预览中列出的 {{ removals }} 项删除。</p>
      <p v-if="confirmation === 'sync' && review?.resolutions?.length">
        将应用预览中逐项确认的 {{ review.resolutions.length }} 处冲突处理结果。
      </p>
      <template #footer>
        <button type="button" class="btn" @click="confirmation = null">取消</button>
        <button
          v-if="confirmation === 'unbind'"
          type="button"
          class="btn btn-danger"
          @click="unbind"
        >
          确认关闭
        </button>
        <button
          v-else
          type="button"
          class="btn btn-primary"
          :disabled="!canExecute"
          @click="executeSync"
        >
          确认同步
        </button>
      </template>
    </BaseDialog>
  </div>
</template>

<style scoped>
.team-directory-sync {
  display: grid;
  gap: var(--space-4);
}

.resolution-summary {
  overflow-wrap: anywhere;
}
.team-panel {
  display: grid;
  gap: var(--space-3);
  padding: var(--space-4);
}

.team-panel :is(h2, h3, p) {
  margin: 0;
}

.team-panel h2 {
  font-size: 16px;
}

.team-panel h3 {
  font-size: 14px;
}

.team-target {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: var(--space-2) var(--space-3);
  margin: 0;
}

.team-target dt {
  color: var(--color-text-muted);
}

.team-target dd {
  margin: 0;
  overflow-wrap: anywhere;
}

.team-form {
  display: grid;
  gap: var(--space-3);
}

.team-form fieldset {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: var(--space-3);
  margin: 0;
  padding: 0;
  border: 0;
}

.team-form label {
  display: grid;
  gap: var(--space-1);
}

.team-form :is(input, select) {
  min-width: 0;
  padding: 7px 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface);
  color: var(--color-text);
  font: inherit;
}

.team-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.team-change-groups {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: var(--space-4);
}

.team-panel ul {
  margin: var(--space-2) 0 0;
  padding-left: var(--space-4);
  overflow-wrap: anywhere;
}

.team-panel li strong {
  margin-right: var(--space-2);
}

.team-panel > button {
  justify-self: start;
}

.team-error {
  color: var(--color-danger);
}
</style>

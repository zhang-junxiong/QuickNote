<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { onBeforeRouteLeave, onBeforeRouteUpdate } from "vue-router";
import CloudAccounts from "@/features/cloud/CloudAccounts.vue";
import { cloudService } from "@/services/cloud.service";
import { normalizeApiError } from "@/services/ipc";
import { syncService } from "@/services/sync.service";
import { teamSyncService, type TeamWorkspaceTarget } from "@/services/team-sync.service";
import { workspaceService } from "@/services/workspace.service";
import { useWorkspaceStore } from "@/stores/workspace";
import type { CloudRepository, TeamBinding } from "@/types/api";
import SyncCenter from "./SyncCenter.vue";
import TeamDirectorySync from "./TeamDirectorySync.vue";

const workspace = useWorkspaceStore();
const emit = defineEmits<{ "busy-change": [busy: boolean] }>();
const selectedPath = ref<string | null>(null);
const path = computed(() => selectedPath.value || workspace.root);
const target = shallowRef<TeamWorkspaceTarget | null>(null);
const selection = shallowRef<{ repo: CloudRepository; accountId: string } | null>(null);
const branches = ref<string[]>([]);
const branch = ref("");
const scope = ref<"whole" | "folder">("whole");
const directories = ref<string[]>([]);
const folder = ref("");
const busy = ref<"local" | "branches" | "folders" | "binding" | null>(null);
const team = shallowRef<TeamBinding | null>(null);
const ready = ref(false);
const error = ref("");
const previewBusy = ref(false);
const changing = computed(
  () => busy.value === "binding" || busy.value === "local" || previewBusy.value,
);
watch(changing, (value) => emit("busy-change", value), { flush: "sync" });
onBeforeRouteLeave(() => !changing.value);
onBeforeRouteUpdate(() => !changing.value);
let generation = 0;
let mounted = true;

function current(t: TeamWorkspaceTarget) {
  return (
    mounted &&
    t.workspaceId === workspace.currentWorkspaceId &&
    t.expectedWorkspaceRoot === workspace.root
  );
}

function report(cause: unknown) {
  const failure = normalizeApiError(cause);
  error.value = [failure.message, failure.details].filter(Boolean).join(" · ");
}

function chooseAnotherRepo() {
  generation++;
  selection.value = null;
  branches.value = [];
  branch.value = "";
  scope.value = "whole";
  directories.value = [];
  folder.value = "";
  error.value = "";
}

function chooseAnotherPath() {
  chooseAnotherRepo();
  target.value = null;
  selectedPath.value = null;
  ready.value = false;
  team.value = null;
  busy.value = null;
}

watch(
  [() => workspace.currentWorkspaceId, () => workspace.root],
  () => {
    if (target.value && !current(target.value)) chooseAnotherPath();
  },
  { flush: "sync" },
);
onBeforeUnmount(() => {
  mounted = false;
  generation++;
  emit("busy-change", false);
});

async function pickPath() {
  if (busy.value) return;
  busy.value = "local";
  error.value = "";
  try {
    const chosen = await workspaceService.selectRoot();
    if (mounted && chosen) selectedPath.value = chosen.path;
  } catch (cause) {
    if (mounted) report(cause);
  } finally {
    busy.value = null;
  }
}

async function start() {
  const chosen = path.value;
  if (!chosen || busy.value) return;
  busy.value = "local";
  error.value = "";
  try {
    if (chosen !== workspace.root && !(await workspace.addWorkspace(chosen))) {
      throw workspace.error ?? new Error("无法打开这个本地文件夹");
    }
    const workspaceId = workspace.currentWorkspaceId;
    const expectedWorkspaceRoot = workspace.root;
    if (!mounted || !workspaceId || !expectedWorkspaceRoot) return;
    const canonicalSpelling = (value: string) => value.replaceAll("/", "\\").toLowerCase();
    if (canonicalSpelling(chosen) !== canonicalSpelling(expectedWorkspaceRoot))
      throw new Error("本地工作区已切换，请重新选择存放笔记的文件夹。");
    const dest = { workspaceId, expectedWorkspaceRoot };
    const [status, binding] = await Promise.all([
      syncService.getStatus(workspaceId),
      teamSyncService.binding(workspaceId),
    ]);
    if (!current(dest)) return;
    if (status.configured || status.isRepo || binding)
      throw new Error("此文件夹已有关联的仓库。要打开另一套笔记，请选择另一个本地文件夹。");
    if (status.syncMode !== "enabled") await syncService.setMode("enabled", workspaceId);
    if (current(dest)) target.value = dest;
  } catch (cause) {
    if (mounted) report(cause);
  } finally {
    busy.value = null;
  }
}

async function loadChoices(kind: "branches" | "folders") {
  const picked = selection.value;
  const dest = target.value;
  if (!picked || !dest || !current(dest)) return;
  const version = ++generation;
  const { repo, accountId } = picked;
  busy.value = kind;
  error.value = "";
  try {
    const choices = await cloudService.repositoryChoices({
      ...dest,
      accountId,
      owner: repo.owner,
      repo: repo.name,
      repositoryId: repo.providerRepoId,
      ...(kind === "folders" ? { branch: branch.value } : {}),
    });
    if (version !== generation || !current(dest)) return;
    if (kind === "branches") {
      branches.value = choices;
      branch.value = choices.includes(repo.defaultBranch) ? repo.defaultBranch : (choices[0] ?? "");
      if (!branch.value) error.value = "这个仓库还没有可下载的分支，请选择已有笔记的仓库。";
    } else {
      directories.value = choices;
      if (!choices.length) error.value = "这个分支没有可选择的子目录，可以选择整个仓库。";
    }
  } catch (cause) {
    if (version === generation && current(dest)) report(cause);
  } finally {
    if (version === generation) busy.value = null;
  }
}

function chooseRepo(repo: CloudRepository, accountId: string) {
  if (busy.value || !target.value || !current(target.value)) return;
  chooseAnotherRepo();
  selection.value = { repo, accountId };
  void loadChoices("branches");
}

watch([branch, scope], () => {
  directories.value = [];
  folder.value = "";
  if (scope.value === "folder" && branch.value) void loadChoices("folders");
});

async function bindAndPreview() {
  const picked = selection.value;
  const dest = target.value;
  const selectedBranch = branch.value;
  const selectedFolder = scope.value === "folder" ? folder.value : null;
  if (
    !picked ||
    !dest ||
    !current(dest) ||
    busy.value ||
    !branches.value.includes(selectedBranch) ||
    (selectedFolder !== null && !directories.value.includes(selectedFolder))
  )
    return;
  busy.value = "binding";
  error.value = "";
  const { accountId, repo } = picked;
  try {
    const [status, existingTeam] = await Promise.all([
      syncService.getStatus(dest.workspaceId),
      teamSyncService.binding(dest.workspaceId),
    ]);
    if (!current(dest)) return;
    if (status.configured || status.isRepo || existingTeam)
      throw new Error("本地仓库或绑定已经变化，请返回同步首页核对。");
    if (selectedFolder && repo.provider === "gitee") {
      const bound = await teamSyncService.bind(
        dest,
        {
          accountId,
          owner: repo.owner,
          repository: repo.name,
          branch: selectedBranch,
          remoteDirectory: selectedFolder,
        },
        null,
        repo.providerRepoId,
      );
      if (!current(dest)) return;
      team.value = bound;
    } else {
      await cloudService.bindWorkspace({
        ...dest,
        accountId,
        owner: repo.owner,
        repo: repo.name,
        branch: selectedBranch,
        expectedRepositoryId: repo.providerRepoId,
        ...(selectedFolder ? { initialFolder: selectedFolder } : {}),
      });
    }
    if (current(dest)) ready.value = true;
  } catch (cause) {
    if (current(dest)) report(cause);
  } finally {
    busy.value = null;
  }
}
</script>

<template>
  <div class="existing-library">
    <section class="panel">
      <h2>在这台电脑打开已有笔记库</h2>
      <template v-if="!target">
        <p>选择用来存放远端笔记的本地文件夹。首次从整库下载时请选择空文件夹。</p>
        <div class="actions">
          <code v-if="path">{{ path }}</code>
          <button class="btn" :disabled="!!busy" @click="pickPath">选择本地文件夹</button>
          <button class="btn btn-primary" :disabled="!path || !!busy" @click="start">
            启用此文件夹的手动同步并选择仓库
          </button>
        </div>
      </template>
      <template v-else>
        <div class="actions">
          <span
            >本地文件夹 <code>{{ target.expectedWorkspaceRoot }}</code></span
          >
          <button v-if="!ready" class="btn" :disabled="!!busy" @click="chooseAnotherPath">
            更换文件夹
          </button>
        </div>
        <div v-if="selection" class="actions">
          <span
            >云端仓库 <strong>{{ selection.repo.fullName }}</strong></span
          >
          <button v-if="!ready" class="btn" :disabled="!!busy" @click="chooseAnotherRepo">
            重新选择仓库
          </button>
        </div>
        <template v-if="selection && !ready">
          <label
            >分支
            <select v-model="branch" :disabled="!!busy || !branches.length">
              <option v-for="name in branches" :key="name">{{ name }}</option>
            </select></label
          >
          <fieldset :disabled="!!busy || !branch">
            <legend>同步范围</legend>
            <label><input v-model="scope" type="radio" value="whole" />整个仓库</label>
            <label><input v-model="scope" type="radio" value="folder" />选择一个子目录</label>
            <label v-if="scope === 'folder'"
              >远端目录
              <select v-model="folder">
                <option value="" disabled>选择已有目录</option>
                <option v-for="name in directories" :key="name">{{ name }}</option>
              </select>
            </label>
          </fieldset>
          <p v-if="scope === 'folder' && selection.repo.provider === 'github'">
            本机只检出所选目录及共享附件。Git 对象按整库传输。
          </p>
          <p v-else-if="scope === 'folder'">
            所选 Gitee 目录对应本地文件夹。同步范围包括笔记、引用的附件和该目录下的 QuickNote
            加密保险库。
          </p>
          <div class="actions">
            <button
              class="btn btn-primary"
              :disabled="!!busy || !branch || (scope === 'folder' && !folder)"
              @click="bindAndPreview"
            >
              绑定并预览变更
            </button>
          </div>
        </template>
      </template>
      <p v-if="busy" role="status">
        {{
          busy === "branches"
            ? "正在读取远端分支…"
            : busy === "folders"
              ? "正在读取远端目录…"
              : "正在准备…"
        }}
      </p>
      <div v-if="error" role="alert">
        {{ error }}
        <button
          v-if="
            selection &&
            !busy &&
            !ready &&
            (!branches.length || (scope === 'folder' && !directories.length))
          "
          class="btn"
          @click="loadChoices(branches.length ? 'folders' : 'branches')"
        >
          重新读取
        </button>
      </div>
    </section>
    <CloudAccounts v-if="target && !selection" embedded pick-existing @choose="chooseRepo" />
    <TeamDirectorySync
      v-if="ready && team"
      :binding="team"
      preview-on-open
      @binding-change="chooseAnotherPath"
      @busy-change="previewBusy = $event"
    />
    <SyncCenter v-else-if="ready" embedded preview-on-open @busy-change="previewBusy = $event" />
  </div>
</template>

<style scoped>
.existing-library,
.existing-library > section {
  display: grid;
  gap: var(--space-3);
}
.existing-library > section {
  padding: var(--space-4);
}
h2,
p {
  margin: 0;
}
h2 {
  font-size: 16px;
}
.actions,
fieldset {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-3);
}
fieldset {
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
}
label {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
}
select {
  max-width: 100%;
  padding: 5px;
  background: var(--color-surface);
  color: var(--color-text);
  font: inherit;
}
code {
  overflow-wrap: anywhere;
}
[role="alert"] {
  color: var(--color-danger);
}
</style>

<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { normalizeApiError } from "@/services/ipc";
import { backupService } from "@/services/backup.service";
import { workspaceService } from "@/services/workspace.service";
import { useToastStore } from "@/stores/toast";
import { useWorkspaceStore } from "@/stores/workspace";
import type {
  BackupCreateResult,
  BackupInspection,
  BackupRestoreResult,
  LegacyPendingItem,
  WorkspaceDeletePreview,
} from "@/types/api";
const workspace = useWorkspaceStore();
const toast = useToastStore();
const route = useRoute();
const router = useRouter();
const activeTab = computed(() => (route.query.tab === "backup" ? "backup" : "manage"));
function selectTab(tab: "manage" | "backup") {
  void router.replace({ query: { ...route.query, tab } });
}
const includeGit = ref(false);
const backupBusy = ref(false);
const lastBackup = ref<BackupCreateResult | null>(null);
const lastRestore = ref<BackupRestoreResult | null>(null);
/** F09：恢复前必须先展示清单与目标，并由用户确认。 */
const pendingRestore = ref<{
  archive: string;
  inspection: BackupInspection;
  target?: string;
} | null>(null);
const pendingDelete = ref<WorkspaceDeletePreview | null>(null);
/** F01：身份无法可靠确认的旧版路径哈希数据，必须由用户显式处理。 */
const legacyPending = ref<LegacyPendingItem[]>([]);

async function loadLegacyPending() {
  try {
    legacyPending.value = await workspaceService.legacyPending();
  } catch {
    legacyPending.value = [];
  }
}

async function claimLegacy(item: LegacyPendingItem) {
  const workspaceId = workspace.currentWorkspaceId;
  if (!workspaceId) {
    toast.error("请先选择并切换到一个工作区，再认领旧版数据");
    return;
  }
  try {
    await workspaceService.claimLegacy(item.pathHash, workspaceId);
    toast.success("已把旧版数据认领到当前工作区");
    await workspace.refreshAll();
    await loadLegacyPending();
  } catch (error) {
    toast.error(`认领旧版数据失败：${normalizeApiError(error).message}`);
  }
}

async function ignoreLegacy(item: LegacyPendingItem) {
  try {
    await workspaceService.ignoreLegacy(item.pathHash);
    toast.info("已忽略该旧版数据，原始文件保持不变");
    await loadLegacyPending();
  } catch (error) {
    toast.error(`忽略旧版数据失败：${normalizeApiError(error).message}`);
  }
}

async function switchToWorkspace(workspaceId: string) {
  const switched = await workspace.switchWorkspace(workspaceId);
  if (!switched) toast.error(workspace.error?.message ?? "切换工作区失败");
}

async function relocateWorkspace(workspaceId: string) {
  const inspection = await workspaceService.selectRoot();
  if (!inspection) return;
  const relocated = await workspace.relocateWorkspace(workspaceId, inspection.path);
  if (!relocated) toast.error(workspace.error?.message ?? "重新定位失败");
}

async function removeWorkspace(workspaceId: string) {
  const removed = await workspace.removeWorkspace(workspaceId);
  if (!removed) toast.error(workspace.error?.message ?? "移除失败");
  else toast.success("已解除注册，磁盘文件全部保留");
}

async function prepareDelete(workspaceId: string) {
  const preview = await workspace.previewDeleteWorkspace(workspaceId);
  if (!preview) {
    toast.error(workspace.error?.message ?? "无法读取工作区信息");
    return;
  }
  pendingDelete.value = preview;
}

async function confirmDelete() {
  const preview = pendingDelete.value;
  if (!preview) return;
  const deleted = await workspace.deleteWorkspace(preview.id, preview.root, preview.deleteToken);
  pendingDelete.value = null;
  if (!deleted) toast.error(workspace.error?.message ?? "永久删除失败");
  else toast.success("工作区目录已永久删除（远端仓库未受影响）");
}

async function createBackup() {
  if (backupBusy.value) return;
  const workspaceId = workspace.currentWorkspaceId;
  const root = workspace.root;
  const withGit = includeGit.value;
  if (!workspaceId || !root) {
    toast.error("请先选择工作区");
    return;
  }
  backupBusy.value = true;
  try {
    const output = await backupService.pickOutput();
    if (!output) return;
    if (workspace.currentWorkspaceId !== workspaceId || workspace.root !== root) {
      toast.error("工作区已变化，已取消备份，请重新操作");
      return;
    }
    lastBackup.value = await backupService.create(output, withGit, workspaceId);
    toast.success(`备份已创建：${lastBackup.value.path}`);
    for (const warning of lastBackup.value.warnings) toast.info(warning);
  } catch (error) {
    toast.error(`备份失败：${normalizeApiError(error).message}`);
  } finally {
    backupBusy.value = false;
  }
}

async function restoreBackup() {
  const archive = await backupService.pickArchive();
  if (!archive) return;
  backupBusy.value = true;
  try {
    // F09：恢复前先读取清单，展示条目、身份与体积。
    pendingRestore.value = { archive, inspection: await backupService.inspect(archive) };
  } catch (error) {
    toast.error(`无法读取备份清单：${normalizeApiError(error).message}`);
  } finally {
    backupBusy.value = false;
  }
}

async function chooseRestoreTarget() {
  const pending = pendingRestore.value;
  if (!pending) return;
  const target = await backupService.pickTarget();
  if (!target) return;
  pending.target = target;
}

async function confirmRestore() {
  const pending = pendingRestore.value;
  if (!pending?.target) return;
  backupBusy.value = true;
  try {
    lastRestore.value = await backupService.restore(pending.archive, pending.target);
    pendingRestore.value = null;
    toast.success(`已恢复到新目录：${lastRestore.value.path}`);
    for (const warning of lastRestore.value.warnings) toast.info(warning);
  } catch (error) {
    toast.error(`恢复失败：${normalizeApiError(error).message}`);
  } finally {
    backupBusy.value = false;
  }
}

function cancelRestore() {
  pendingRestore.value = null;
}

async function registerRestored() {
  if (!lastRestore.value) return;
  const registered = await workspace.addWorkspace(lastRestore.value.path);
  if (registered) toast.success("已注册为新的工作区（分配新的本机 UUID）");
}

async function chooseRoot() {
  const selected = await workspace.chooseRoot();
  if (!selected && workspace.error) toast.error(workspace.error.message);
}

async function refreshWorkspace() {
  await workspace.refreshAll();
  await loadLegacyPending();
  if (!workspace.error) toast.success("工作区已刷新");
}

onMounted(() => {
  void loadLegacyPending();
});
</script>
<template>
  <div class="workspace-page">
    <header class="workspace-header">
      <div>
        <h1>工作区与数据</h1>
        <p>管理笔记文件夹，以及备份和恢复。</p>
      </div>
      <RouterLink class="btn" to="/">返回笔记</RouterLink>
    </header>
    <nav class="workspace-tabs" aria-label="工作区工具">
      <button
        type="button"
        :aria-current="activeTab === 'manage' ? 'page' : undefined"
        @click="selectTab('manage')"
      >
        工作区管理
      </button>
      <button
        type="button"
        :aria-current="activeTab === 'backup' ? 'page' : undefined"
        @click="selectTab('backup')"
      >
        备份与恢复
      </button>
    </nav>
    <div class="workspace-content">
      <section v-show="activeTab === 'manage'" id="workspace" class="panel">
        <h2>当前工作区</h2>
        <dl class="kv">
          <dt>笔记根目录</dt>
          <dd class="mono">{{ workspace.root ?? "未选择" }}</dd>
          <dt>目录状态</dt>
          <dd>{{ workspace.status?.exists ? "存在" : "不存在或未配置" }}</dd>
          <dt>Markdown 笔记</dt>
          <dd>{{ workspace.notes.length }} 篇</dd>
          <dt>扫描条目</dt>
          <dd>
            {{ workspace.scan?.entries.length ?? 0 }} 项
            <span v-if="workspace.scan?.truncated" class="badge">已截断</span>
          </dd>
        </dl>
        <div class="row wrap">
          <button class="btn btn-primary" :disabled="workspace.statusLoading" @click="chooseRoot">
            打开其他文件夹
          </button>
          <button class="btn" :disabled="!workspace.configured" @click="refreshWorkspace">
            重新扫描
          </button>
        </div>
        <ul v-if="workspace.scan?.warnings.length" class="warnings">
          <li v-for="warning in workspace.scan.warnings" :key="warning">{{ warning }}</li>
        </ul>
      </section>

      <section v-show="activeTab === 'manage'" id="workspaces" class="panel">
        <h2>工作区管理</h2>
        <ul class="workspace-list">
          <li v-for="item in workspace.workspaces" :key="item.id" class="workspace-item">
            <div class="workspace-item-main">
              <strong>{{ item.name }}</strong>
              <span class="badge" :class="{ warn: item.state !== 'active' }">
                {{ item.state === "active" ? "可用" : "目录不可用" }}
              </span>
              <code class="mono workspace-item-root">{{ item.root }}</code>
            </div>
            <div class="row wrap">
              <button
                v-if="item.id !== workspace.currentWorkspaceId"
                class="btn"
                :disabled="item.state !== 'active'"
                @click="switchToWorkspace(item.id)"
              >
                切换
              </button>
              <button class="btn" @click="relocateWorkspace(item.id)">重新定位</button>
              <button class="btn" @click="removeWorkspace(item.id)">移除（保留文件）</button>
              <button class="btn btn-danger" @click="prepareDelete(item.id)">永久删除…</button>
            </div>
          </li>
        </ul>
        <p v-if="workspace.workspaces.length === 0" class="muted small">还没有注册任何工作区。</p>

        <div v-if="pendingDelete" class="danger-confirm">
          <p>
            即将永久删除目录：<code class="mono">{{ pendingDelete.root }}</code>
          </p>
          <p class="muted small">
            将删除 {{ pendingDelete.markdownCount }} 篇 Markdown 与
            {{ pendingDelete.entryCount }} 个条目，操作不可恢复；远端仓库与其他工作区不受影响。
          </p>
          <ul v-if="pendingDelete.warnings.length" class="warnings">
            <li v-for="warning in pendingDelete.warnings" :key="warning">{{ warning }}</li>
          </ul>
          <div class="row wrap">
            <button
              class="btn btn-danger"
              :disabled="!pendingDelete.canDelete"
              @click="confirmDelete"
            >
              确认永久删除
            </button>
            <button class="btn btn-ghost" @click="pendingDelete = null">取消</button>
          </div>
        </div>
      </section>

      <section
        v-if="legacyPending.length > 0"
        v-show="activeTab === 'manage'"
        id="legacy-data"
        class="panel"
      >
        <h2>旧版数据待处理</h2>
        <p class="muted small">无法确认归属，请认领或忽略。</p>
        <ul class="workspace-list">
          <li v-for="item in legacyPending" :key="item.pathHash" class="workspace-item">
            <div class="workspace-item-main">
              <strong class="mono">{{ item.path || item.pathHash }}</strong>
              <span class="badge warn">待确认</span>
              <span class="muted small">类型：{{ item.kinds.join("、") }}</span>
              <span class="muted small">
                {{ item.entryCount }} 个条目 / {{ item.bytes }} 字节
              </span>
              <span class="muted small">{{ item.reason }}</span>
              <span v-if="item.recordedOwner" class="muted small mono">
                记录归属：{{ item.recordedOwner }}
              </span>
            </div>
            <div class="row wrap">
              <button
                class="btn"
                :disabled="!workspace.currentWorkspaceId"
                @click="claimLegacy(item)"
              >
                认领到当前工作区
              </button>
              <button class="btn btn-ghost" @click="ignoreLegacy(item)">忽略</button>
            </div>
          </li>
        </ul>
      </section>

      <section v-show="activeTab === 'backup'" id="backup" class="panel">
        <h2>备份与恢复</h2>
        <p class="muted backup-scope">
          当前工作区：<span class="mono">{{ workspace.root ?? "未选择" }}</span>
        </p>
        <div class="row wrap">
          <label class="checkbox">
            <input v-model="includeGit" type="checkbox" />
            包含 Git 历史
          </label>
          <button
            class="btn btn-primary"
            :disabled="backupBusy || !workspace.configured"
            @click="createBackup"
          >
            创建备份…
          </button>
          <button class="btn" :disabled="backupBusy" @click="restoreBackup">从备份恢复…</button>
        </div>
        <dl v-if="lastBackup" class="kv">
          <dt>备份文件</dt>
          <dd class="mono">{{ lastBackup.path }}</dd>
          <dt>条目数</dt>
          <dd>
            {{ lastBackup.entries }} 个（含 Git 历史：{{ lastBackup.includeGit ? "是" : "否" }}）
          </dd>
          <dt>共享身份</dt>
          <dd class="mono">{{ lastBackup.lineageId ?? "—" }}</dd>
        </dl>
        <dl v-if="lastRestore" class="kv">
          <dt>恢复目录</dt>
          <dd class="mono">{{ lastRestore.path }}</dd>
          <dt>恢复条目</dt>
          <dd>
            {{ lastRestore.entries }} 个（Git 历史：{{
              lastRestore.gitRestored ? "已恢复" : "无"
            }}）
          </dd>
          <dt>共享身份</dt>
          <dd class="mono">{{ lastRestore.workspaceLineageId ?? "—" }}</dd>
        </dl>
        <div v-if="pendingRestore" class="confirm-box">
          <h3>确认恢复</h3>
          <dl class="kv">
            <dt>备份文件</dt>
            <dd class="mono">{{ pendingRestore.archive }}</dd>
            <dt>创建时间</dt>
            <dd>{{ pendingRestore.inspection.createdAt }}</dd>
            <dt>清单条目</dt>
            <dd>
              {{ pendingRestore.inspection.entries }} 个 ·
              {{ (pendingRestore.inspection.totalBytes / 1024 / 1024).toFixed(2) }} MiB
            </dd>
            <dt>Git 历史</dt>
            <dd>{{ pendingRestore.inspection.includeGit ? "包含" : "不包含" }}</dd>
            <dt>共享身份</dt>
            <dd class="mono">{{ pendingRestore.inspection.workspaceLineageId ?? "—" }}</dd>
            <dt>恢复位置</dt>
            <dd class="mono">{{ pendingRestore.target ?? "尚未选择" }}</dd>
          </dl>
          <p class="muted small">恢复到新目录，不覆盖现有笔记库。</p>
          <div class="row wrap">
            <button class="btn" :disabled="backupBusy" @click="chooseRestoreTarget">
              选择恢复位置…
            </button>
            <button
              class="btn btn-primary"
              :disabled="backupBusy || !pendingRestore.target"
              @click="confirmRestore"
            >
              确认恢复
            </button>
            <button class="btn btn-ghost" :disabled="backupBusy" @click="cancelRestore">
              取消
            </button>
          </div>
        </div>
        <button v-if="lastRestore" class="btn" :disabled="backupBusy" @click="registerRestored">
          将恢复目录注册为新工作区
        </button>
      </section>
    </div>
  </div>
</template>
<style scoped>
.workspace-page {
  display: flex;
  flex-direction: column;
  height: 100vh;
  min-height: 0;
  gap: var(--space-4);
  padding: var(--space-5) max(var(--space-5), calc((100vw - 1120px) / 2));
  background: var(--color-bg);
}
.workspace-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
}
.workspace-header h1 {
  margin: 0;
  font-size: 24px;
}
.workspace-header p {
  margin: 6px 0 0;
  color: var(--color-text-muted);
  font-size: 13px;
}
.workspace-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.workspace-tabs button {
  padding: 9px 14px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-surface);
  color: var(--color-text);
  cursor: pointer;
  font: inherit;
}
.workspace-tabs button[aria-current="page"] {
  color: var(--color-accent);
  background: var(--color-accent-soft);
  border-color: var(--color-accent);
}
.workspace-content {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
  padding-bottom: var(--space-2);
}
.panel {
  min-width: 0;
  padding: var(--space-5);
}
.panel h2 {
  margin: 0 0 var(--space-3);
  font-size: 16px;
}
.kv {
  display: grid;
  grid-template-columns: 110px minmax(0, 1fr);
  gap: 10px var(--space-4);
  margin: 0 0 var(--space-4);
  font-size: 13px;
  line-height: 1.6;
}
.kv dt {
  color: var(--color-text-muted);
}
.kv dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.confirm-box,
.danger-confirm {
  margin: var(--space-3) 0;
  padding: var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-surface-muted);
  overflow-wrap: anywhere;
}
.confirm-box h3 {
  margin: 0 0 var(--space-2);
  font-size: 14px;
}
.danger-confirm {
  border-color: var(--color-danger-border);
  background: var(--color-danger-soft);
}
.danger-confirm p {
  margin: 0 0 6px;
}
.warnings {
  margin: var(--space-3) 0 0;
  padding-left: 18px;
  color: var(--color-warning);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.workspace-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  margin: var(--space-3) 0 0;
  padding: 0;
  list-style: none;
}
.workspace-item {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-surface);
}
.workspace-item-main {
  display: flex;
  min-width: 0;
  flex: 1 1 220px;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  overflow-wrap: anywhere;
}
.workspace-item-root {
  max-width: 100%;
  color: var(--color-text-muted);
  font-size: 12px;
  overflow-wrap: anywhere;
  white-space: normal;
}
.badge.warn {
  border-color: var(--color-warning);
  color: var(--color-warning);
}
.checkbox {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--color-text-muted);
  font-size: 13px;
}
.small {
  font-size: 12px;
}
.backup-scope {
  font-size: 13px;
  overflow-wrap: anywhere;
}
@media (max-width: 620px) {
  .workspace-page {
    padding: var(--space-3);
  }
  .panel {
    padding: var(--space-3);
  }
  .kv {
    grid-template-columns: 90px minmax(0, 1fr);
    gap: 8px;
  }
  .workspace-header h1 {
    font-size: 21px;
  }
}
</style>

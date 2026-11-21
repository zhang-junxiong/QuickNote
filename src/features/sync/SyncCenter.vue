<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import AppIcon from "@/components/ui/AppIcon.vue";
import { flushActiveTableEdit } from "@/features/editor/markdown/table-widget";
import { configService } from "@/services/config.service";
import { gitService } from "@/services/git.service";
import { normalizeApiError } from "@/services/ipc";
import { securityService } from "@/services/security.service";
import { syncService } from "@/services/sync.service";
import { systemService } from "@/services/system.service";
import { workspaceService } from "@/services/workspace.service";
import { useAppStore } from "@/stores/app";
import { useNoteSessionStore } from "@/stores/note-session";
import { useToastStore } from "@/stores/toast";
import { useWorkspaceStore } from "@/stores/workspace";
import type {
  ConflictAction,
  ConflictDetail,
  RemoteInfo,
  SyncChange,
  SyncChangeKind,
  SyncPreview,
  SyncRecord,
  SyncResult,
  SyncStatus,
} from "@/types/api";

const TOKEN_ACCOUNT = "gitee:default";

const app = useAppStore();
const session = useNoteSessionStore();
const workspace = useWorkspaceStore();
const toast = useToastStore();

const status = ref<SyncStatus | null>(null);
const remoteInfo = ref<RemoteInfo | null>(null);
const preview = ref<SyncPreview | null>(null);
const history = ref<SyncRecord[]>([]);
const lastResult = ref<SyncResult | null>(null);
const tokenConfigured = ref(false);
const busy = ref<"save" | "test" | "preview" | "sync" | "clone" | "conflict" | null>(null);
const confirmingSync = ref(false);
const cloneTarget = ref<string | null>(null);
const selectedConflict = ref<ConflictDetail | null>(null);
const mergedContent = ref("");
const pendingAction = ref<ConflictAction | null>(null);
const conflictPending = ref(false);

const form = reactive({
  remoteUrl: "",
  username: "",
  token: "",
  branch: "main",
  deviceName: "Windows-PC",
});

const configured = computed(() => Boolean(status.value?.configured));
const repoName = computed(() => {
  if (status.value?.cloudRepository) return status.value.cloudRepository;
  const url = (status.value?.remoteUrl ?? form.remoteUrl).trim().replace(/\.git$/i, "");
  if (!url) return "未配置";
  return url.split("/").filter(Boolean).pop() ?? url;
});
const tokenPlaceholder = computed(() =>
  tokenConfigured.value ? "已保存 Token（留空保持不变）" : "粘贴 Gitee 私人令牌",
);
const syncButtonLabel = computed(() => {
  if (busy.value === "sync") return "正在同步…";
  if (preview.value?.requiresInit) return "初始化并同步";
  return confirmingSync.value ? "确认开始同步" : "开始同步";
});

const kindLabels: Record<SyncChangeKind, string> = {
  added: "新增",
  modified: "修改",
  deleted: "删除",
  renamed: "重命名",
  conflict: "冲突",
};

const actionLabels: Record<ConflictAction, string> = {
  "keep-local": "保留本地版本",
  "keep-remote": "保留远端版本",
  "save-both": "另存为两个文件",
  "save-merged": "保存合并内容",
};

function fail(prefix: string, error: unknown) {
  toast.error(`${prefix}：${normalizeApiError(error).message}`);
}

function formatTime(value: string | null): string {
  if (!value) return "从未同步";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString("zh-CN");
}

function groupChanges(changes: SyncChange[]) {
  const order: SyncChangeKind[] = ["added", "modified", "deleted", "renamed"];
  return order
    .map((kind) => ({
      kind,
      label: kindLabels[kind],
      items: changes.filter((change) => change.kind === kind),
    }))
    .filter((group) => group.items.length > 0);
}

async function loadConfig() {
  const config = await configService.get();
  form.remoteUrl = config.giteeRemoteUrl ?? "";
  form.username = config.giteeUsername ?? "";
  form.branch = config.giteeBranch || "main";
  form.deviceName = config.deviceName || "Windows-PC";
}

async function refreshStatus() {
  try {
    status.value = await syncService.getStatus();
    tokenConfigured.value = status.value.tokenConfigured;
  } catch (error) {
    fail("读取同步状态失败", error);
  }
}

async function loadHistory() {
  if (!workspace.configured) {
    history.value = [];
    return;
  }
  try {
    history.value = await syncService.history();
  } catch {
    history.value = [];
  }
}

async function saveConfig(silent = false): Promise<boolean> {
  if (!form.remoteUrl.trim()) {
    toast.error("请填写 Gitee 仓库地址");
    return false;
  }
  if (!form.deviceName.trim()) {
    toast.error("请填写设备名称");
    return false;
  }
  const needsToken = form.remoteUrl.trim().startsWith("https://");
  if (needsToken && !form.username.trim()) {
    toast.error("请填写 Gitee 用户名");
    return false;
  }
  busy.value = "save";
  try {
    if (form.token.trim()) {
      await securityService.setCredential(TOKEN_ACCOUNT, form.token.trim());
      form.token = "";
      tokenConfigured.value = true;
    }
    await gitService.configureRemote({
      remoteUrl: form.remoteUrl.trim(),
      username: form.username.trim() || undefined,
      branch: form.branch.trim() || "main",
      deviceName: form.deviceName.trim(),
    });
    await app.initialize();
    await refreshStatus();
    if (!silent) toast.success("Gitee 仓库配置已保存");
    return true;
  } catch (error) {
    fail("保存 Gitee 配置失败", error);
    return false;
  } finally {
    busy.value = null;
  }
}

async function testConnection() {
  if (!(await saveConfig(true))) return;
  busy.value = "test";
  try {
    const info = await gitService.testRemote();
    remoteInfo.value = info;
    if (info.defaultBranch && info.defaultBranch !== form.branch) {
      form.branch = info.defaultBranch;
      await gitService.configureRemote({
        remoteUrl: form.remoteUrl.trim(),
        username: form.username.trim() || undefined,
        branch: form.branch,
        deviceName: form.deviceName.trim(),
      });
      await app.initialize();
      await refreshStatus();
    }
    toast.success(
      info.isEmpty
        ? "连接成功：远端是空仓库，可以推送初始笔记"
        : `连接成功：默认分支 ${info.defaultBranch ?? form.branch}，共 ${info.branches.length} 个分支`,
    );
  } catch (error) {
    fail("连接 Gitee 失败", error);
  } finally {
    busy.value = null;
  }
}

async function deleteToken() {
  try {
    await securityService.deleteCredential(TOKEN_ACCOUNT);
    tokenConfigured.value = false;
    toast.success("Token 已删除");
  } catch (error) {
    fail("删除 Token 失败", error);
  }
}

async function disconnectRemote() {
  try {
    await gitService.disconnectRemote();
    preview.value = null;
    remoteInfo.value = null;
    lastResult.value = null;
    await loadConfig();
    await refreshStatus();
    toast.success("已断开仓库连接（本地 Git 仓库保留）");
  } catch (error) {
    fail("断开仓库失败", error);
  }
}

async function flushAllWindows(): Promise<boolean> {
  flushActiveTableEdit();
  const saved = await session.flush();
  if (!saved) {
    toast.error(session.saveError?.message ?? "当前笔记保存失败，已取消同步");
    return false;
  }
  try {
    const quickSaved = await systemService.flushQuickWindow();
    if (!quickSaved) {
      toast.error("快速记录窗口保存失败，已取消同步");
      return false;
    }
  } catch (error) {
    fail("同步前保存快速窗口失败", error);
    return false;
  }
  return true;
}

async function previewSync() {
  if (!workspace.configured) {
    toast.error("请先选择笔记根目录，或从远端克隆仓库");
    return;
  }
  if (!configured.value) {
    toast.error("请先保存 Gitee 仓库配置");
    return;
  }
  if (!(await flushAllWindows())) return;
  busy.value = "preview";
  confirmingSync.value = false;
  try {
    preview.value = await syncService.preview();
    if (!preview.value.canAutoSync && preview.value.conflicts.length === 0) {
      const warning = preview.value.warnings[0];
      if (warning) toast.info(warning);
    }
  } catch (error) {
    fail("生成同步预览失败", error);
  } finally {
    busy.value = null;
  }
}

async function executeSync() {
  if (!preview.value) {
    await previewSync();
  }
  if (!preview.value) return;
  if (preview.value.conflicts.length > 0) {
    toast.error("存在未解决冲突，请先处理冲突");
    return;
  }
  if (!preview.value.canAutoSync) {
    toast.error(preview.value.warnings[0] ?? "当前状态不允许自动同步");
    return;
  }
  if (!confirmingSync.value) {
    confirmingSync.value = true;
    return;
  }
  confirmingSync.value = false;
  if (!(await flushAllWindows())) return;
  lastResult.value = null;
  busy.value = "sync";
  try {
    const result = await syncService.execute();
    lastResult.value = result;
    toast.success(result.message);
    await refreshStatus();
    await loadHistory();
    await workspace.refreshAll();
    preview.value = null;
  } catch (error) {
    const apiError = normalizeApiError(error);
    if (apiError.code === "GIT_MERGE_CONFLICT") {
      toast.error("同步遇到冲突，已停止；本地数据未被覆盖");
      await previewSync();
    } else {
      toast.error(`${apiError.message}（${apiError.code}）`);
    }
    await loadHistory();
  } finally {
    busy.value = null;
  }
}

async function cancelSync() {
  try {
    await syncService.cancel();
    toast.info("已请求取消同步；当前 Git 操作结束后停止");
  } catch (error) {
    fail("取消同步失败", error);
  }
}

async function pickCloneTarget() {
  try {
    const inspection = await workspaceService.selectRoot();
    if (!inspection) return;
    cloneTarget.value = inspection.path;
    if (!inspection.isEmpty) {
      toast.error("目标目录不是空目录，请选择空目录（QuickNote 不会覆盖已有文件）");
    }
  } catch (error) {
    fail("选择克隆目录失败", error);
  }
}

async function cloneRepository() {
  if (!cloneTarget.value) {
    toast.error("请先选择本地目标目录");
    return;
  }
  if (!(await saveConfig(true))) return;
  busy.value = "clone";
  try {
    const inspection = await gitService.cloneRepository(
      cloneTarget.value,
      form.branch || undefined,
    );
    await workspaceService.setRoot(inspection.path);
    await workspace.refreshAll();
    cloneTarget.value = null;
    await refreshStatus();
    await loadHistory();
    toast.success("克隆完成，已切换到新的笔记目录");
  } catch (error) {
    fail("克隆 Gitee 仓库失败", error);
  } finally {
    busy.value = null;
  }
}

async function openConflict(change: SyncChange) {
  busy.value = "conflict";
  conflictPending.value = false;
  pendingAction.value = null;
  try {
    const detail = await syncService.conflictDetail(change.path);
    selectedConflict.value = detail;
    mergedContent.value = detail.localContent ?? "";
  } catch (error) {
    fail("读取冲突版本失败", error);
  } finally {
    busy.value = null;
  }
}

function requestAction(action: ConflictAction) {
  pendingAction.value = action;
}

function closeConflict() {
  selectedConflict.value = null;
  pendingAction.value = null;
  conflictPending.value = false;
}

async function confirmAction() {
  const detail = selectedConflict.value;
  const action = pendingAction.value;
  if (!detail || !action) return;
  if (action === "save-merged" && !detail.isBinary && !mergedContent.value.trim()) {
    toast.error("合并内容不能为空");
    return;
  }
  conflictPending.value = true;
  try {
    await syncService.resolveConflict(
      detail.path,
      action,
      action === "save-merged" ? mergedContent.value : undefined,
    );
    toast.success(`已记录处理方式：${actionLabels[action]}`);
    closeConflict();
    await previewSync();
  } catch (error) {
    fail("处理冲突失败", error);
  } finally {
    conflictPending.value = false;
  }
}

async function clearResolutions() {
  try {
    await syncService.clearResolutions();
    toast.info("已清除冲突处理记录");
    await previewSync();
  } catch (error) {
    fail("清除冲突处理记录失败", error);
  }
}

onMounted(async () => {
  try {
    await workspace.refreshStatus();
    await loadConfig();
    await refreshStatus();
    await loadHistory();
  } catch (error) {
    fail("同步中心初始化失败", error);
  }
});
</script>

<template>
  <div class="sync-page">
    <header class="sync-header">
      <div>
        <h1>同步中心</h1>
        <p class="muted">手动将本地 Markdown 笔记与 Gitee 私有仓库双向同步；不会在后台自动上传。</p>
      </div>
      <div class="sync-header-actions">
        <RouterLink class="btn" to="/">返回笔记</RouterLink>
      </div>
    </header>

    <div class="sync-grid">
      <section class="panel sync-config">
        <h2>Gitee 仓库</h2>
        <div class="form-grid">
          <label>
            <span>仓库地址</span>
            <input
              v-model="form.remoteUrl"
              type="text"
              spellcheck="false"
              placeholder="https://gitee.com/owner/notes.git"
            />
          </label>
          <label>
            <span>Gitee 用户名</span>
            <input
              v-model="form.username"
              type="text"
              spellcheck="false"
              placeholder="Gitee 登录名"
            />
          </label>
          <label>
            <span>Token</span>
            <input
              v-model="form.token"
              :placeholder="tokenPlaceholder"
              type="password"
              autocomplete="off"
              spellcheck="false"
            />
          </label>
          <label>
            <span>默认分支</span>
            <input v-model="form.branch" type="text" spellcheck="false" placeholder="main" />
          </label>
          <label>
            <span>设备名称</span>
            <input v-model="form.deviceName" type="text" maxlength="64" placeholder="HOME-PC" />
          </label>
        </div>
        <div class="row wrap">
          <button class="btn btn-primary" :disabled="busy !== null" @click="saveConfig(false)">
            {{ busy === "save" ? "保存中…" : "保存配置" }}
          </button>
          <button class="btn" :disabled="busy !== null" @click="testConnection">
            {{ busy === "test" ? "连接中…" : "测试连接" }}
          </button>
          <button class="btn" :disabled="busy !== null" @click="deleteToken">删除 Token</button>
          <button v-if="configured" class="btn" :disabled="busy !== null" @click="disconnectRemote">
            断开仓库连接
          </button>
        </div>
        <p class="muted small">
          Token 只保存在 Windows 凭据管理器，不会写入 config.json、日志、Git 仓库或命令行参数。
        </p>
        <div v-if="remoteInfo" class="remote-info">
          <strong>远端连接：</strong>
          <span>{{ remoteInfo.isEmpty ? "空仓库" : `${remoteInfo.branches.length} 个分支` }}</span>
          <span>默认分支 {{ remoteInfo.defaultBranch ?? form.branch }}</span>
        </div>

        <div class="clone-box">
          <h3>从远端克隆</h3>
          <p class="muted small">选择空目录后克隆；已有文件不会被覆盖或清空。</p>
          <div class="row wrap">
            <button class="btn" :disabled="busy !== null" @click="pickCloneTarget">
              选择空目录
            </button>
            <code v-if="cloneTarget" class="mono clone-path">{{ cloneTarget }}</code>
            <button
              class="btn btn-primary"
              :disabled="busy !== null || !cloneTarget"
              @click="cloneRepository"
            >
              {{ busy === "clone" ? "克隆中…" : "克隆到本地" }}
            </button>
          </div>
        </div>
      </section>

      <section class="panel sync-status">
        <h2>仓库状态</h2>
        <dl class="kv">
          <dt>仓库名称</dt>
          <dd>{{ repoName }}</dd>
          <dt>仓库地址</dt>
          <dd class="mono wrap">{{ status?.remoteUrl ?? form.remoteUrl ?? "未配置" }}</dd>
          <dt>当前分支</dt>
          <dd>{{ status?.currentBranch ?? status?.branch ?? form.branch }}</dd>
          <dt>连接状态</dt>
          <dd>
            <span class="pill" :class="{ ok: configured }">
              {{ configured ? "已配置" : "未配置" }}
            </span>
            <span class="pill" :class="{ ok: tokenConfigured }">
              {{ tokenConfigured ? "凭据已保存" : "凭据未保存" }}
            </span>
          </dd>
          <dt>云端账号</dt>
          <dd>
            <template v-if="status?.cloudProvider">
              {{ status.cloudProvider }}
              ·
              {{ status.cloudAccountLogin ?? "账号" }}
              <span class="pill">{{ status.bindingMode === "oauth" ? "OAuth" : "PAT" }}</span>
            </template>
            <span v-else class="muted">未绑定云端账号</span>
            <RouterLink class="btn btn-ghost small" to="/cloud">管理云端账户</RouterLink>
          </dd>
          <dt>当前设备</dt>
          <dd>{{ status?.deviceName ?? form.deviceName }}</dd>
          <dt>最近同步</dt>
          <dd>{{ formatTime(status?.lastSyncAt ?? null) }}</dd>
          <dt>本地工作区</dt>
          <dd>{{ workspace.root ?? "未选择" }}</dd>
          <dt>Git 仓库</dt>
          <dd>{{ status?.isRepo ? "已初始化" : "未初始化" }}</dd>
        </dl>
        <div class="sync-counts">
          <div>
            <span>本地待上传</span>
            <strong>{{ preview?.localChanges.length ?? 0 }}</strong>
          </div>
          <div>
            <span>远端待获取</span>
            <strong>{{ preview?.remoteChanges.length ?? 0 }}</strong>
          </div>
          <div :class="{ danger: (preview?.conflicts.length ?? 0) > 0 }">
            <span>冲突</span>
            <strong>{{ preview?.conflicts.length ?? 0 }}</strong>
          </div>
        </div>
        <div class="row wrap">
          <button
            class="btn"
            :disabled="busy !== null || !workspace.configured || !configured"
            @click="previewSync"
          >
            {{ busy === "preview" ? "预览中…" : "同步预览" }}
          </button>
          <button
            class="btn btn-primary"
            :disabled="busy !== null || !workspace.configured || !configured"
            @click="executeSync"
          >
            {{ syncButtonLabel }}
          </button>
          <button class="btn" :disabled="busy !== 'sync'" @click="cancelSync">取消同步</button>
        </div>
        <div v-if="confirmingSync" class="sync-confirm-bar">
          <AppIcon name="alert" />
          <span>
            {{
              preview?.requiresInit
                ? "将初始化本地 Git 仓库、提交允许同步的文件并推送。确认开始？"
                : "将提交本地变更并推送/合并远端变更。确认开始？"
            }}
          </span>
          <button class="btn btn-primary" @click="executeSync">确认执行</button>
          <button class="btn" @click="confirmingSync = false">取消</button>
        </div>
        <div v-if="lastResult" class="sync-result">
          <strong>{{ lastResult.message }}</strong>
          <span>
            新增 {{ lastResult.added }} · 修改 {{ lastResult.modified }} · 删除
            {{ lastResult.deleted }} · 拉取 {{ lastResult.pulled }} · 推送
            {{ lastResult.pushedFiles }}
          </span>
        </div>
      </section>

      <section class="panel sync-preview">
        <div class="panel-title-row">
          <h2>同步预览</h2>
          <button
            v-if="preview && preview.conflicts.length === 0"
            class="btn btn-ghost"
            :disabled="busy !== null"
            @click="previewSync"
          >
            刷新预览
          </button>
        </div>
        <div v-if="!preview" class="empty-box">
          <p class="muted">点击“同步预览”查看本地与远端差异。删除会单独列出。</p>
        </div>
        <template v-else>
          <div class="preview-meta">
            <span>分支 {{ preview.branch }}</span>
            <span>本地领先 {{ preview.ahead }}</span>
            <span>远端领先 {{ preview.behind }}</span>
            <span v-if="preview.remoteEmpty" class="pill">远端为空</span>
          </div>
          <ul v-if="preview.warnings.length" class="warnings">
            <li v-for="warning in preview.warnings" :key="warning">{{ warning }}</li>
          </ul>
          <div v-if="preview.blockedFiles.length" class="warnings">
            已跳过不允许同步的文件：{{ preview.blockedFiles.join("、") }}
          </div>

          <div class="change-columns">
            <div>
              <h3>本地上传（{{ preview.localChanges.length }}）</h3>
              <template v-for="group in groupChanges(preview.localChanges)" :key="group.kind">
                <div class="change-group" :class="`kind-${group.kind}`">
                  <h4>{{ group.label }}（{{ group.items.length }}）</h4>
                  <div
                    v-for="change in group.items"
                    :key="change.path"
                    class="sync-change-item"
                    :data-path="change.path"
                  >
                    <span class="change-kind">{{ group.label }}</span>
                    <span class="change-path mono">{{ change.path }}</span>
                    <span v-if="change.isBinary" class="pill">二进制</span>
                  </div>
                </div>
              </template>
              <p v-if="!preview.localChanges.length" class="muted small">没有本地变化</p>
            </div>
            <div>
              <h3>远端获取（{{ preview.remoteChanges.length }}）</h3>
              <template v-for="group in groupChanges(preview.remoteChanges)" :key="group.kind">
                <div class="change-group" :class="`kind-${group.kind}`">
                  <h4>{{ group.label }}（{{ group.items.length }}）</h4>
                  <div
                    v-for="change in group.items"
                    :key="change.path"
                    class="sync-change-item"
                    :data-path="change.path"
                  >
                    <span class="change-kind">{{ group.label }}</span>
                    <span class="change-path mono">{{ change.path }}</span>
                    <span v-if="change.isBinary" class="pill">二进制</span>
                  </div>
                </div>
              </template>
              <p v-if="!preview.remoteChanges.length" class="muted small">没有远端变化</p>
            </div>
          </div>

          <div v-if="preview.conflicts.length" class="conflict-list">
            <div class="conflict-header">
              <h3>冲突（{{ preview.conflicts.length }}）</h3>
              <button class="btn btn-ghost" :disabled="busy !== null" @click="clearResolutions">
                清除处理记录
              </button>
            </div>
            <div
              v-for="conflict in preview.conflicts"
              :key="conflict.path"
              class="sync-conflict-item"
            >
              <AppIcon name="alert" />
              <span class="mono">{{ conflict.path }}</span>
              <span v-if="conflict.isBinary" class="pill">二进制</span>
              <button class="btn" :disabled="busy !== null" @click="openConflict(conflict)">
                查看并解决
              </button>
            </div>
          </div>
        </template>
      </section>

      <section class="panel sync-history">
        <h2>最近同步记录</h2>
        <div v-if="!history.length" class="empty-box">
          <p class="muted">还没有同步记录。</p>
        </div>
        <table v-else class="history-table">
          <thead>
            <tr>
              <th>时间</th>
              <th>设备</th>
              <th>结果</th>
              <th>新增</th>
              <th>修改</th>
              <th>删除</th>
              <th>拉取</th>
              <th>推送</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="record in history" :key="record.id">
              <td>{{ formatTime(record.finishedAt) }}</td>
              <td>{{ record.device }}</td>
              <td>
                <span class="pill" :class="{ ok: record.result === 'success' }">
                  {{ record.result === "success" ? "成功" : "失败" }}
                </span>
              </td>
              <td>{{ record.added }}</td>
              <td>{{ record.modified }}</td>
              <td>{{ record.deleted }}</td>
              <td>{{ record.pulled }}</td>
              <td>{{ record.pushed }}</td>
            </tr>
          </tbody>
        </table>
      </section>
    </div>

    <div v-if="selectedConflict" class="conflict-overlay">
      <div class="conflict-dialog" role="dialog" aria-modal="true">
        <header>
          <div>
            <h2>处理冲突</h2>
            <p class="mono muted">{{ selectedConflict.path }}</p>
          </div>
          <button class="icon-btn" title="关闭" @click="closeConflict">×</button>
        </header>
        <div v-if="selectedConflict.isBinary" class="binary-notice">
          <AppIcon name="alert" />
          二进制文件不能文本合并。可以保留本地、保留远端，或另存为两个独立文件。
        </div>
        <div v-else class="conflict-columns">
          <div>
            <h3>{{ selectedConflict.localLabel }}</h3>
            <pre>{{ selectedConflict.localContent ?? "（本地文件不存在）" }}</pre>
          </div>
          <div>
            <h3>{{ selectedConflict.remoteLabel }}</h3>
            <pre>{{ selectedConflict.remoteContent ?? "（远端文件不存在）" }}</pre>
          </div>
        </div>
        <details v-if="selectedConflict.baseContent" class="base-version">
          <summary>基础版本（merge-base）</summary>
          <pre>{{ selectedConflict.baseContent }}</pre>
        </details>
        <div v-if="!selectedConflict.isBinary" class="merge-editor">
          <label>
            <span>手动合并结果（保存后按本地版本参与下一次同步）</span>
            <textarea v-model="mergedContent" spellcheck="false" />
          </label>
        </div>
        <div class="conflict-actions">
          <button class="btn" :disabled="conflictPending" @click="requestAction('keep-local')">
            保留本地版本
          </button>
          <button class="btn" :disabled="conflictPending" @click="requestAction('keep-remote')">
            保留远端版本
          </button>
          <button class="btn" :disabled="conflictPending" @click="requestAction('save-both')">
            另存为两个文件
          </button>
          <button
            v-if="!selectedConflict.isBinary"
            class="btn"
            :disabled="conflictPending"
            @click="requestAction('save-merged')"
          >
            保存合并内容
          </button>
        </div>
        <div v-if="pendingAction" class="sync-confirm-bar danger">
          <AppIcon name="alert" />
          <span>
            确认执行“{{
              actionLabels[pendingAction]
            }}”？操作前会自动备份本地文件；远端版本可能覆盖本地文件。
          </span>
          <button class="btn btn-danger" :disabled="conflictPending" @click="confirmAction">
            确认执行
          </button>
          <button class="btn" :disabled="conflictPending" @click="pendingAction = null">
            取消
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.sync-page {
  display: flex;
  min-height: 100vh;
  flex-direction: column;
  gap: var(--space-4);
  padding: var(--space-5);
  background: var(--color-bg);
  overflow-y: auto;
}

.sync-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-4);
}

.sync-header h1 {
  margin: 0 0 4px;
  font-size: 22px;
}

.sync-header p {
  margin: 0;
}

.sync-grid {
  display: grid;
  gap: var(--space-4);
  grid-template-columns: minmax(0, 1.05fr) minmax(0, 0.95fr);
}

.panel {
  padding: var(--space-4) var(--space-5);
}

.panel h2 {
  margin: 0 0 var(--space-3);
  font-size: 15px;
}

.panel-title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.sync-preview,
.sync-history {
  grid-column: 1 / -1;
}

.form-grid {
  display: grid;
  gap: var(--space-3);
  grid-template-columns: repeat(2, minmax(0, 1fr));
  margin-bottom: var(--space-3);
}

.form-grid label {
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: 11px;
  color: var(--color-text-muted);
}

.form-grid input {
  padding: 7px 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface);
  color: var(--color-text);
  font: inherit;
  font-size: 12px;
}

.form-grid input:focus {
  border-color: var(--color-accent);
  outline: 2px solid var(--color-accent-soft);
}

.remote-info {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-3);
  margin-top: var(--space-3);
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-sm);
  background: var(--color-surface-muted);
  font-size: 11px;
}

.clone-box {
  margin-top: var(--space-4);
  padding-top: var(--space-3);
  border-top: 1px dashed var(--color-border);
}

.clone-box h3 {
  margin: 0 0 4px;
  font-size: 12px;
}

.clone-path {
  overflow: hidden;
  max-width: 320px;
  padding: 5px 8px;
  border-radius: var(--radius-sm);
  background: var(--color-surface-muted);
  font-size: 10px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.kv {
  display: grid;
  grid-template-columns: 96px 1fr;
  gap: 8px var(--space-3);
  margin: 0;
  font-size: 12px;
}

.kv dt {
  color: var(--color-text-muted);
}

.kv dd {
  margin: 0;
  overflow-wrap: anywhere;
}

.kv dd .pill {
  margin-right: 6px;
}

.pill {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border: 1px solid var(--color-border);
  border-radius: 999px;
  color: var(--color-text-muted);
  font-size: 10px;
  white-space: nowrap;
}

.pill.ok {
  border-color: color-mix(in srgb, var(--color-success) 40%, transparent);
  color: var(--color-success);
}

.sync-counts {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: var(--space-2);
  margin: var(--space-4) 0;
}

.sync-counts div {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface-muted);
  font-size: 10px;
  color: var(--color-text-muted);
}

.sync-counts strong {
  color: var(--color-text);
  font-size: 18px;
}

.sync-counts .danger strong {
  color: var(--color-danger);
}

.sync-confirm-bar {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-top: var(--space-3);
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--color-warning);
  border-radius: var(--radius-sm);
  background: color-mix(in srgb, var(--color-warning) 10%, var(--color-surface));
  font-size: 11px;
}

.sync-confirm-bar span {
  flex: 1;
}

.sync-confirm-bar.danger {
  border-color: var(--color-danger-border);
  background: var(--color-danger-soft);
  color: var(--color-danger);
}

.sync-result {
  display: flex;
  flex-direction: column;
  gap: 3px;
  margin-top: var(--space-3);
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-sm);
  background: var(--color-surface-muted);
  font-size: 11px;
  color: var(--color-text-muted);
}

.sync-result strong {
  color: var(--color-success);
}

.preview-meta {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-3);
  margin-bottom: var(--space-3);
  color: var(--color-text-muted);
  font-size: 11px;
}

.warnings {
  margin: 0 0 var(--space-3);
  padding-left: 18px;
  color: var(--color-warning);
  font-size: 11px;
}

.change-columns {
  display: grid;
  gap: var(--space-4);
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.change-columns h3 {
  margin: 0 0 var(--space-2);
  font-size: 12px;
}

.change-group {
  margin-bottom: var(--space-3);
}

.change-group h4 {
  margin: 0 0 4px;
  color: var(--color-text-muted);
  font-size: 10px;
  font-weight: 600;
}

.change-group.kind-deleted h4,
.change-group.kind-deleted .change-kind {
  color: var(--color-danger);
}

.sync-change-item {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: 4px 0;
  border-bottom: 1px solid var(--color-border);
  font-size: 11px;
}

.change-kind {
  width: 42px;
  flex-shrink: 0;
  color: var(--color-text-muted);
}

.change-path {
  overflow: hidden;
  flex: 1;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.conflict-list {
  margin-top: var(--space-4);
  padding-top: var(--space-3);
  border-top: 1px dashed var(--color-danger-border);
}

.conflict-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.conflict-header h3 {
  margin: 0;
  color: var(--color-danger);
  font-size: 12px;
}

.sync-conflict-item {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: 6px 0;
  font-size: 11px;
}

.sync-conflict-item :deep(svg) {
  width: 15px;
  height: 15px;
  color: var(--color-danger);
}

.sync-conflict-item span.mono {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.empty-box {
  padding: var(--space-4);
  border: 1px dashed var(--color-border);
  border-radius: var(--radius-sm);
  text-align: center;
}

.history-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 11px;
}

.history-table th,
.history-table td {
  padding: 6px 8px;
  border-bottom: 1px solid var(--color-border);
  text-align: left;
  white-space: nowrap;
}

.history-table th {
  color: var(--color-text-muted);
  font-weight: 600;
}

.conflict-overlay {
  position: fixed;
  z-index: 80;
  inset: 0;
  display: grid;
  place-items: center;
  padding: var(--space-4);
  background: rgb(0 0 0 / 40%);
}

.conflict-dialog {
  display: flex;
  width: min(1080px, 96vw);
  max-height: 92vh;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-4);
  overflow-y: auto;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  background: var(--color-surface);
  box-shadow: var(--shadow-md);
}

.conflict-dialog header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
}

.conflict-dialog h2 {
  margin: 0;
  font-size: 16px;
}

.conflict-dialog header p {
  margin: 3px 0 0;
  font-size: 10px;
}

.binary-notice {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--color-warning);
  border-radius: var(--radius-sm);
  color: var(--color-warning);
  font-size: 11px;
}

.conflict-columns {
  display: grid;
  gap: var(--space-3);
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.conflict-columns h3 {
  margin: 0 0 4px;
  font-size: 11px;
  color: var(--color-text-muted);
}

.conflict-columns pre,
.base-version pre {
  max-height: 280px;
  margin: 0;
  padding: var(--space-3);
  overflow: auto;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface-muted);
  font-family: var(--font-mono);
  font-size: 11px;
  white-space: pre-wrap;
  word-break: break-word;
}

.base-version summary {
  cursor: pointer;
  color: var(--color-text-muted);
  font-size: 11px;
}

.base-version pre {
  margin-top: 6px;
}

.merge-editor label {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 11px;
  color: var(--color-text-muted);
}

.merge-editor textarea {
  min-height: 130px;
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface);
  color: var(--color-text);
  font-family: var(--font-mono);
  font-size: 11px;
  resize: vertical;
}

.conflict-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.mono {
  font-family: var(--font-mono);
}

.muted {
  color: var(--color-text-muted);
}

.small {
  font-size: 11px;
}

.wrap {
  overflow-wrap: anywhere;
}

@media (max-width: 980px) {
  .sync-grid,
  .change-columns,
  .conflict-columns,
  .form-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>

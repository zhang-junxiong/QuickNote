<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import AppIcon from "@/components/ui/AppIcon.vue";
import {
  runFrozenClone,
  snapshotRemoteForm,
  type RemoteFormSnapshot,
} from "@/features/sync/clone-binding";
import { flushActiveTableEdit } from "@/features/editor/markdown/table-widget";
import { cloudService } from "@/services/cloud.service";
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
import { useWorkspaceStore, type FolderNode } from "@/stores/workspace";
import type {
  CloudBinding,
  ConflictAction,
  ConflictDetail,
  RemoteInfo,
  SyncChange,
  SyncChangeKind,
  SyncFolderScope,
  SyncMode,
  SyncPreview,
  SyncRecord,
  SyncResult,
  SyncStatus,
} from "@/types/api";

const TOKEN_ACCOUNT = "gitee:default";

const props = withDefaults(defineProps<{ embedded?: boolean; previewOnOpen?: boolean }>(), {
  embedded: false,
});
const app = useAppStore();
const session = useNoteSessionStore();
const workspace = useWorkspaceStore();
const toast = useToastStore();
const emit = defineEmits<{ "busy-change": [busy: boolean] }>();

const status = ref<SyncStatus | null>(null);
const cloudBinding = ref<CloudBinding | null>(null);
const remoteInfo = ref<RemoteInfo | null>(null);
const preview = ref<SyncPreview | null>(null);
const previewFailed = ref(false);
const previewState = computed(() =>
  busy.value === "preview"
    ? "检查中"
    : previewFailed.value
      ? "检查失败"
      : scopeChanged.value
        ? "需刷新"
        : "未检查",
);
const counts = computed(() => (scopeChanged.value ? null : preview.value));
const history = ref<SyncRecord[]>([]);
const lastResult = ref<SyncResult | null>(null);
const initialPullRecovery = ref<{ message: string; path: string } | null>(null);
const tokenConfigured = ref(false);
const busy = ref<"save" | "test" | "preview" | "sync" | "clone" | "conflict" | "scope" | null>(
  null,
);
const confirmingSync = ref(false);
watch(busy, (value) => emit("busy-change", value !== null), { flush: "sync" });
let mounted = true;
onBeforeUnmount(() => {
  mounted = false;
  emit("busy-change", false);
});
const previewWorkspaceId = ref<string | null>(null);
const executingWorkspaceId = ref<string | null>(null);
const changingMode = ref(false);
const cloneTarget = ref<string | null>(null);
const selectedConflict = ref<ConflictDetail | null>(null);
const mergedContent = ref("");
const pendingAction = ref<ConflictAction | null>(null);
const conflictPending = ref(false);
const savedScope = ref<SyncFolderScope>();
const scopeMode = ref<"all" | "selected">("all");
const scopeFolders = ref<string[]>([]);
const remoteFolders = ref<string[]>([]);
const scopeError = ref<string | null>(null);
const loadingScope = ref(false);
let workspacePanelGeneration = 0;

const form = reactive({
  remoteUrl: "",
  username: "",
  token: "",
  branch: "main",
  deviceName: "Windows-PC",
});

/** 克隆等长操作必须在发起时冻结用户已确认的配置，不能等待期间再读可编辑表单。 */
function snapshotForm(): RemoteFormSnapshot {
  return snapshotRemoteForm(form, workspace.currentWorkspaceId);
}

const configured = computed(() => Boolean(status.value?.configured));
const syncMode = computed<SyncMode>(() => status.value?.syncMode ?? "disabled");
const syncEnabled = computed(() => syncMode.value === "enabled" && !changingMode.value);
const draftScope = computed<SyncFolderScope>(() =>
  scopeMode.value === "all" ? null : [...scopeFolders.value].sort(),
);
const scopeChanged = computed(() => {
  const saved = savedScope.value;
  const draft = draftScope.value;
  if (saved === undefined || saved === draft) return false;
  return (
    saved === null ||
    draft === null ||
    saved.length !== draft.length ||
    draft.some((path) => !saved.includes(path))
  );
});
const availableFolders = computed(() => {
  const paths = new Set([...remoteFolders.value, ...scopeFolders.value]);
  function addLocalFolders(nodes: FolderNode[]) {
    for (const node of nodes) {
      paths.add(node.path);
      addLocalFolders(node.children);
    }
  }
  addLocalFolders(workspace.folderTree ?? []);
  paths.delete("");
  for (const path of paths) {
    const parentEnd = path.lastIndexOf("/");
    if (parentEnd > 0) paths.add(path.slice(0, parentEnd));
  }
  return [...paths]
    .sort((a, b) => a.localeCompare(b, "zh-CN"))
    .map((path) => ({ path, depth: path.split("/").length - 1 }));
});
const cloudBound = computed(() => Boolean(status.value?.cloudProvider));
const repoName = computed(() => {
  if (status.value?.cloudRepository) return status.value.cloudRepository;
  const url = (status.value?.remoteUrl ?? form.remoteUrl).trim().replace(/\.git$/i, "");
  if (!url) return "未配置";
  return url.split(/[\\/]/).filter(Boolean).pop() ?? url;
});
const tokenPlaceholder = computed(() =>
  tokenConfigured.value ? "已保存 Token（留空保持不变）" : "粘贴 Gitee 私人令牌",
);
const syncButtonLabel = computed(() => {
  if (busy.value === "sync") return preview.value?.initialPull ? "正在拉取…" : "正在同步…";
  if (preview.value?.initialPull) return "首次拉取";
  if (preview.value?.requiresInit) return "初始化并同步";
  return confirmingSync.value ? "确认开始同步" : "开始同步";
});
const syncConfirmationText = computed(() => {
  if (preview.value?.initialPull && savedScope.value?.length) {
    return "将已选目录的远端笔记下载到当前工作区。完成后可在此继续双向同步。";
  }
  if (preview.value?.initialPull) return "将远端笔记下载到当前工作区。完成后可在此继续双向同步。";
  return preview.value?.requiresInit
    ? "将初始化本地 Git 仓库、提交允许同步的文件并推送。确认开始？"
    : "将提交本地变更并推送/合并远端变更。确认开始？";
});

const kindLabels: Record<SyncChangeKind, string> = {
  added: "新增",
  modified: "修改",
  deleted: "删除",
  renamed: "重命名",
  conflict: "冲突",
  "delete-modify": "一侧已删除",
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

function scopeTarget() {
  return {
    id: workspace.currentWorkspaceId,
    root: workspace.root,
    generation: workspacePanelGeneration,
  };
}

function isCurrentTarget(target: ReturnType<typeof scopeTarget>) {
  return (
    mounted &&
    target.generation === workspacePanelGeneration &&
    target.id === workspace.currentWorkspaceId &&
    target.root === workspace.root
  );
}

function setSavedScope(scope: SyncFolderScope) {
  savedScope.value = scope;
  scopeMode.value = scope === null ? "all" : "selected";
  scopeFolders.value = scope ?? [];
  scopeError.value = null;
}

async function loadFolderScope(target = scopeTarget()) {
  if (!target.id || !target.root) return;
  loadingScope.value = true;
  scopeError.value = null;
  try {
    const scope = await syncService.getScope(target.id);
    if (isCurrentTarget(target)) setSavedScope(scope);
  } catch (error) {
    if (isCurrentTarget(target)) scopeError.value = normalizeApiError(error).message;
  } finally {
    if (isCurrentTarget(target)) loadingScope.value = false;
  }
}

function selectedParent(path: string) {
  return scopeFolders.value.find((folder) => path.startsWith(`${folder}/`));
}

function toggleScopeFolder(path: string, event: Event) {
  if (!(event.target instanceof HTMLInputElement) || selectedParent(path)) return;
  scopeFolders.value = scopeFolders.value.filter(
    (folder) => folder !== path && !folder.startsWith(`${path}/`),
  );
  if (event.target.checked) scopeFolders.value = [...scopeFolders.value, path];
  scopeError.value = null;
}

function scopeIncludesNote(folders: string[], path: string) {
  return (
    path.startsWith("assets/images/") || folders.some((folder) => path.startsWith(`${folder}/`))
  );
}

async function saveFolderScope() {
  const target = scopeTarget();
  const folders = draftScope.value;
  if (!target.id || !target.root || busy.value || !scopeChanged.value || folders?.length === 0)
    return;
  busy.value = "scope";
  scopeError.value = null;
  try {
    if (!(await flushAllWindows(target.id)) || !isCurrentTarget(target)) return;
    const excluded =
      folders &&
      session.openSessions?.find(
        (tab) =>
          tab.workspaceId === target.id && tab.dirty && !scopeIncludesNote(folders, tab.path),
      );
    if (excluded) {
      scopeError.value = `请先保存「${excluded.path}」的改动并完成同步，再缩小同步范围。`;
      return;
    }
    clearPreview();
    const saved = await syncService.setScope(folders, target.id, target.root);
    if (!isCurrentTarget(target)) return;
    setSavedScope(saved);
    if (saved !== null)
      session.closeCleanTabsOutside(target.id, (path) => scopeIncludesNote(saved, path));
    await workspace.refreshAll();
    if (!isCurrentTarget(target)) return;
    await refreshStatus();
    if (isCurrentTarget(target)) toast.success("本机同步范围已保存");
  } catch (error) {
    if (isCurrentTarget(target)) scopeError.value = normalizeApiError(error).message;
  } finally {
    busy.value = null;
  }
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
  const id = workspace.currentWorkspaceId;
  const config = await configService.get();
  if (workspace.currentWorkspaceId !== id) return;
  form.remoteUrl = config.giteeRemoteUrl ?? "";
  form.username = config.giteeUsername ?? "";
  form.branch = config.giteeBranch || "main";
  form.deviceName = config.deviceName || "Windows-PC";
}

async function refreshStatus() {
  const id = workspace.currentWorkspaceId;
  if (!id) return;
  try {
    const [next, cloud] = await Promise.all([syncService.getStatus(id), cloudService.binding(id)]);
    if (workspace.currentWorkspaceId !== id) return;
    status.value = next;
    cloudBinding.value = cloud;
    tokenConfigured.value = next.tokenConfigured;
  } catch (error) {
    fail("读取同步状态失败", error);
  }
}

async function loadHistory() {
  const id = workspace.currentWorkspaceId;
  if (!id) {
    history.value = [];
    return;
  }
  try {
    const records = await syncService.history(id);
    if (workspace.currentWorkspaceId === id) history.value = records;
  } catch {
    history.value = [];
  }
}

function clearPreview() {
  previewFailed.value = false;
  preview.value = null;
  previewWorkspaceId.value = null;
  confirmingSync.value = false;
  closeConflict();
}

async function changeSyncMode(mode: SyncMode) {
  const id = workspace.currentWorkspaceId;
  if (!id || busy.value || changingMode.value) return;
  changingMode.value = true;
  clearPreview();
  remoteInfo.value = null;
  try {
    await syncService.setMode(mode, id);
    await refreshStatus();
  } catch (error) {
    fail("更新同步状态失败", error);
  } finally {
    changingMode.value = false;
  }
}

async function saveConfig(silent = false, frozen?: RemoteFormSnapshot): Promise<boolean> {
  const values = frozen ?? snapshotForm();
  if (!values.remoteUrl) {
    toast.error("请填写 Gitee 仓库地址");
    return false;
  }
  if (!values.deviceName) {
    toast.error("请填写设备名称");
    return false;
  }
  const needsToken = values.remoteUrl.startsWith("https://");
  if (needsToken && !values.username) {
    toast.error("请填写 Gitee 用户名");
    return false;
  }
  busy.value = "save";
  try {
    if (values.token) {
      await securityService.setCredential(TOKEN_ACCOUNT, values.token);
      if (form.token.trim() === values.token) form.token = "";
      tokenConfigured.value = true;
    }
    await gitService.configureRemote({
      remoteUrl: values.remoteUrl,
      username: values.username || undefined,
      branch: values.branch,
      deviceName: values.deviceName,
      // 保存也必须写入发起时确认的来源工作区；等待刷新期间切库不得改到其他库。
      workspaceId: values.workspaceId ?? undefined,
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
  const values = snapshotForm();
  if (!values.workspaceId || !syncEnabled.value) return;
  if (!cloudBound.value && !(await saveConfig(true, values))) return;
  if (workspace.currentWorkspaceId !== values.workspaceId || !syncEnabled.value) return;
  busy.value = "test";
  try {
    const info = await gitService.testRemote(values.workspaceId);
    if (workspace.currentWorkspaceId !== values.workspaceId) return;
    remoteInfo.value = info;
    if (!cloudBound.value && info.defaultBranch && info.defaultBranch !== values.branch) {
      form.branch = info.defaultBranch;
      await gitService.configureRemote({
        remoteUrl: values.remoteUrl,
        username: values.username || undefined,
        branch: info.defaultBranch,
        deviceName: values.deviceName,
        workspaceId: values.workspaceId,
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
    fail("连接远端失败", error);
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
  const id = workspace.currentWorkspaceId;
  if (!id) return;
  try {
    await gitService.disconnectRemote(id);
    if (workspace.currentWorkspaceId !== id) return;
    clearPreview();
    remoteInfo.value = null;
    lastResult.value = null;
    await loadConfig();
    await refreshStatus();
    toast.success("已断开仓库连接（本地 Git 仓库保留）");
  } catch (error) {
    fail("断开仓库失败", error);
  }
}

async function flushAllWindows(workspaceId: string): Promise<boolean> {
  if (!flushActiveTableEdit()) {
    toast.error("请完成表格单元格编辑后再同步");
    return false;
  }
  const saved = await session.flush();
  if (!saved) {
    toast.error(session.saveError?.message ?? "当前笔记保存失败，已取消同步");
    return false;
  }
  try {
    const quickSaved = await systemService.flushQuickWindow(workspaceId);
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
  const target = scopeTarget();
  const id = target.id;
  if (!id || !workspace.configured) {
    toast.error("请先选择笔记根目录，或从远端克隆仓库");
    return;
  }
  if (!configured.value || !syncEnabled.value) {
    toast.error("请先启用同步并配置远端仓库");
    return;
  }
  busy.value = "preview";
  clearPreview();
  lastResult.value = null;
  try {
    if (!(await flushAllWindows(id)) || !isCurrentTarget(target) || !syncEnabled.value) return;
    const result = await syncService.preview(id);
    if (!isCurrentTarget(target)) return;
    if (result.availableFolders) remoteFolders.value = result.availableFolders;
    preview.value = result;
    previewWorkspaceId.value = id;
    if (!result.canAutoSync && result.conflicts.length === 0) {
      const warning = result.warnings[0];
      if (warning) toast.info(warning);
    }
  } catch (error) {
    if (!isCurrentTarget(target)) return;
    previewFailed.value = true;
    fail("生成同步预览失败", error);
  } finally {
    busy.value = null;
  }
}

async function executeSync() {
  if (!syncEnabled.value || busy.value) return;
  if (scopeChanged.value) {
    toast.error("请先保存本机同步范围");
    return;
  }
  if (!preview.value || previewWorkspaceId.value !== workspace.currentWorkspaceId) {
    await previewSync();
  }
  const reviewed = preview.value;
  const id = previewWorkspaceId.value;
  if (!reviewed || !id || id !== workspace.currentWorkspaceId) return;
  if (reviewed.conflicts.length > 0) {
    toast.error("存在未解决冲突，请先处理冲突");
    return;
  }
  if (!reviewed.canAutoSync || !reviewed.revision) {
    toast.error(reviewed.warnings[0] ?? "请重新生成同步预览");
    return;
  }
  if (!confirmingSync.value) {
    confirmingSync.value = true;
    return;
  }
  confirmingSync.value = false;
  const target = scopeTarget();
  // Lock from the first asynchronous flush, including fast successive clicks.
  lastResult.value = null;
  initialPullRecovery.value = null;
  busy.value = "sync";
  try {
    if (
      !(await flushAllWindows(id)) ||
      !isCurrentTarget(target) ||
      !syncEnabled.value ||
      scopeChanged.value ||
      preview.value !== reviewed
    )
      return;
    executingWorkspaceId.value = id;
    const result = await syncService.execute(reviewed.revision, id);
    if (workspace.currentWorkspaceId !== id) return;
    lastResult.value = result;
    toast.success(result.message);
    await refreshStatus();
    await loadHistory();
    await workspace.refreshAll();
    clearPreview();
  } catch (error) {
    const apiError = normalizeApiError(error);
    if (workspace.currentWorkspaceId !== id) return;
    clearPreview();
    if (
      reviewed.initialPull &&
      apiError.code === "EXTERNAL_MODIFICATION_CONFLICT" &&
      apiError.details
    ) {
      initialPullRecovery.value = { message: apiError.message, path: apiError.details };
      toast.error(apiError.message);
    } else if (
      apiError.code === "GIT_MERGE_CONFLICT" ||
      apiError.code === "EXTERNAL_MODIFICATION_CONFLICT"
    ) {
      toast.error("同步遇到冲突，已停止；本地数据未被覆盖");
      await previewSync();
    } else {
      toast.error(`${apiError.message}（${apiError.code}）`);
    }
    await loadHistory();
  } finally {
    executingWorkspaceId.value = null;
    busy.value = null;
  }
}

async function cancelSync() {
  const id = executingWorkspaceId.value;
  if (!id) return;
  try {
    await syncService.cancel(id);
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
  if (!syncEnabled.value) return;
  if (!cloneTarget.value) {
    toast.error("请先选择本地目标目录");
    return;
  }
  // 点击克隆时冻结远端、分支、用户名、Token 与设备名；
  // 克隆等待期间修改表单或切换当前工作区都不得影响实际克隆与绑定。
  const initiated = snapshotForm();
  if (!initiated.workspaceId) {
    toast.error("请先选择笔记根目录");
    return;
  }
  busy.value = "clone";
  const binding = cloudBinding.value;
  const targetPath = cloneTarget.value;
  try {
    if (binding?.accountId) {
      const cloned = await gitService.cloneRepository({
        targetPath,
        workspaceId: initiated.workspaceId,
        expectedAccountId: binding.accountId,
        expectedRemoteUrl: binding.remoteUrl,
        branch: binding.branch,
      });
      const registered = await workspaceService.setRoot(cloned.path);
      if (!registered.id) throw new Error("克隆目录未登记为工作区");
      await cloudService.copyClonedBinding({
        sourceWorkspaceId: initiated.workspaceId,
        targetWorkspaceId: registered.id,
        expectedAccountId: binding.accountId,
        expectedRemoteUrl: binding.remoteUrl,
        expectedBranch: binding.branch,
      });
    } else {
      const started = await runFrozenClone(
        {
          saveConfig: (values) => saveConfig(true, values),
          clone: (input) => gitService.cloneRepository(input),
          register: (path) => workspaceService.setRoot(path),
          bind: (values) => gitService.configureRemote(values),
        },
        initiated,
        targetPath,
      );
      if (!started) return;
    }
    await app.initialize();
    await workspace.refreshAll();
    cloneTarget.value = null;
    await refreshStatus();
    await loadHistory();
    toast.success("克隆完成，已切换到新的笔记目录");
  } catch (error) {
    fail("克隆仓库失败", error);
  } finally {
    busy.value = null;
  }
}

async function openConflict(change: SyncChange) {
  const id = previewWorkspaceId.value;
  if (!id || id !== workspace.currentWorkspaceId || !syncEnabled.value) return;
  busy.value = "conflict";
  conflictPending.value = false;
  pendingAction.value = null;
  try {
    const detail = await syncService.conflictDetail(change.path, id);
    if (workspace.currentWorkspaceId !== id) return;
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
  const id = previewWorkspaceId.value;
  if (
    !detail?.revision ||
    !action ||
    !id ||
    id !== workspace.currentWorkspaceId ||
    !syncEnabled.value
  )
    return;
  if (action === "save-merged" && !detail.isBinary && !mergedContent.value.trim()) {
    toast.error("合并内容不能为空");
    return;
  }
  conflictPending.value = true;
  try {
    await syncService.resolveConflict(
      detail.path,
      action,
      detail.revision,
      id,
      action === "save-merged" ? mergedContent.value : undefined,
    );
    if (workspace.currentWorkspaceId !== id) return;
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
  const id = previewWorkspaceId.value;
  if (!id || id !== workspace.currentWorkspaceId) return;
  try {
    await syncService.clearResolutions(id);
    toast.info("已清除冲突处理记录");
    await previewSync();
  } catch (error) {
    fail("清除冲突处理记录失败", error);
  }
}

async function loadWorkspacePanel() {
  workspacePanelGeneration += 1;
  savedScope.value = undefined;
  loadingScope.value = false;
  scopeError.value = null;
  scopeMode.value = "all";
  scopeFolders.value = [];
  remoteFolders.value = [];
  void loadFolderScope();
  if (workspace.configured) void workspace.refreshScan();
  initialPullRecovery.value = null;
  clearPreview();
  status.value = null;
  cloudBinding.value = null;
  remoteInfo.value = null;
  cloneTarget.value = null;
  lastResult.value = null;
  history.value = [];
  form.token = "";
  tokenConfigured.value = false;
  try {
    await loadConfig();
    await refreshStatus();
    await loadHistory();
  } catch (error) {
    fail("同步中心初始化失败", error);
  }
}

watch([() => workspace.currentWorkspaceId, () => workspace.root], loadWorkspacePanel);
watch([() => status.value?.remoteUrl, () => status.value?.branch], () => {
  remoteFolders.value = [];
});
onMounted(async () => {
  const target = { id: workspace.currentWorkspaceId, root: workspace.root };
  await workspace.refreshStatus();
  await loadWorkspacePanel();
  if (
    props.previewOnOpen &&
    mounted &&
    target.id === workspace.currentWorkspaceId &&
    target.root === workspace.root
  )
    await previewSync();
});
</script>

<template>
  <div class="sync-page" :class="{ embedded: props.embedded }">
    <header v-if="!props.embedded" class="sync-header">
      <h1>同步中心</h1>
      <div class="sync-header-actions">
        <RouterLink class="btn" to="/">返回笔记</RouterLink>
      </div>
    </header>

    <div class="sync-grid" :class="{ guided: previewOnOpen }">
      <section v-if="status && !configured && !previewOnOpen" class="panel sync-setup">
        <h2>为当前文件夹选择同步方式</h2>
        <p class="mono sync-source">{{ workspace.root }}</p>
        <div class="sync-start">
          <RouterLink
            to="/sync?tab=accounts"
            aria-labelledby="sync-start-local"
            aria-describedby="sync-local-detail"
            ><strong id="sync-start-local">将本机笔记同步到云端</strong>
            <span id="sync-local-detail"
              >登录 GitHub 或 Gitee，选择仓库或创建私有仓库。</span
            ></RouterLink
          >
          <RouterLink
            to="/sync?tab=open"
            aria-labelledby="sync-start-remote"
            aria-describedby="sync-remote-detail"
            ><strong id="sync-start-remote">从另一台电脑获取已有笔记</strong>
            <span id="sync-remote-detail"
              >选择已有仓库和本机存放位置，先核对下载预览。</span
            ></RouterLink
          >
        </div>
        <p class="muted small">多人共用一个 Gitee 仓库时，可选「团队目录」只同步自己的子目录。</p>
      </section>

      <section class="panel sync-status">
        <div class="panel-title-row">
          <h2>{{ configured ? repoName : "本机同步设置" }}</h2>
          <span v-if="configured" class="muted small">{{
            status?.lastSyncAt ? "最近同步 " + formatTime(status.lastSyncAt) : "尚未同步"
          }}</span>
        </div>
        <p v-if="configured" class="sync-connection">
          <code>{{ workspace.root }}</code> ↔
          <code>{{ status?.cloudRepository || status?.remoteUrl }}</code> ·
          {{ status?.currentBranch ?? status?.branch ?? form.branch }} ·
          {{
            savedScope?.length
              ? "已选 " + savedScope.length + " 个目录"
              : savedScope === null
                ? "整库"
                : "范围待确认"
          }}
        </p>
        <p v-if="!workspace.configured && !workspace.statusLoading" class="muted">
          请先打开本机文件夹，或选择上方的「在这台电脑打开已有笔记库」。
        </p>
        <div v-if="workspace.configured && status" class="row wrap">
          <span class="pill" role="status" :class="{ ok: syncMode === 'enabled' }">
            {{
              syncMode === "enabled"
                ? "同步已启用"
                : syncMode === "paused"
                  ? "同步已暂停"
                  : "同步未启用"
            }}
          </span>
          <button
            v-if="syncMode === 'enabled'"
            class="btn"
            :disabled="busy !== null || changingMode"
            @click="changeSyncMode('paused')"
          >
            暂停同步
          </button>
          <button
            v-else
            class="btn"
            :disabled="busy !== null || changingMode"
            @click="changeSyncMode('enabled')"
          >
            {{ syncMode === "paused" ? "恢复同步" : "启用同步" }}
          </button>
          <button
            v-if="syncMode !== 'disabled'"
            class="btn"
            :disabled="busy !== null || changingMode"
            @click="changeSyncMode('disabled')"
          >
            关闭同步
          </button>
        </div>
        <details v-if="configured" class="sync-information">
          <summary>账号、分支和本机详情</summary>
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
              <RouterLink class="btn btn-ghost small" to="/sync?tab=accounts"
                >管理账号与仓库</RouterLink
              >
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
        </details>
        <template v-if="configured || previewOnOpen">
          <div class="sync-counts">
            <div>
              <span>本地待上传</span>
              <strong>{{ counts?.localChanges.length ?? previewState }}</strong>
            </div>
            <div>
              <span>远端待获取</span>
              <strong>{{ counts?.remoteChanges.length ?? previewState }}</strong>
            </div>
            <div :class="{ danger: (preview?.conflicts.length ?? 0) > 0 }">
              <span>冲突</span>
              <strong>{{ counts?.conflicts.length ?? previewState }}</strong>
            </div>
          </div>
          <div class="row wrap">
            <button
              class="btn"
              :class="{ 'btn-primary': !preview }"
              :disabled="
                busy !== null ||
                !workspace.configured ||
                !configured ||
                !syncEnabled ||
                scopeChanged
              "
              @click="previewSync"
            >
              {{ busy === "preview" ? "预览中…" : "同步预览" }}
            </button>
            <button
              v-if="preview && !confirmingSync"
              class="btn btn-primary"
              :disabled="
                !preview.canAutoSync ||
                preview.conflicts.length > 0 ||
                busy !== null ||
                !workspace.configured ||
                !configured ||
                !syncEnabled ||
                scopeChanged ||
                (preview?.initialPull && confirmingSync)
              "
              @click="executeSync"
            >
              {{ syncButtonLabel }}
            </button>
            <button
              v-if="busy === 'sync'"
              class="btn"
              :disabled="!executingWorkspaceId"
              @click="cancelSync"
            >
              取消同步
            </button>
          </div>
          <div v-if="confirmingSync" class="sync-confirm-bar">
            <AppIcon name="alert" />
            <span>{{ syncConfirmationText }}</span>
            <button
              class="btn btn-primary"
              :disabled="busy !== null || scopeChanged"
              @click="executeSync"
            >
              {{ preview?.initialPull ? "确认拉取" : "确认执行" }}
            </button>
            <button class="btn" @click="confirmingSync = false">取消</button>
          </div>
        </template>
        <div v-if="lastResult" class="sync-result">
          <strong>{{ lastResult.message }}</strong>
          <span>
            新增 {{ lastResult.added }} · 修改 {{ lastResult.modified }} · 删除
            {{ lastResult.deleted }} · 拉取 {{ lastResult.pulled }} · 推送
            {{ lastResult.pushedFiles }}
          </span>
        </div>
        <div v-if="initialPullRecovery" class="sync-confirm-bar danger sync-recovery" role="alert">
          <span>{{ initialPullRecovery.message }}</span>
          <code>{{ initialPullRecovery.path }}</code>
        </div>
      </section>

      <details
        v-if="workspace.configured && !previewOnOpen"
        class="panel sync-scope"
        aria-labelledby="sync-scope-title"
      >
        <summary id="sync-scope-title">
          本机同步范围 <span v-if="scopeChanged" class="muted">· 有未保存的调整</span>
        </summary>
        <p class="muted small">每台电脑单独保存目录选择。读取权限仍按整个仓库管理。</p>
        <p v-if="loadingScope" class="muted small" role="status">正在读取本机同步范围…</p>
        <template v-else-if="savedScope !== undefined">
          <fieldset class="scope-options" :disabled="busy !== null">
            <legend class="small">同步目录</legend>
            <div class="row wrap">
              <label class="scope-check">
                <input v-model="scopeMode" type="radio" name="sync-folder-scope" value="all" />
                全部目录
              </label>
              <label class="scope-check">
                <input v-model="scopeMode" type="radio" name="sync-folder-scope" value="selected" />
                仅同步选中的目录
              </label>
            </div>

            <template v-if="scopeMode === 'selected'">
              <div class="scope-folders-heading row wrap">
                <span class="small muted">勾选目录会包含其子目录。标准共享附件继续可用。</span>
                <button class="btn" :disabled="!configured || !syncEnabled" @click="previewSync">
                  读取仓库目录
                </button>
              </div>
              <ul v-if="availableFolders.length" class="scope-folders" aria-label="可同步目录">
                <li v-for="folder in availableFolders" :key="folder.path">
                  <label
                    class="scope-check scope-folder"
                    :title="folder.path"
                    :style="{ paddingInlineStart: `${Math.min(folder.depth, 6) * 16 + 8}px` }"
                  >
                    <input
                      type="checkbox"
                      :checked="
                        scopeFolders.includes(folder.path) || Boolean(selectedParent(folder.path))
                      "
                      :disabled="Boolean(selectedParent(folder.path))"
                      @change="toggleScopeFolder(folder.path, $event)"
                    />
                    <span>{{ folder.path }}</span>
                  </label>
                </li>
              </ul>
              <p v-else class="muted small">
                本机暂无目录。连接仓库后可读取远端目录并选择，再执行首次拉取。
              </p>
              <p class="muted small">
                根目录笔记在「全部目录」模式下可用。取消勾选会移除本机已同步的副本，云端文件保留。本机待同步的改动需先处理。
              </p>
            </template>
          </fieldset>
          <div class="row wrap">
            <button
              class="btn btn-primary"
              :disabled="busy !== null || !scopeChanged || draftScope?.length === 0"
              @click="saveFolderScope"
            >
              {{ busy === "scope" ? "正在保存…" : "保存同步范围" }}
            </button>
            <span v-if="scopeChanged" class="muted small">目录选择尚未保存</span>
          </div>
        </template>
        <button
          v-else-if="scopeError"
          class="btn"
          :disabled="busy !== null"
          @click="() => loadFolderScope()"
        >
          重试读取同步范围
        </button>
        <p v-if="scopeError" class="warnings" role="alert">{{ scopeError }}</p>
      </details>

      <section v-if="configured || previewOnOpen" class="panel sync-preview">
        <div class="panel-title-row">
          <h2>同步预览</h2>
          <span v-if="preview" class="muted small">确认后才会更改文件</span>
        </div>
        <p v-if="!preview" class="empty-box muted small" role="status">
          {{
            previewFailed
              ? "检查未完成，请重试。没有向云端提交任何更改。"
              : "点击「同步预览」检查远端变化，确认前不会上传或覆盖笔记。"
          }}
        </p>
        <template v-else>
          <p v-if="previewOnOpen">
            将从远端获取 {{ preview.remoteChanges.length }} 项到
            <code>{{ workspace.root }}</code>，向远端提交
            {{ preview.localChanges.length }} 项。涉及删除
            {{
              [...preview.localChanges, ...preview.remoteChanges].filter(
                (item) => item.kind === "deleted",
              ).length
            }}
            项。
          </p>
          <div class="preview-meta">
            <span>分支 {{ preview.branch }}</span>
            <span v-if="preview.initialPull" class="pill">首次从远端拉取</span>
            <template v-else>
              <span>本地领先 {{ preview.ahead }}</span>
              <span>远端领先 {{ preview.behind }}</span>
            </template>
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

      <details v-if="!previewOnOpen" class="panel sync-config">
        <summary>
          {{ cloudBound ? "仓库管理与连接测试" : "高级 · 手动配置 Gitee 仓库（PAT）" }}
        </summary>
        <template v-if="!cloudBound">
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
            <button class="btn" :disabled="busy !== null || !syncEnabled" @click="testConnection">
              {{ busy === "test" ? "连接中…" : "测试连接" }}
            </button>
            <button class="btn" :disabled="busy !== null" @click="deleteToken">删除 Token</button>
            <button
              v-if="configured"
              class="btn"
              :disabled="busy !== null"
              @click="disconnectRemote"
            >
              断开仓库连接
            </button>
          </div>
        </template>
        <div v-else class="row wrap">
          <RouterLink class="btn" to="/sync?tab=accounts">管理账号与仓库</RouterLink>
          <button class="btn" :disabled="busy !== null || !syncEnabled" @click="testConnection">
            {{ busy === "test" ? "连接中…" : "测试连接" }}
          </button>
        </div>
        <div v-if="remoteInfo" class="remote-info">
          <strong>远端连接：</strong>
          <span>{{ remoteInfo.isEmpty ? "空仓库" : `${remoteInfo.branches.length} 个分支` }}</span>
          <span>默认分支 {{ remoteInfo.defaultBranch ?? form.branch }}</span>
        </div>

        <div class="clone-box">
          <h3>从远端克隆</h3>
          <div class="row wrap">
            <button class="btn" :disabled="busy !== null" @click="pickCloneTarget">
              选择空目录
            </button>
            <code v-if="cloneTarget" class="mono clone-path">{{ cloneTarget }}</code>
            <button
              class="btn btn-primary"
              :disabled="busy !== null || !cloneTarget || !syncEnabled"
              @click="cloneRepository"
            >
              {{ busy === "clone" ? "克隆中…" : "克隆到本地" }}
            </button>
          </div>
        </div>
      </details>

      <details v-if="!previewOnOpen && (configured || history.length)" class="panel sync-history">
        <summary>最近同步记录（{{ history.length }}）</summary>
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
      </details>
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
            }}”？操作前会自动备份本地文件。请核对所选版本和文件路径。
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
.sync-grid.guided {
  display: flex;
  flex-direction: column;
}
.guided .sync-preview {
  order: -1;
}
.sync-page {
  display: flex;
  min-height: 100vh;
  flex-direction: column;
  gap: var(--space-4);
  padding: var(--space-5);
  background: var(--color-bg);
  overflow-y: auto;
}

/* 嵌入「云同步」统一入口时，页面外壳与滚动交给父级。 */
.sync-page.embedded {
  min-height: 0;
  flex: 1;
  padding: 0;
  background: transparent;
  overflow: visible;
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
  grid-template-columns: minmax(0, 1fr);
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

.sync-grid details > summary {
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
}
.sync-grid details[open] > summary {
  margin-bottom: 12px;
}
.sync-information {
  margin-block: 12px;
}
.sync-connection {
  overflow-wrap: anywhere;
}
.sync-source {
  overflow-wrap: anywhere;
  margin-block: 0 14px;
}
.sync-start {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 285px), 1fr));
  gap: 12px;
  margin-bottom: 12px;
}
.sync-start a {
  display: grid;
  gap: 6px;
  padding: 16px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  text-decoration: none;
  color: var(--color-text);
}
.sync-start strong {
  color: var(--color-accent);
}
.sync-start a:hover {
  background: var(--color-accent-soft);
  border-color: var(--color-accent);
}
.sync-start span {
  color: var(--color-text-muted);
  font-size: 13px;
}
.sync-scope,
.sync-preview,
.sync-history {
  grid-column: 1 / -1;
}

.scope-options {
  min-width: 0;
  margin: var(--space-3) 0;
  padding: 0;
  border: 0;
}

.scope-options legend {
  margin-bottom: var(--space-2);
  color: var(--color-text-muted);
}

.scope-check {
  display: inline-flex;
  align-items: flex-start;
  gap: var(--space-2);
}

.scope-check input {
  flex: none;
  accent-color: var(--color-accent);
}

.scope-folders-heading {
  justify-content: space-between;
  margin: var(--space-3) 0 var(--space-2);
}

.scope-folders {
  max-height: 240px;
  margin: 0;
  padding: var(--space-1) 0;
  overflow: auto;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  list-style: none;
}

.scope-folder {
  display: flex;
  padding: 5px var(--space-2);
  overflow-wrap: anywhere;
}

.scope-folder:hover {
  background: var(--color-surface-muted);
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
  font-size: 12px;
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
  font-size: 12px;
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
  font-size: 12px;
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
  font-size: 12px;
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
  font-size: 12px;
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
  font-size: 12px;
}

.sync-confirm-bar span {
  flex: 1;
}

.sync-confirm-bar.danger {
  border-color: var(--color-danger-border);
  background: var(--color-danger-soft);
  color: var(--color-danger);
}

.sync-recovery code {
  min-width: 0;
  overflow-wrap: anywhere;
  user-select: text;
}

.sync-result {
  display: flex;
  flex-direction: column;
  gap: 3px;
  margin-top: var(--space-3);
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-sm);
  background: var(--color-surface-muted);
  font-size: 12px;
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
  font-size: 12px;
}

.warnings {
  margin: 0 0 var(--space-3);
  padding-left: 18px;
  color: var(--color-warning);
  font-size: 12px;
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
  font-size: 12px;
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
  font-size: 12px;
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
  font-size: 12px;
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
  font-size: 12px;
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
  font-size: 12px;
}

.binary-notice {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--color-warning);
  border-radius: var(--radius-sm);
  color: var(--color-warning);
  font-size: 12px;
}

.conflict-columns {
  display: grid;
  gap: var(--space-3);
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.conflict-columns h3 {
  margin: 0 0 4px;
  font-size: 12px;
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
  font-size: 12px;
  white-space: pre-wrap;
  word-break: break-word;
}

.base-version summary {
  cursor: pointer;
  color: var(--color-text-muted);
  font-size: 12px;
}

.base-version pre {
  margin-top: 6px;
}

.merge-editor label {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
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
  font-size: 12px;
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
  font-size: 12px;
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

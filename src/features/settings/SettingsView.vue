<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { normalizeApiError } from "@/services/ipc";
import { useAsyncAction } from "@/services/async-action";
import { backupService } from "@/services/backup.service";
import { noteService } from "@/services/note.service";
import { systemService } from "@/services/system.service";
import { workspaceService } from "@/services/workspace.service";
import {
  useAppStore,
  type EditorAutoPairField,
  type EditorChineseTypingField,
  type EditorDisplayField,
} from "@/stores/app";
import { useToastStore } from "@/stores/toast";
import { useWorkspaceStore } from "@/stores/workspace";
import type {
  BackupCreateResult,
  BackupInspection,
  BackupRestoreResult,
  HealthInfo,
  LegacyPendingItem,
  ThemeMode,
  WorkspaceDeletePreview,
} from "@/types/api";
import AppIcon from "@/components/ui/AppIcon.vue";
import EditorFormatShortcuts from "./EditorFormatShortcuts.vue";
import SoftwareUpdate from "./SoftwareUpdate.vue";
import { WINDOW_ZOOM_DEFAULT, windowZoomLevels } from "./window-zoom";

const app = useAppStore();
const workspace = useWorkspaceStore();
const toast = useToastStore();
const { pending, run } = useAsyncAction();

const health = ref<HealthInfo | null>(null);
const probeError = ref<{ code: string; message: string; retryable: boolean } | null>(null);
const diagnosticsRan = ref(false);
const shortcutInput = ref(app.quickCaptureShortcut);
const shortcutSaving = ref(false);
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
  const output = await backupService.pickOutput();
  if (!output) return;
  backupBusy.value = true;
  try {
    lastBackup.value = await backupService.create(
      output,
      includeGit.value,
      workspace.currentWorkspaceId,
    );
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

async function openDefaultApps() {
  try {
    await systemService.openDefaultApps();
  } catch (error) {
    toast.error(`无法打开系统设置：${normalizeApiError(error).message}`);
  }
}

watch(
  () => app.quickCaptureShortcut,
  (value) => {
    shortcutInput.value = value;
  },
);

async function saveShortcut() {
  if (shortcutSaving.value || app.shortcutSettingsBusy) return;
  const value = shortcutInput.value.trim();
  if (!value) {
    toast.error("快捷键不能为空");
    return;
  }
  shortcutSaving.value = true;
  try {
    await app.setQuickCaptureShortcut(value);
  } finally {
    shortcutSaving.value = false;
  }
}

async function quitApp() {
  try {
    await systemService.requestQuit();
  } catch (error) {
    toast.error(`退出失败：${normalizeApiError(error).message}`);
  }
}

const themes: Array<{ value: ThemeMode; label: string }> = [
  { value: "light", label: "浅色" },
  { value: "dark", label: "深色" },
  { value: "system", label: "跟随系统" },
];

const fontSizes = [12, 13, 14, 15, 16, 17, 18, 20, 22, 24];
const zoomLevels = computed(() =>
  [...new Set([...windowZoomLevels, app.windowZoom])].sort((a, b) => a - b),
);
const zoomSelection = computed({
  get: () => app.windowZoom,
  set: (percent) => void app.setWindowZoom(percent),
});

function changeFontSize(event: Event) {
  const size = Number((event.target as HTMLSelectElement).value);
  if (Number.isFinite(size)) void app.setEditorFontSize(size);
}

async function changeEditorAutoPair(field: EditorAutoPairField, event: Event) {
  const checkbox = event.currentTarget as HTMLInputElement;
  await app.setEditorAutoPair(field, checkbox.checked);
  checkbox.checked = app[field];
}

async function changeChineseTyping(field: EditorChineseTypingField, event: Event) {
  const checkbox = event.currentTarget as HTMLInputElement;
  await app.setEditorChineseTyping(field, checkbox.checked);
  checkbox.checked = app[field];
}

async function changeEditorDisplay(field: EditorDisplayField, event: Event) {
  const checkbox = event.currentTarget as HTMLInputElement;
  await app.setEditorDisplay(field, checkbox.checked);
  checkbox.checked = app[field];
}

const sections: Array<{ id: string; label: string }> = [
  { id: "appearance", label: "外观" },
  { id: "editor", label: "编辑器" },
  { id: "workspace", label: "工作区" },
  { id: "workspaces", label: "工作区管理" },
  { id: "backup", label: "备份与恢复" },
  { id: "file-association", label: "文件关联" },
  { id: "quick-capture", label: "快速记录与托盘" },
  { id: "software-update", label: "软件更新" },
  { id: "about", label: "关于" },
];

function scrollToSection(id: string) {
  document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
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

async function runDiagnostics() {
  await run(async () => {
    health.value = await systemService.healthCheck();
    try {
      await noteService.read("__m1_diagnostics_probe__/missing.md");
      probeError.value = null;
    } catch (error) {
      const apiError = error as { code?: string; message?: string; retryable?: boolean };
      probeError.value = {
        code: apiError.code ?? "UNKNOWN",
        message: apiError.message ?? String(error),
        retryable: apiError.retryable === true,
      };
    }
    diagnosticsRan.value = true;
  });
}

onMounted(() => {
  void loadLegacyPending();
});
</script>

<template>
  <div class="settings-page">
    <header class="settings-header">
      <h1>设置</h1>
      <RouterLink class="btn" to="/">返回主窗口</RouterLink>
    </header>

    <nav class="settings-nav" aria-label="设置分区">
      <button
        v-for="item in sections"
        :key="item.id"
        type="button"
        class="settings-nav-item"
        @click="scrollToSection(item.id)"
      >
        {{ item.label }}
      </button>
    </nav>

    <section id="appearance" class="panel">
      <h2>外观</h2>
      <div class="theme-options">
        <button
          v-for="option in themes"
          :key="option.value"
          class="theme-option"
          :class="{ active: app.theme === option.value }"
          @click="app.setTheme(option.value)"
        >
          <span class="theme-swatch" :data-theme-preview="option.value" />
          <span>{{ option.label }}</span>
        </button>
      </div>
      <label class="inline-setting">
        <span>编辑器字号</span>
        <select :value="app.editorFontSize" @change="changeFontSize">
          <option v-for="size in fontSizes" :key="size" :value="size">{{ size }} px</option>
        </select>
      </label>
      <div class="inline-setting window-zoom-setting">
        <label for="window-zoom">界面缩放</label>
        <select
          id="window-zoom"
          v-model="zoomSelection"
          :disabled="!app.initialized || app.windowZoomBusy"
        >
          <option v-for="percent in zoomLevels" :key="percent" :value="percent">
            {{ percent }}%
          </option>
        </select>
        <button
          class="btn"
          type="button"
          :disabled="
            !app.initialized || app.windowZoomBusy || app.windowZoom === WINDOW_ZOOM_DEFAULT
          "
          @click="app.setWindowZoom(WINDOW_ZOOM_DEFAULT)"
        >
          恢复 100%
        </button>
      </div>
    </section>

    <section id="editor" class="panel">
      <h2>编辑器</h2>
      <div class="editor-options">
        <label class="inline-setting">
          <input
            type="checkbox"
            :checked="app.editorAutoPairBrackets"
            :disabled="!app.initialized || app.editorAutoPairBusy"
            @change="changeEditorAutoPair('editorAutoPairBrackets', $event)"
          />
          自动配对括号和引号
        </label>
        <label class="inline-setting">
          <input
            type="checkbox"
            :checked="app.editorAutoPairMarkdown"
            :disabled="!app.initialized || app.editorAutoPairBusy"
            aria-describedby="editor-markdown-pair-help"
            @change="changeEditorAutoPair('editorAutoPairMarkdown', $event)"
          />
          自动配对 Markdown 标记
        </label>
        <p id="editor-markdown-pair-help" class="muted editor-pair-help">
          在行内模式输入 Markdown 标记时配对，或用标记包裹选中的内容。
        </p>
        <label class="inline-setting">
          <input
            type="checkbox"
            :checked="app.editorCodeLineNumbers"
            :disabled="!app.initialized || app.editorDisplayBusy.editorCodeLineNumbers"
            @change="changeEditorDisplay('editorCodeLineNumbers', $event)"
          />
          显示代码块行号
        </label>
        <label class="inline-setting">
          <input
            type="checkbox"
            :checked="app.editorCodeWrapLongLines"
            :disabled="!app.initialized || app.editorDisplayBusy.editorCodeWrapLongLines"
            @change="changeEditorDisplay('editorCodeWrapLongLines', $event)"
          />
          代码块长行自动换行
        </label>
        <label class="inline-setting">
          <input
            type="checkbox"
            :checked="app.editorHeadingNumbering"
            :disabled="!app.initialized || app.editorDisplayBusy.editorHeadingNumbering"
            @change="changeEditorDisplay('editorHeadingNumbering', $event)"
          />
          显示标题层级编号
        </label>
      </div>
      <fieldset class="editor-chinese-typing">
        <legend>中文输入</legend>
        <label class="inline-setting">
          <input
            type="checkbox"
            :checked="app.editorChineseTypingSpacing"
            :disabled="!app.initialized || app.editorChineseTypingBusy"
            aria-describedby="editor-chinese-typing-help"
            @change="changeChineseTyping('editorChineseTypingSpacing', $event)"
          />
          输入时添加中英文空格
        </label>
        <label class="inline-setting">
          <input
            type="checkbox"
            :checked="app.editorChineseTypingCornerQuotes"
            :disabled="!app.initialized || app.editorChineseTypingBusy"
            aria-describedby="editor-chinese-typing-help"
            @change="changeChineseTyping('editorChineseTypingCornerQuotes', $event)"
          />
          输入时转换直角引号
        </label>
        <p id="editor-chinese-typing-help" class="muted editor-pair-help">
          仅处理行内正文的新输入，例如「用 QuickNote 写第 2 篇」和「『引号』」。
        </p>
      </fieldset>
      <EditorFormatShortcuts />
    </section>

    <section id="workspace" class="panel">
      <h2>工作区</h2>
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
        <button class="btn btn-primary" :disabled="pending" @click="chooseRoot">
          选择笔记根目录
        </button>
        <button class="btn" :disabled="!workspace.configured" @click="refreshWorkspace">
          重新扫描
        </button>
      </div>
      <ul v-if="workspace.scan?.warnings.length" class="warnings">
        <li v-for="warning in workspace.scan.warnings" :key="warning">{{ warning }}</li>
      </ul>
    </section>

    <section id="workspaces" class="panel">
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

    <section v-if="legacyPending.length > 0" class="panel">
      <h2>旧版数据待处理</h2>
      <p class="muted small">无法确认归属，请认领或忽略。</p>
      <ul class="workspace-list">
        <li v-for="item in legacyPending" :key="item.pathHash" class="workspace-item">
          <div class="workspace-item-main">
            <strong class="mono">{{ item.path || item.pathHash }}</strong>
            <span class="badge warn">待确认</span>
            <span class="muted small">类型：{{ item.kinds.join("、") }}</span>
            <span class="muted small"> {{ item.entryCount }} 个条目 / {{ item.bytes }} 字节 </span>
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

    <section id="backup" class="panel">
      <h2>备份与恢复</h2>
      <div class="row wrap">
        <label class="checkbox">
          <input v-model="includeGit" type="checkbox" />
          包含 Git 历史
        </label>
        <button class="btn btn-primary" :disabled="backupBusy" @click="createBackup">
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
          {{ lastRestore.entries }} 个（Git 历史：{{ lastRestore.gitRestored ? "已恢复" : "无" }}）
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
          <button class="btn btn-ghost" :disabled="backupBusy" @click="cancelRestore">取消</button>
        </div>
      </div>
      <button v-if="lastRestore" class="btn" :disabled="backupBusy" @click="registerRestored">
        将恢复目录注册为新工作区
      </button>
    </section>

    <section id="file-association" class="panel">
      <h2>Windows 文件关联</h2>
      <div class="row wrap">
        <button class="btn" @click="openDefaultApps">打开系统默认应用设置</button>
      </div>
    </section>

    <section id="quick-capture" class="panel">
      <h2>快速记录与托盘</h2>
      <dl class="kv">
        <dt>当前快捷键</dt>
        <dd class="mono">{{ app.quickCaptureShortcut }}</dd>
        <dt>窗口关闭行为</dt>
        <dd>主窗口关闭按钮将隐藏到系统托盘，不退出程序</dd>
        <dt>彻底退出</dt>
        <dd>托盘菜单“退出 QuickNote”或下方退出按钮，退出前会保存所有窗口</dd>
      </dl>
      <div class="row wrap">
        <input
          v-model="shortcutInput"
          class="shortcut-input mono"
          type="text"
          spellcheck="false"
          placeholder="例如 Ctrl+Shift+N"
          aria-label="快速记录全局快捷键"
          @keydown.enter.prevent="saveShortcut"
        />
        <button
          class="btn btn-primary"
          :disabled="shortcutSaving || app.shortcutSettingsBusy"
          @click="saveShortcut"
        >
          {{ shortcutSaving ? "注册中…" : "保存快捷键" }}
        </button>
      </div>
      <div class="row wrap danger-zone">
        <button class="btn btn-danger" type="button" @click="quitApp">退出 QuickNote</button>
      </div>
    </section>

    <section id="software-update" class="panel">
      <h2>软件更新</h2>
      <SoftwareUpdate :current-version="app.version" />
    </section>

    <details class="panel dev-panel">
      <summary>开发者诊断</summary>
      <div class="row wrap">
        <button class="btn" :disabled="pending" @click="runDiagnostics">
          {{ pending ? "执行中…" : "运行前后端自检" }}
        </button>
      </div>

      <div v-if="diagnosticsRan" class="diagnostics">
        <h3>Rust 健康信息</h3>
        <pre>{{ JSON.stringify(health, null, 2) }}</pre>
        <h3>错误 DTO 探测</h3>
        <pre>{{ JSON.stringify(probeError, null, 2) }}</pre>
      </div>
    </details>

    <section id="about" class="panel">
      <h2>关于</h2>
      <dl class="kv">
        <dt>版本</dt>
        <dd>v{{ app.version }}</dd>
        <dt>编辑器内核</dt>
        <dd>CodeMirror 6（行内渲染 + 源码模式）</dd>
        <dt>数据原则</dt>
        <dd>Markdown 源码是唯一权威来源</dd>
      </dl>
      <RouterLink class="inline-link" to="/sync">
        <AppIcon name="sync" />
        打开云同步
      </RouterLink>
      <RouterLink class="inline-link" to="/quick-capture">
        <AppIcon name="capture" />
        快速记录窗口
      </RouterLink>
    </section>
  </div>
</template>

<style scoped>
.settings-page {
  display: flex;
  height: 100vh;
  min-height: 0;
  flex-direction: column;
  gap: var(--space-5);
  padding: var(--space-5) max(var(--space-5), calc((100vw - 1040px) / 2)) var(--space-6);
  background: var(--color-bg);
  overflow-y: auto;
  overscroll-behavior: contain;
}

.settings-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-4);
}

.settings-header h1 {
  margin: 0;
  font-size: 26px;
  font-weight: 700;
}

.settings-header p {
  margin: 0;
}

.settings-nav {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.settings-nav-item {
  padding: 6px 12px;
  border: 1px solid var(--color-border);
  border-radius: 999px;
  background: var(--color-surface);
  color: var(--color-text-muted);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.settings-nav-item:hover {
  border-color: var(--color-accent);
  color: var(--color-accent);
}

.panel {
  padding: var(--space-5) var(--space-5);
  scroll-margin-top: var(--space-4);
}

.panel h2 {
  margin: 0 0 var(--space-3);
  font-size: 16px;
  font-weight: 650;
}

.inline-setting {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  color: var(--color-text-muted);
  font-size: 13px;
}

.window-zoom-setting {
  flex-wrap: wrap;
  margin-top: var(--space-2);
}

.editor-options {
  display: grid;
  justify-items: start;
  gap: var(--space-2);
  margin-top: var(--space-3);
}

.editor-pair-help {
  margin: 0;
  font-size: 13px;
}

.editor-chinese-typing {
  display: grid;
  min-inline-size: 0;
  gap: var(--space-2);
  margin: var(--space-4) 0 0;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  padding: var(--space-3);
}

.editor-chinese-typing legend {
  padding: 0 var(--space-1);
  font-weight: 600;
}

.inline-setting select {
  min-height: 32px;
  padding: 5px 9px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface);
  color: var(--color-text);
  font-size: 13px;
}

.dev-panel summary {
  color: var(--color-text-muted);
  font-size: 13px;
  font-weight: 650;
  cursor: pointer;
}

.dev-panel[open] summary {
  margin-bottom: var(--space-3);
}

.theme-options {
  display: flex;
  gap: var(--space-3);
  flex-wrap: wrap;
  margin-bottom: var(--space-3);
}

.theme-option {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 14px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-surface);
  color: var(--color-text);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
}

.theme-option.active {
  border-color: var(--color-accent);
  box-shadow: 0 0 0 2px var(--color-accent-soft);
}

.theme-swatch {
  width: 16px;
  height: 16px;
  border: 1px solid var(--color-border);
  border-radius: 50%;
  background: #ffffff;
}

.theme-swatch[data-theme-preview="dark"] {
  background: #14171c;
}

.theme-swatch[data-theme-preview="system"] {
  background: linear-gradient(135deg, #ffffff 50%, #14171c 50%);
}

.shortcut-input {
  width: 190px;
  min-height: 32px;
  padding: 6px 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface);
  color: var(--color-text);
  font-size: 13px;
}

.shortcut-input:focus {
  border-color: var(--color-accent);
  outline: 2px solid var(--color-accent-soft);
}

.danger-zone {
  margin-top: var(--space-4);
  padding-top: var(--space-3);
  border-top: 1px dashed var(--color-border);
}

.kv {
  display: grid;
  grid-template-columns: 120px 1fr;
  gap: 10px var(--space-4);
  margin: 0 0 var(--space-4);
  font-size: 13px;
  line-height: 1.6;
}

.confirm-box {
  margin: var(--space-3) 0;
  padding: var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-surface-muted);
}

.confirm-box h3 {
  margin: 0 0 var(--space-2);
  font-size: 13px;
}

.kv dt {
  color: var(--color-text-muted);
}

.kv dd {
  margin: 0;
  overflow-wrap: anywhere;
}

.warnings {
  margin: var(--space-3) 0 0;
  padding-left: 18px;
  color: var(--color-warning);
  font-size: 12px;
}

.diagnostics {
  margin-top: var(--space-4);
}

.diagnostics h3 {
  margin: 0 0 6px;
  font-size: 13px;
}

.diagnostics pre {
  max-height: 220px;
  margin: 0 0 var(--space-4);
  padding: var(--space-3);
  overflow: auto;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface-muted);
  font-family: var(--font-mono);
  font-size: 12px;
}

.inline-link {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-top: var(--space-2);
  color: var(--color-accent);
  font-size: 13px;
  font-weight: 500;
  text-decoration: none;
}

.inline-link :deep(svg) {
  width: 14px;
  height: 14px;
}

.small {
  font-size: 12px;
}

.workspace-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  margin: var(--space-3) 0 0;
  padding: 0;
  list-style: none;
}

.workspace-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-surface);
}

.workspace-item-main {
  display: flex;
  min-width: 0;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
}

.workspace-item-root {
  overflow: hidden;
  color: var(--color-text-muted);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.badge.warn {
  border-color: var(--color-warning);
  color: var(--color-warning);
}

.danger-confirm {
  margin-top: var(--space-3);
  padding: var(--space-3);
  border: 1px solid var(--color-danger-border);
  border-radius: var(--radius-md);
  background: var(--color-danger-soft);
}

.danger-confirm p {
  margin: 0 0 6px;
}

.checkbox {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--color-text-muted);
  font-size: 13px;
}
</style>

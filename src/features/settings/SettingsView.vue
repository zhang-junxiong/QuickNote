<script setup lang="ts">
import { ref, watch } from "vue";
import { normalizeApiError } from "@/services/ipc";
import { useAsyncAction } from "@/services/async-action";
import { noteService } from "@/services/note.service";
import { systemService } from "@/services/system.service";
import { useAppStore } from "@/stores/app";
import { useToastStore } from "@/stores/toast";
import { useWorkspaceStore } from "@/stores/workspace";
import type { HealthInfo, ThemeMode } from "@/types/api";
import AppIcon from "@/components/ui/AppIcon.vue";

const app = useAppStore();
const workspace = useWorkspaceStore();
const toast = useToastStore();
const { pending, run } = useAsyncAction();

const health = ref<HealthInfo | null>(null);
const probeError = ref<{ code: string; message: string; retryable: boolean } | null>(null);
const diagnosticsRan = ref(false);
const shortcutInput = ref(app.quickCaptureShortcut);
const shortcutSaving = ref(false);

watch(
  () => app.quickCaptureShortcut,
  (value) => {
    shortcutInput.value = value;
  },
);

async function saveShortcut() {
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

async function chooseRoot() {
  const selected = await workspace.chooseRoot();
  if (!selected && workspace.error) toast.error(workspace.error.message);
}

async function refreshWorkspace() {
  await workspace.refreshAll();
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
</script>

<template>
  <div class="settings-page">
    <header class="settings-header">
      <div>
        <h1>设置</h1>
        <p class="muted">M5 已提供 Gitee 私有仓库手动双向同步、冲突处理与同步历史。</p>
      </div>
      <RouterLink class="btn" to="/">返回主窗口</RouterLink>
    </header>

    <section class="panel">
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
      <p class="muted small">编辑器字号：{{ app.editorFontSize }}px（后续设置项）</p>
    </section>

    <section class="panel">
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
      <p class="muted small">
        切换工作区前会展示目录内容并要求确认；QuickNote 不会自动覆盖、移动或迁移已有文件。
      </p>
    </section>

    <section class="panel">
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
        <button class="btn btn-primary" :disabled="shortcutSaving" @click="saveShortcut">
          {{ shortcutSaving ? "注册中…" : "保存快捷键" }}
        </button>
        <span class="muted small"
          >支持 Ctrl / Alt / Super（Win）组合；被占用时会提示并保留旧快捷键。</span
        >
      </div>
      <div class="row wrap danger-zone">
        <button class="btn btn-danger" type="button" @click="quitApp">退出 QuickNote</button>
        <span class="muted small">退出前会先保存所有窗口；任一窗口保存失败将取消退出。</span>
      </div>
    </section>

    <section class="panel">
      <h2>诊断</h2>
      <div class="row wrap">
        <button class="btn" :disabled="pending" @click="runDiagnostics">
          {{ pending ? "执行中…" : "运行前后端自检" }}
        </button>
        <span class="muted small"
          >调用 system_health_check，并读取一个不存在的笔记验证错误 DTO。</span
        >
      </div>

      <div v-if="diagnosticsRan" class="diagnostics">
        <h3>Rust 健康信息</h3>
        <pre>{{ JSON.stringify(health, null, 2) }}</pre>
        <h3>错误 DTO 探测</h3>
        <pre>{{ JSON.stringify(probeError, null, 2) }}</pre>
      </div>
    </section>

    <section class="panel">
      <h2>关于</h2>
      <dl class="kv">
        <dt>版本</dt>
        <dd>v{{ app.version }}</dd>
        <dt>编辑器内核</dt>
        <dd>CodeMirror 6（行内渲染 + 源码模式）</dd>
        <dt>数据原则</dt>
        <dd>Markdown 源码是唯一权威来源</dd>
      </dl>
      <p class="muted small">
        M5 范围：Gitee 配置与 Token 安全存储、手动同步预览/执行、冲突处理、同步历史。 本地 Markdown
        始终是正文唯一权威来源。
      </p>
      <RouterLink class="inline-link" to="/sync">
        <AppIcon name="sync" />
        打开同步中心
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
  min-height: 100vh;
  flex-direction: column;
  gap: var(--space-4);
  padding: var(--space-5);
  background: var(--color-bg);
  overflow-y: auto;
}

.settings-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-4);
}

.settings-header h1 {
  margin: 0 0 4px;
  font-size: 22px;
}

.settings-header p {
  margin: 0;
}

.panel {
  padding: var(--space-4) var(--space-5);
}

.panel h2 {
  margin: 0 0 var(--space-3);
  font-size: 15px;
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
  padding: 8px 14px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-surface);
  color: var(--color-text);
  font: inherit;
  font-size: 12px;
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
  padding: 6px 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface);
  color: var(--color-text);
  font-size: 12px;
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
  gap: 8px var(--space-4);
  margin: 0 0 var(--space-4);
  font-size: 12px;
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
  font-size: 11px;
}

.diagnostics {
  margin-top: var(--space-4);
}

.diagnostics h3 {
  margin: 0 0 6px;
  font-size: 12px;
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
  font-size: 11px;
}

.inline-link {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-top: var(--space-2);
  color: var(--color-accent);
  font-size: 12px;
  text-decoration: none;
}

.inline-link :deep(svg) {
  width: 14px;
  height: 14px;
}

.small {
  font-size: 11px;
}
</style>

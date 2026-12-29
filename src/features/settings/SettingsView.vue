<script setup lang="ts">
import { computed, nextTick, onMounted, onBeforeUnmount, ref, watch } from "vue";
import { searchSettings, type SettingHit } from "./settings-search";
import { useRoute, useRouter } from "vue-router";
import { normalizeApiError } from "@/services/ipc";
import { useAsyncAction } from "@/services/async-action";
import { noteService } from "@/services/note.service";
import { systemService } from "@/services/system.service";
import {
  useAppStore,
  type EditorAutoPairField,
  type EditorChineseTypingField,
  type EditorDisplayField,
} from "@/stores/app";
import { useWorkspaceStore } from "@/stores/workspace";
import { useNoteSessionStore } from "@/stores/note-session";
import {
  chooseResumeMode,
  readResumeMode,
  saveSessionTabs,
  type ResumeMode,
} from "@/features/notes/workspace-resume";
import { useToastStore } from "@/stores/toast";
import type { HealthInfo, ThemeMode } from "@/types/api";
import EditorFormatShortcuts from "./EditorFormatShortcuts.vue";
import SoftwareUpdate from "./SoftwareUpdate.vue";
import { WINDOW_ZOOM_DEFAULT, windowZoomLevels } from "./window-zoom";

const app = useAppStore();
const portable = import.meta.env.VITE_QUICKNOTE_PORTABLE === "1";
const toast = useToastStore();
const workspace = useWorkspaceStore();
const session = useNoteSessionStore();
const resumeMode = ref<ResumeMode>("off");
watch(
  () => workspace.currentWorkspaceId,
  (id) => {
    resumeMode.value = id ? readResumeMode(id) : "off";
  },
  { immediate: true },
);
function changeResumeMode(event: Event) {
  const input = event.currentTarget as HTMLSelectElement;
  const mode = input.value as ResumeMode;
  const id = workspace.currentWorkspaceId;
  if (!id || !chooseResumeMode(id, mode)) {
    input.value = resumeMode.value;
    toast.error("无法保存启动偏好");
    return;
  }
  resumeMode.value = mode;
  saveSessionTabs(id, session.savedTabEntries(id));
}
const { pending, run } = useAsyncAction();

const health = ref<HealthInfo | null>(null);
const probeError = ref<{ code: string; message: string; retryable: boolean } | null>(null);
const diagnosticsRan = ref(false);
const shortcutInput = ref(app.quickCaptureShortcut);
const shortcutSaving = ref(false);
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

const sections = [
  { id: "appearance", label: "外观", description: "主题、字号与界面缩放" },
  { id: "editor", label: "编辑器", description: "输入、显示与格式快捷键" },
  { id: "quick-capture", label: "快速记录与托盘", description: "全局快捷键与窗口行为" },
  { id: "file-association", label: "Windows 文件关联", description: "默认 Markdown 应用" },
  { id: "updates", label: "更新与关于", description: "版本、更新与诊断" },
];
const route = useRoute();
const router = useRouter();
const content = ref<HTMLElement | null>(null);
const activeSection = computed(() => {
  const requested = route.query.section ?? route.hash.slice(1);
  if (requested === "software-update" || requested === "about") return "updates";
  return sections.some((section) => section.id === requested) ? requested : "appearance";
});
const filterText = ref("");
const settingsField = ref<HTMLInputElement>();
const matches = computed(() => searchSettings(filterText.value, !!workspace.currentWorkspaceId));
function focusSearch(e: KeyboardEvent) {
  if (
    e.isComposing ||
    e.defaultPrevented ||
    e.key.toLowerCase() !== "f" ||
    !(e.ctrlKey || e.metaKey) ||
    e.shiftKey ||
    e.altKey ||
    document.querySelector('[role="dialog"][aria-modal="true"]')
  )
    return;
  e.preventDefault();
  settingsField.value?.select();
}
onMounted(() => window.addEventListener("keydown", focusSearch));
onBeforeUnmount(() => window.removeEventListener("keydown", focusSearch));
async function revealSetting(hit: SettingHit | undefined) {
  if (!hit) return;
  filterText.value = "";
  if (hit.section === "workspace") {
    await router.push(hit.selector);
    return;
  }
  await router.replace({ query: { ...route.query, section: hit.section }, hash: "" });
  await nextTick();
  const group = content.value?.querySelector<HTMLElement>(hit.selector);
  if (!group) return;
  if (group instanceof HTMLDetailsElement) group.open = true;
  const control = group.matches("button,select,input")
    ? group
    : group.querySelector<HTMLElement>("input,button,select,summary");
  group.scrollIntoView?.({ block: "center" });
  if (!control) group.tabIndex = -1;
  (control ?? group).focus({ preventScroll: true });
  (group.closest(".inline-setting") ?? group).animate?.(
    [{ backgroundColor: "var(--color-accent-soft)" }, { backgroundColor: "transparent" }],
    { duration: 1300 },
  );
}
function selectSection(id: string) {
  filterText.value = "";
  void router.replace({ query: { ...route.query, section: id }, hash: "" });
  if (content.value) content.value.scrollTop = 0;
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
      <h1>设置</h1>
      <RouterLink class="btn" to="/">返回主窗口</RouterLink>
    </header>

    <div class="settings-body">
      <aside class="settings-sidebar">
        <input
          ref="settingsField"
          v-model="filterText"
          type="search"
          class="settings-search"
          aria-label="搜索设置"
          placeholder="搜索设置   Ctrl+F"
          @keydown.esc="filterText = ''"
          @keydown.enter.prevent="!$event.isComposing && revealSetting(matches[0])"
        />
        <nav class="settings-nav" aria-label="设置分类">
          <button
            v-for="item in sections"
            :key="item.id"
            type="button"
            class="settings-nav-item"
            :aria-current="activeSection === item.id ? 'page' : undefined"
            :aria-controls="item.id"
            @click="selectSection(item.id)"
          >
            <span>{{ item.label }}</span><small>{{ item.description }}</small>
          </button>
          <RouterLink class="settings-nav-item" to="/workspaces">
            <span>工作区管理与备份</span><small>目录、备份与恢复</small>
          </RouterLink>
        </nav>
      </aside>
      <div ref="content" class="settings-content" :class="{ searching: filterText.trim() }">
        <section v-if="filterText.trim()" class="panel settings-results">
          <h2 role="status">
            {{ matches.length ? "找到 " + matches.length + " 项设置" : "没有匹配的设置" }}
          </h2>
          <button
            v-for="hit in matches"
            :key="hit.selector"
            type="button"
            @click="revealSetting(hit)"
          >
            <span>{{ hit.label }}</span>
            <small>{{ sections.find((s) => s.id === hit.section)?.label ?? "工作区与数据" }}</small>
          </button>
        </section>
        <section v-show="activeSection === 'appearance'" id="appearance" class="panel">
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
            <select id="editor-size" :value="app.editorFontSize" @change="changeFontSize">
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
          <label v-if="workspace.currentWorkspaceId" class="inline-setting">
            <span>启动时打开</span>
            <select id="session-resume" :value="resumeMode" @change="changeResumeMode">
              <option value="off">不恢复笔记</option>
              <option value="last">上次打开的笔记</option>
              <option value="tabs">上次的全部标签和位置</option>
            </select>
          </label>
          <p v-if="workspace.currentWorkspaceId" class="muted">
            仅在本机为当前工作区记住最近一次布局，最多 48 个标签。直接打开文件时优先显示该文件。
          </p>
        </section>

        <section v-show="activeSection === 'editor'" id="editor" class="panel">
          <h2>编辑器</h2>
          <fieldset id="editor-pairs" class="setting-group">
            <legend>自动配对</legend>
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
            </div>
          </fieldset>
          <fieldset class="setting-group">
            <legend>内容显示</legend>
            <div class="editor-options">
              <label class="inline-setting">
                <input
                  type="checkbox"
                  id="code-numbers"
                  :checked="app.editorCodeLineNumbers"
                  :disabled="!app.initialized || app.editorDisplayBusy.editorCodeLineNumbers"
                  @change="changeEditorDisplay('editorCodeLineNumbers', $event)"
                />
                显示代码块行号
              </label>
              <label class="inline-setting">
                <input
                  type="checkbox"
                  id="code-wrap"
                  :checked="app.editorCodeWrapLongLines"
                  :disabled="!app.initialized || app.editorDisplayBusy.editorCodeWrapLongLines"
                  @change="changeEditorDisplay('editorCodeWrapLongLines', $event)"
                />
                代码块长行自动换行
              </label>
              <label class="inline-setting">
                <input
                  type="checkbox"
                  id="heading-numbers"
                  :checked="app.editorHeadingNumbering"
                  :disabled="!app.initialized || app.editorDisplayBusy.editorHeadingNumbering"
                  @change="changeEditorDisplay('editorHeadingNumbering', $event)"
                />
                显示标题层级编号
              </label>
            </div>
          </fieldset>
          <fieldset class="editor-chinese-typing">
            <legend>中文输入</legend>
            <label class="inline-setting">
              <input
                type="checkbox"
                id="chinese-spaces"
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
                id="corner-quotes"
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

        <section v-show="activeSection === 'file-association'" id="file-association" class="panel">
          <h2>Windows 文件关联</h2>
          <p v-if="portable" class="muted">
            免安装版不注册系统文件关联。可用窗口内的 Ctrl+O 打开 Markdown 文件。
          </p>
          <div v-else class="row wrap">
            <button class="btn" @click="openDefaultApps">打开系统默认应用设置</button>
          </div>
        </section>

        <section v-show="activeSection === 'quick-capture'" id="quick-capture" class="panel">
          <h2>快速记录与托盘</h2>
          <dl class="kv">
            <dt>当前快捷键</dt>
            <dd class="mono">{{ app.quickCaptureShortcut }}</dd>
            <dt>窗口关闭行为</dt>
            <dd>主窗口关闭按钮将隐藏到系统托盘，不退出程序</dd>
            <dt>彻底退出</dt>
            <dd>在系统托盘右键选择“退出 QuickNote”，退出前会保存所有窗口</dd>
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
        </section>

        <div v-show="activeSection === 'updates'" id="updates" class="updates-group">
          <section id="software-update" class="panel">
            <h2>软件更新</h2>
            <template v-if="portable">
              <strong>免安装版 v{{ app.version }}</strong>
              <p class="muted">
                请手动下载新版 ZIP，退出应用后解压到新目录。配置保存在本机，笔记仍在所选文件夹。
              </p>
            </template>
            <SoftwareUpdate v-else :current-version="app.version" />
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
          </section>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.settings-page {
  display: flex;
  flex-direction: column;
  height: 100vh;
  min-height: 0;
  gap: var(--space-5);
  padding: var(--space-5) max(var(--space-5), calc((100vw - 1160px) / 2));
  background: var(--color-bg);
}
.settings-body {
  display: grid;
  grid-template-columns: 210px minmax(0, 1fr);
  gap: var(--space-5);
  flex: 1;
  min-height: 0;
}
.settings-sidebar {
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
}
.settings-search {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  margin: 0 0 10px;
  padding: 9px 10px;
  color: var(--color-text);
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
}
.settings-search:focus {
  border-color: var(--color-accent);
  outline: 2px solid var(--color-accent);
  outline-offset: -2px;
}
.settings-content.searching > :not(.settings-results) {
  display: none !important;
}
.settings-results button {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  width: 100%;
  text-align: left;
  padding: 12px 8px;
  background: transparent;
  color: inherit;
  font: inherit;
  border: 0;
  border-bottom: 1px solid var(--color-border);
  cursor: pointer;
}
.settings-results button:hover,
.settings-results button:focus-visible {
  background: var(--color-accent-soft);
}
.settings-results button span {
  font-weight: 500;
}
.settings-results small {
  color: var(--color-text-muted);
  font-size: 12px;
}
.settings-nav {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.settings-nav-item {
  display: block;
  text-align: left;
  text-decoration: none;
  padding: 11px 12px;
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--color-text);
  cursor: pointer;
  font: inherit;
}
.settings-nav-item span {
  display: block;
  font-size: 14px;
  font-weight: 600;
}
.settings-nav-item small {
  display: block;
  margin-top: 5px;
  font-size: 12px;
  color: var(--color-text-muted);
}
.settings-nav-item:hover {
  background: var(--color-surface);
}
.settings-nav-item:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: -2px;
}
.settings-nav-item[aria-current="page"] {
  background: var(--color-accent-soft);
  box-shadow: inset 3px 0 var(--color-accent);
  color: var(--color-accent);
}
.settings-content {
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 2px 2px var(--space-2);
}
.updates-group {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}
.settings-content .panel {
  min-width: 0;
}
.settings-content fieldset {
  min-inline-size: 0;
}
.setting-group,
.editor-chinese-typing {
  margin: var(--space-3) 0 0;
  padding: var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
}
.settings-content legend {
  padding: 0;
  font-weight: 600;
}
@media (max-width: 680px) {
  .settings-page {
    padding: var(--space-3);
    gap: var(--space-3);
  }
  .settings-body {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: auto minmax(0, 1fr);
    gap: var(--space-3);
  }
  .settings-sidebar {
    max-height: 42vh;
  }
  .settings-nav {
    flex-direction: row;
    flex-wrap: wrap;
    gap: 4px;
  }
  .settings-nav-item {
    padding: 6px 8px;
    border-radius: var(--radius-sm);
  }
  .settings-nav-item span {
    font-size: 13px;
  }
  .settings-nav-item small {
    display: none;
  }
  .settings-content .panel {
    padding: var(--space-3);
  }
  .settings-content .kv {
    grid-template-columns: 90px minmax(0, 1fr);
    gap: 8px;
  }
  .settings-results button {
    flex-wrap: wrap;
    gap: var(--space-1) var(--space-2);
  }
}

.settings-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
}

.settings-header h1 {
  margin: 0;
  font-size: clamp(22px, 4vw, 26px);
  font-weight: 700;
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
  min-height: 24px;
  color: var(--color-text);
  font-size: 14px;
}

.inline-setting input[type="checkbox"] {
  margin: 0;
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  accent-color: var(--color-accent);
}

#appearance .inline-setting {
  flex-wrap: wrap;
  margin-top: var(--space-3);
}

#appearance .inline-setting > :first-child {
  min-width: 5em;
}

.editor-options,
.editor-chinese-typing {
  display: grid;
  justify-items: start;
  gap: var(--space-1);
}

#appearance > .muted,
.editor-pair-help {
  margin: var(--space-1) 0 0;
  font-size: 13px;
  line-height: 1.6;
}

.editor-pair-help {
  margin-inline-start: calc(16px + var(--space-2));
}

.inline-setting select {
  max-width: 100%;
  min-height: 32px;
  padding: 5px 9px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface);
  color: var(--color-text);
  font-size: 13px;
}

.inline-setting select:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 1px;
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

.kv {
  display: grid;
  grid-template-columns: 120px 1fr;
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
</style>

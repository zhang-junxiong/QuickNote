<script setup lang="ts">
import { computed, ref } from "vue";
import {
  captureEditorFormatShortcut,
  formatShortcutEntries,
  getEditorFormatShortcut,
  type EditorFormatShortcutAction,
} from "@/features/editor/format-shortcuts";
import { useAppStore } from "@/stores/app";

const app = useAppStore();
const recording = ref<EditorFormatShortcutAction | null>(null);
const error = ref("");
const status = ref("");
const available = computed(() => app.initialized && !app.shortcutSettingsBusy);
const hasOverrides = computed(() => Object.keys(app.editorFormatShortcuts).length > 0);
const modifierKeys = new Set(["Control", "Alt", "Shift", "Meta", "AltGraph"]);

function binding(action: EditorFormatShortcutAction) {
  return getEditorFormatShortcut(action, app.editorFormatShortcuts);
}

function toggleRecording(action: EditorFormatShortcutAction) {
  if (!available.value) return;
  recording.value = recording.value === action ? null : action;
  error.value = "";
  status.value = "";
}

function blurRecording(action: EditorFormatShortcutAction) {
  if (recording.value === action) recording.value = null;
}

async function capture(action: EditorFormatShortcutAction, event: KeyboardEvent) {
  if (recording.value !== action) return;
  if (event.key === "Tab") {
    blurRecording(action);
    return;
  }
  if (event.isComposing || event.keyCode === 229) return;

  event.preventDefault();
  event.stopPropagation();
  if (event.key === "Escape") {
    toggleRecording(action);
    return;
  }
  if (!available.value || event.repeat || modifierKeys.has(event.key)) return;

  const chord = captureEditorFormatShortcut(event);
  if (!chord) {
    error.value = "请按有效的组合键，例如 Ctrl+Alt+B。";
    return;
  }
  error.value = "";
  const problem = await app.setEditorFormatShortcuts({
    ...app.editorFormatShortcuts,
    [action]: chord,
  });
  if (problem) {
    error.value = problem;
    return;
  }
  blurRecording(action);
  status.value = "快捷键已保存。";
}

async function resetDefaults() {
  if (!available.value || !hasOverrides.value) return;
  recording.value = null;
  status.value = "";
  error.value = (await app.setEditorFormatShortcuts({})) ?? "";
  if (!error.value) status.value = "已恢复默认快捷键。";
}
</script>

<template>
  <section class="format-shortcuts" aria-labelledby="format-shortcuts-title">
    <div class="format-shortcuts-title">
      <h3 id="format-shortcuts-title">格式快捷键</h3>
      <button
        type="button"
        class="btn"
        :disabled="!available || !hasOverrides"
        @click="resetDefaults"
      >
        恢复默认快捷键
      </button>
    </div>
    <p id="format-shortcuts-help" class="muted format-shortcuts-help">
      点击快捷键后按下新的组合键，按 Esc 取消。
    </p>
    <div class="format-shortcuts-grid">
      <div v-for="entry in formatShortcutEntries" :key="entry.action" class="format-shortcut">
        <span>{{ entry.label }}</span>
        <button
          type="button"
          class="btn format-shortcut-button"
          :disabled="!app.initialized"
          :aria-disabled="app.shortcutSettingsBusy"
          :aria-label="entry.label + '快捷键，当前 ' + binding(entry.action)"
          :aria-pressed="recording === entry.action"
          :data-format-shortcut-capture="recording === entry.action"
          aria-describedby="format-shortcuts-help"
          @click="toggleRecording(entry.action)"
          @blur="blurRecording(entry.action)"
          @keydown="capture(entry.action, $event)"
        >
          <span v-if="recording === entry.action">按下组合键</span>
          <kbd v-else>{{ binding(entry.action) }}</kbd>
        </button>
      </div>
    </div>
    <p v-if="error" class="format-shortcuts-feedback format-shortcuts-error" role="alert">
      {{ error }}
    </p>
    <p v-else-if="status" class="format-shortcuts-feedback muted" role="status">{{ status }}</p>
  </section>
</template>

<style scoped>
.format-shortcuts {
  margin-top: var(--space-4);
  padding-top: var(--space-4);
  border-top: 1px solid var(--color-border);
}

.format-shortcuts-title,
.format-shortcut {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}

.format-shortcuts-title h3 {
  margin: 0;
  font-size: 15px;
}

.format-shortcuts-help {
  margin: var(--space-2) 0 var(--space-3);
  font-size: 13px;
}

.format-shortcuts-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-2) var(--space-5);
}

.format-shortcut-button {
  min-width: 8rem;
  text-align: center;
}

.format-shortcut-button[aria-pressed="true"] {
  border-color: var(--color-accent);
  background: var(--color-accent-soft);
}

.format-shortcuts-feedback {
  margin: var(--space-3) 0 0;
  font-size: 13px;
}

.format-shortcuts-error {
  color: var(--color-danger);
}

@media (max-width: 600px) {
  .format-shortcuts-grid {
    grid-template-columns: 1fr;
  }
}
</style>

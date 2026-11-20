<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { normalizeApiError } from "@/services/ipc";
import { useToastStore } from "@/stores/toast";
import {
  createCodeMirrorAdapter,
  type EditorAdapter,
  type EditorRenderMode,
} from "./editor-adapter";

const props = withDefaults(
  defineProps<{
    modelValue: string;
    readOnly?: boolean;
    height?: string;
    notePath?: string;
    mode?: EditorRenderMode;
    pasteImage?: () => Promise<string | null>;
  }>(),
  {
    readOnly: false,
    height: "100%",
    notePath: "",
    mode: "inline",
    pasteImage: undefined,
  },
);

const emit = defineEmits<{
  (event: "update:modelValue", value: string): void;
  (event: "openLink", url: string): void;
}>();

interface LinkMenuState {
  url: string;
  x: number;
  y: number;
  from: number;
  to: number;
}

const toast = useToastStore();
const host = ref<HTMLDivElement | null>(null);
const adapter = shallowRef<EditorAdapter | null>(null);
const linkMenu = ref<LinkMenuState | null>(null);

const linkMenuStyle = computed(() => {
  if (!linkMenu.value) return {};
  const left = Math.min(linkMenu.value.x, window.innerWidth - 190 - 8);
  const top = Math.min(linkMenu.value.y, window.innerHeight - 150 - 8);
  return { left: `${Math.max(8, left)}px`, top: `${Math.max(8, top)}px` };
});

onMounted(() => {
  if (!host.value) return;
  adapter.value = createCodeMirrorAdapter({
    parent: host.value,
    initial: props.modelValue,
    readOnly: props.readOnly,
    notePath: props.notePath,
    mode: props.mode,
    onChange: (value) => emit("update:modelValue", value),
    onOpenLink: (url) => emit("openLink", url),
    onLinkContextMenu: (payload) => {
      linkMenu.value = payload;
    },
    onPasteImage: props.pasteImage,
  });
});

watch(
  () => props.modelValue,
  (value) => {
    const current = adapter.value;
    if (current && current.getValue() !== value) current.setValue(value);
  },
);

watch(
  () => props.mode,
  (mode) => {
    adapter.value?.setRenderMode(mode);
  },
);

function closeLinkMenu() {
  linkMenu.value = null;
}

async function copyLink() {
  const menu = linkMenu.value;
  if (!menu) return;
  try {
    await navigator.clipboard.writeText(menu.url);
    toast.success("链接已复制");
  } catch (error) {
    toast.error(`复制失败：${normalizeApiError(error).message}`);
  }
  closeLinkMenu();
}

function editLink() {
  const menu = linkMenu.value;
  if (!menu) return;
  adapter.value?.setSelection(menu.from, menu.to);
  closeLinkMenu();
}

function openLinkFromMenu() {
  const menu = linkMenu.value;
  if (!menu) return;
  emit("openLink", menu.url);
  closeLinkMenu();
}

onMounted(() => window.addEventListener("click", closeLinkMenu));
onBeforeUnmount(() => {
  window.removeEventListener("click", closeLinkMenu);
  adapter.value?.destroy();
  adapter.value = null;
});

defineExpose({
  focus: () => adapter.value?.focus(),
  undo: () => adapter.value?.undo(),
  redo: () => adapter.value?.redo(),
  insertText: (text: string) => adapter.value?.insertText(text),
  setSelection: (from: number, to?: number) => adapter.value?.setSelection(from, to),
  getValue: () => adapter.value?.getValue() ?? "",
});
</script>

<template>
  <div ref="host" class="editor-host" :style="{ height }" />

  <Teleport to="body">
    <div v-if="linkMenu" class="link-menu" role="menu" :style="linkMenuStyle" @click.stop>
      <div class="link-menu-url" :title="linkMenu.url">{{ linkMenu.url }}</div>
      <button type="button" role="menuitem" @click="openLinkFromMenu">打开链接</button>
      <button type="button" role="menuitem" @click="copyLink">复制链接</button>
      <button type="button" role="menuitem" @click="editLink">编辑链接</button>
    </div>
  </Teleport>
</template>

<style scoped>
.editor-host {
  min-height: 0;
  overflow: hidden;
  background: var(--color-surface);
}

.link-menu {
  position: fixed;
  z-index: 75;
  display: flex;
  width: 190px;
  flex-direction: column;
  padding: 4px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-surface);
  box-shadow: var(--shadow-md);
}

.link-menu-url {
  overflow: hidden;
  padding: 5px 8px;
  border-bottom: 1px solid var(--color-border);
  color: var(--color-text-muted);
  font-family: var(--font-mono);
  font-size: 10px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.link-menu button {
  padding: 7px 9px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text);
  font: inherit;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}

.link-menu button:hover {
  background: var(--color-surface-muted);
}
</style>

<style src="./markdown-theme.css"></style>

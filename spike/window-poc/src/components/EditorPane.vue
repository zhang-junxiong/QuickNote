<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, shallowRef } from "vue";
import Vditor from "vditor";
import "vditor/dist/index.css";

type EditorMode = "ir" | "sv" | "wysiwyg";

const props = withDefaults(
  defineProps<{
    mode?: EditorMode;
    initial?: string;
    height?: number;
    readonly?: boolean;
  }>(),
  { mode: "ir", initial: "", height: 480, readonly: false },
);

const emit = defineEmits<{
  (e: "change", value: string): void;
  (e: "ready"): void;
}>();

const host = ref<HTMLDivElement | null>(null);
const vditor = shallowRef<Vditor | null>(null);
const ready = ref(false);
const currentMode = ref<EditorMode>(props.mode);
let readyResolvers: Array<() => void> = [];

function waitReady(): Promise<void> {
  if (ready.value) return Promise.resolve();
  return new Promise((resolve) => readyResolvers.push(resolve));
}

function markReady() {
  ready.value = true;
  readyResolvers.forEach((r) => r());
  readyResolvers = [];
  emit("ready");
}

function createEditor(mode: EditorMode, value: string) {
  if (!host.value) return;
  ready.value = false;
  currentMode.value = mode;
  vditor.value = new Vditor(host.value, {
    mode,
    value,
    height: props.height,
    cache: { enable: false },
    counter: { enable: false },
    placeholder: "在这里输入 Markdown…",
    toolbar: [
      "headings",
      "bold",
      "italic",
      "strike",
      "|",
      "list",
      "ordered-list",
      "check",
      "|",
      "quote",
      "line",
      "code",
      "inline-code",
      "link",
      "table",
      "|",
      "undo",
      "redo",
    ],
    toolbarConfig: { pin: false },
    preview: { hljs: { enable: false } },
    upload: { handler: () => null },
    input: (value: string) => emit("change", value),
    after: () => markReady(),
  });
}

async function setValue(markdown: string) {
  await waitReady();
  vditor.value?.setValue(markdown, true);
  await new Promise((r) => setTimeout(r, 80));
}

function getValue(): string {
  return vditor.value?.getValue() ?? "";
}

function getMode(): EditorMode {
  return (vditor.value?.getCurrentMode() as EditorMode | undefined) ?? currentMode.value;
}

async function switchMode(mode: EditorMode) {
  const value = getValue();
  vditor.value?.destroy();
  vditor.value = null;
  if (host.value) host.value.innerHTML = "";
  createEditor(mode, value);
  await waitReady();
  await new Promise((r) => setTimeout(r, 80));
}

function getEditableElement(): HTMLElement | null {
  return host.value?.querySelector(".vditor-reset") as HTMLElement | null;
}

function getHostElement(): HTMLElement | null {
  return host.value;
}

function destroy() {
  vditor.value?.destroy();
  vditor.value = null;
}

onMounted(() => createEditor(props.mode, props.initial));
onBeforeUnmount(destroy);

defineExpose({ setValue, getValue, getMode, switchMode, getEditableElement, getHostElement, waitReady, ready });
</script>

<template>
  <div ref="host" class="editor-host" />
</template>

<style scoped>
.editor-host {
  width: 100%;
  border: 1px solid var(--line);
  border-radius: 8px;
  overflow: hidden;
  background: #fff;
}
</style>

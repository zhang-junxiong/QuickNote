<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, shallowRef } from "vue";
import { basicSetup } from "codemirror";
import { markdown } from "@codemirror/lang-markdown";
import { GFM } from "@lezer/markdown";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { redo, undo } from "@codemirror/commands";
import { inlineRenderExtension } from "../lib/inline-render";

const props = withDefaults(defineProps<{ initial?: string; render?: boolean }>(), {
  initial: "",
  render: true,
});
const emit = defineEmits<{ (e: "change", value: string): void }>();

const host = ref<HTMLDivElement | null>(null);
const view = shallowRef<EditorView | null>(null);
const renderCompartment = new Compartment();
const renderEnabled = ref(props.render);

function buildExtensions() {
  return [
    basicSetup,
    markdown({ extensions: [GFM] }),
    EditorView.lineWrapping,
    renderCompartment.of(renderEnabled.value ? inlineRenderExtension : []),
    EditorView.updateListener.of((update) => {
      if (update.docChanged) emit("change", update.state.doc.toString());
    }),
  ];
}

onMounted(() => {
  if (!host.value) return;
  view.value = new EditorView({
    state: EditorState.create({ doc: props.initial, extensions: buildExtensions() }),
    parent: host.value,
  });
});

onBeforeUnmount(() => view.value?.destroy());

function getDoc(): string {
  return view.value?.state.doc.toString() ?? "";
}

function setDoc(markdownText: string) {
  const instance = view.value;
  if (!instance) return;
  instance.dispatch({
    changes: { from: 0, to: instance.state.doc.length, insert: markdownText },
  });
}

function replaceDocResetHistory(markdownText: string) {
  const instance = view.value;
  if (!instance) return;
  instance.setState(EditorState.create({ doc: markdownText, extensions: buildExtensions() }));
}

function insertAtCursor(text: string) {
  const instance = view.value;
  if (!instance) return;
  instance.dispatch(instance.state.replaceSelection(text));
}

function setRenderEnabled(enabled: boolean) {
  renderEnabled.value = enabled;
  view.value?.dispatch({
    effects: renderCompartment.reconfigure(enabled ? inlineRenderExtension : []),
  });
}

function undoAction() {
  if (view.value) undo(view.value);
}

function redoAction() {
  if (view.value) redo(view.value);
}

function getEditableElement(): HTMLElement | null {
  return host.value?.querySelector(".cm-content") as HTMLElement | null;
}

function getHostElement(): HTMLElement | null {
  return host.value;
}

function focus() {
  view.value?.focus();
}

defineExpose({
  getDoc,
  setDoc,
  replaceDocResetHistory,
  insertAtCursor,
  setRenderEnabled,
  undoAction,
  redoAction,
  getEditableElement,
  getHostElement,
  focus,
  renderEnabled,
});
</script>

<template>
  <div ref="host" class="cm-host" />
</template>

<style scoped>
.cm-host {
  border: 1px solid var(--line);
  border-radius: 8px;
  background: #fff;
  overflow: hidden;
  min-height: 320px;
}
</style>

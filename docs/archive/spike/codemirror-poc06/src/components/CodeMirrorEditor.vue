<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, shallowRef } from "vue";
import { basicSetup } from "codemirror";
import { markdown } from "@codemirror/lang-markdown";
import { languages } from "@codemirror/language-data";
import { GFM } from "@lezer/markdown";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { redo, undo } from "@codemirror/commands";
import { inlineRenderExtension } from "../lib/inline-render";

const props = withDefaults(
  defineProps<{ initial?: string; height?: number }>(),
  { initial: "", height: 520 },
);
const emit = defineEmits<{ (e: "change", value: string): void }>();

const host = ref<HTMLDivElement | null>(null);
const view = shallowRef<EditorView | null>(null);

function extensions() {
  return [
    basicSetup,
    markdown({ extensions: [GFM], codeLanguages: languages }),
    EditorView.lineWrapping,
    inlineRenderExtension,
    EditorView.theme({
      "&": { height: `${props.height}px` },
      ".cm-scroller": { overflow: "auto" },
    }),
    EditorView.updateListener.of((update) => {
      if (update.docChanged) emit("change", update.state.doc.toString());
    }),
  ];
}

onMounted(() => {
  if (!host.value) return;
  view.value = new EditorView({
    state: EditorState.create({ doc: props.initial, extensions: extensions() }),
    parent: host.value,
  });
  (window as unknown as { __cmView?: EditorView }).__cmView = view.value;
});

onBeforeUnmount(() => view.value?.destroy());

function getDoc(): string {
  return view.value?.state.doc.toString() ?? "";
}

function setDoc(text: string) {
  const instance = view.value;
  if (!instance) return;
  instance.dispatch({ changes: { from: 0, to: instance.state.doc.length, insert: text } });
}

function insertAtCursor(text: string) {
  const instance = view.value;
  if (!instance) return;
  instance.dispatch(instance.state.replaceSelection(text));
}

function replaceRange(from: number, to: number, text: string) {
  view.value?.dispatch({ changes: { from, to, insert: text } });
}

function getSelection() {
  const selection = view.value?.state.selection.main;
  return selection ? { from: selection.from, to: selection.to, head: selection.head } : null;
}

function setSelection(from: number, to = from) {
  view.value?.dispatch({ selection: { anchor: from, head: to } });
}

function undoAction() {
  if (view.value) undo(view.value);
}

function redoAction() {
  if (view.value) redo(view.value);
}

function focus() {
  view.value?.focus();
}

function getView(): EditorView | null {
  return view.value;
}

defineExpose({
  getDoc,
  setDoc,
  insertAtCursor,
  replaceRange,
  getSelection,
  setSelection,
  undoAction,
  redoAction,
  focus,
  getView,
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
}
</style>

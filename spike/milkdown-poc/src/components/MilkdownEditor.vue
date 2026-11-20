<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, shallowRef } from "vue";
import { Editor, defaultValueCtx, rootCtx } from "@milkdown/kit/core";
import { commonmark } from "@milkdown/kit/preset/commonmark";
import { gfm } from "@milkdown/kit/preset/gfm";
import { history } from "@milkdown/kit/plugin/history";
import { listener, listenerCtx } from "@milkdown/kit/plugin/listener";
import { getMarkdown, replaceAll } from "@milkdown/kit/utils";
import "@milkdown/kit/prose/view/style/prosemirror.css";
import "@milkdown/kit/prose/tables/style/tables.css";

const props = withDefaults(defineProps<{ initial?: string }>(), { initial: "" });
const emit = defineEmits<{ (e: "change", markdown: string): void }>();

const host = ref<HTMLDivElement | null>(null);
const editor = shallowRef<Editor | null>(null);
const ready = ref(false);
let resolvers: Array<() => void> = [];

function waitReady(): Promise<void> {
  if (ready.value) return Promise.resolve();
  return new Promise((resolve) => resolvers.push(resolve));
}

onMounted(async () => {
  if (!host.value) return;
  const instance = await Editor.make()
    .config((ctx) => {
      ctx.set(rootCtx, host.value as HTMLElement);
      ctx.set(defaultValueCtx, props.initial);
      ctx.get(listenerCtx).markdownUpdated((_ctx, markdown) => {
        emit("change", markdown);
      });
    })
    .use(commonmark)
    .use(gfm)
    .use(history)
    .use(listener)
    .create();
  editor.value = instance;
  ready.value = true;
  resolvers.forEach((r) => r());
  resolvers = [];
});

onBeforeUnmount(async () => {
  await editor.value?.destroy();
});

async function setMarkdown(markdown: string) {
  await waitReady();
  editor.value?.action(replaceAll(markdown, true));
  await new Promise((r) => setTimeout(r, 60));
}

function getMarkdownText(): string {
  return editor.value?.action(getMarkdown()) ?? "";
}

function getEditableElement(): HTMLElement | null {
  return host.value?.querySelector(".ProseMirror") as HTMLElement | null;
}

function getHostElement(): HTMLElement | null {
  return host.value;
}

function focus() {
  getEditableElement()?.focus();
}

defineExpose({
  setMarkdown,
  getMarkdownText,
  getEditableElement,
  getHostElement,
  waitReady,
  focus,
  ready,
});
</script>

<template>
  <div ref="host" class="milkdown-host" />
</template>

<style scoped>
.milkdown-host {
  border: 1px solid var(--line);
  border-radius: 8px;
  background: #fff;
  overflow: auto;
  min-height: 320px;
  max-height: 560px;
}
</style>

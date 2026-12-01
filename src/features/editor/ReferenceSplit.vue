<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { normalizeApiError } from "@/services/ipc";
import documentStyles from "@/features/export/document-export.css?inline";
import calloutStyles from "./markdown/callouts.css?inline";
import { renderReferenceDocument, type ReferenceDocument } from "./reference-document";

const props = withDefaults(
  defineProps<{
    open: boolean;
    document: ReferenceDocument | null;
    choices?: ReadonlyArray<{ path: string; title: string }>;
    selected?: string;
    fragment?: string | null;
    loading?: boolean;
    error?: string;
  }>(),
  { selected: "", fragment: null, loading: false, error: "" },
);
const emit = defineEmits<{
  choose: [path: string];
  close: [];
  refresh: [];
  openLink: [href: string];
}>();

const shadowHost = ref<HTMLDivElement | null>(null);
const scrollPanel = ref<HTMLDivElement | null>(null);
const revision = ref(0);
const rendering = ref(false);
const hasContent = ref(false);
const renderError = ref("");
const availableDocument = computed(() => {
  const note = props.document;
  if (
    !props.open ||
    !note ||
    props.loading ||
    props.error ||
    (props.selected && note.notePath !== props.selected)
  )
    return null;
  return { ...note };
});
const selectedOutsideChoices = computed(
  () => props.selected && !props.choices?.some(({ path }) => path === props.selected),
);

const referenceStyles = `
  :host {
    display: block;
    color: var(--color-text);
    font: var(--editor-font-size, 15px)/1.75 var(--font-ui);
  }
  .qn-export-document { padding: 1.15rem clamp(0.9rem, 4%, 1.8rem); }
  a[href] { color: var(--color-accent); }
  a:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 2px; }
  blockquote, .qn-image-missing { color: var(--color-text-muted); }
  blockquote, th, td, hr, .qn-export-toc, .qn-export-footnotes {
    border-color: var(--color-border);
  }
  pre, code, th { background: var(--color-surface-muted); }
  pre, code { font-family: var(--font-mono); }
  .qn-export-diagram svg { max-width: 100%; height: auto; }
`;

interface Panel {
  host: HTMLDivElement;
  shadow: ShadowRoot;
  article: HTMLElement;
  scroll: HTMLDivElement;
  key: string | null;
  requested: ReferenceDocument | null;
  revision: number;
}

let panel: Panel | null = null;
let generation = 0;
let retainedScroll: { key: string; top: number } | null = null;
let appliedFragment: { key: string; fragment: string } | null = null;

function mountPanel(host: HTMLDivElement, scroll: HTMLDivElement): Panel {
  const owner = host.ownerDocument;
  const shadow = host.attachShadow({ mode: "open" });
  const style = owner.createElement("style");
  style.textContent = `${documentStyles}\n${calloutStyles}\n${referenceStyles}`;
  const article = owner.createElement("article");
  article.className = "qn-export-document";
  shadow.append(style, article);
  return { host, shadow, article, scroll, key: null, requested: null, revision: 0 };
}

function clearPanel(old: Panel | null) {
  if (old && old.key !== null) retainedScroll = { key: old.key, top: old.scroll.scrollTop };
  old?.article.replaceChildren();
  if (old) {
    old.key = null;
    old.scroll.scrollTop = 0;
  }
  hasContent.value = false;
}

function jumpInPanel(active: Panel, fragment: string): boolean {
  const id = fragment.startsWith("#") ? fragment.slice(1) : fragment;
  if (!id) {
    active.scroll.scrollTop = 0;
    return true;
  }
  let target: HTMLElement | null;
  try {
    target = active.shadow.getElementById(decodeURIComponent(id));
  } catch {
    return false;
  }
  if (!target) return false;
  const offset = target.getBoundingClientRect().top - active.scroll.getBoundingClientRect().top;
  active.scroll.scrollTop = Math.max(0, active.scroll.scrollTop + offset - 12);
  return true;
}

function applyRequestedFragment() {
  const fragment = props.fragment;
  const active = panel;
  if (!active || active.key === null || fragment === null) return;
  const { key } = active;
  if (
    key !== availableDocument.value?.key ||
    (appliedFragment?.key === key && appliedFragment.fragment === fragment)
  )
    return;
  if (jumpInPanel(active, fragment)) appliedFragment = { key, fragment };
}

watch(
  [shadowHost, scrollPanel, availableDocument, revision],
  async ([host, scroll, note, requestRevision], _previous, onCleanup) => {
    const current = ++generation;
    renderError.value = "";
    rendering.value = false;
    if (!host || !scroll) {
      clearPanel(panel);
      panel = null;
      appliedFragment = null;
      if (!props.open) retainedScroll = null;
      return;
    }
    if (!panel || panel.host !== host) {
      clearPanel(panel);
      panel = mountPanel(host, scroll);
    }
    const active = panel;
    const previous = active.requested;
    const liveEdit =
      note !== null &&
      previous?.key === note.key &&
      previous.markdown !== note.markdown &&
      active.revision === requestRevision;
    active.requested = note;
    active.revision = requestRevision;
    if (active.key !== note?.key) clearPanel(active);
    if (!note) return;
    const isCurrent = () =>
      current === generation &&
      active === panel &&
      host.isConnected &&
      host === shadowHost.value &&
      note === availableDocument.value;
    rendering.value = true;
    try {
      if (liveEdit) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 150);
          onCleanup(() => {
            clearTimeout(timer);
            resolve();
          });
        });
        if (!isCurrent()) return;
      }
      const readImage = note.readImage;
      const html = await renderReferenceDocument({
        ...note,
        readImage: readImage
          ? async (href) => {
              if (!isCurrent()) return null;
              const image = await readImage(href);
              return isCurrent() ? image : null;
            }
          : undefined,
      });
      if (!isCurrent()) return;
      const scrollTop =
        active.key === note.key
          ? scroll.scrollTop
          : retainedScroll?.key === note.key
            ? retainedScroll.top
            : 0;
      // The renderer produces sanitized document markup. The ShadowRoot keeps
      // its headings, styles and anchors independent of the editor DOM.
      active.article.innerHTML = html;
      active.key = note.key;
      retainedScroll = null;
      scroll.scrollTop = scrollTop;
      hasContent.value = true;
      applyRequestedFragment();
    } catch (cause) {
      if (!isCurrent()) return;
      clearPanel(active);
      renderError.value = normalizeApiError(cause).message;
    } finally {
      if (isCurrent()) rendering.value = false;
    }
  },
  { flush: "post" },
);

watch(
  () => props.fragment,
  () => {
    appliedFragment = null;
    applyRequestedFragment();
  },
  { flush: "post" },
);

onBeforeUnmount(() => {
  generation += 1;
  panel = null;
});

function refresh() {
  revision.value += 1;
  emit("refresh");
}

function choose(event: Event) {
  const select = event.target;
  if (select instanceof HTMLSelectElement) emit("choose", select.value);
}

function handleLink(event: MouseEvent | DragEvent) {
  const active = panel;
  if (!active) return;
  const anchor = event
    .composedPath()
    .find(
      (node): node is HTMLAnchorElement =>
        node instanceof HTMLAnchorElement && active.shadow.contains(node),
    );
  if (!anchor) return;
  event.preventDefault();
  event.stopPropagation();
  if (event.type !== "click" || event.button !== 0 || active.key !== availableDocument.value?.key)
    return;
  const href = anchor.getAttribute("href");
  if (!href) return;
  if (href.startsWith("#")) jumpInPanel(active, href);
  else emit("openLink", href);
}
</script>

<template>
  <div class="reference-split">
    <div class="reference-split-layout">
      <div class="reference-primary"><slot /></div>
      <aside v-if="open" class="reference-pane" aria-label="并排参考">
        <header class="reference-header">
          <h2 :title="availableDocument?.title">{{ availableDocument?.title ?? "参考笔记" }}</h2>
          <button
            class="btn btn-ghost"
            type="button"
            aria-label="刷新参考"
            :disabled="loading"
            @click="refresh"
          >
            刷新
          </button>
          <button class="btn btn-ghost" type="button" aria-label="关闭参考" @click="emit('close')">
            关闭
          </button>
        </header>
        <label v-if="choices?.length || (choices && selected)" class="reference-picker">
          <select :value="selected" aria-label="参考笔记" @change="choose">
            <option value="">当前笔记</option>
            <option v-if="selectedOutsideChoices" :value="selected" disabled>
              {{ availableDocument?.title ?? selected }}
            </option>
            <option v-for="choice in choices" :key="choice.path" :value="choice.path">
              {{ choice.title }}
            </option>
          </select>
        </label>
        <p v-if="error || renderError" class="reference-status reference-error" role="alert">
          {{ error || renderError }}
        </p>
        <p v-else-if="loading || (rendering && !hasContent)" class="reference-status" role="status">
          {{ loading ? "正在读取参考笔记…" : "正在准备参考内容…" }}
        </p>
        <p v-else-if="!availableDocument" class="reference-status" role="status">
          暂无可参考的内容
        </p>
        <div
          ref="scrollPanel"
          class="reference-scroll"
          tabindex="0"
          aria-label="只读参考内容"
          :aria-busy="loading || rendering"
        >
          <div
            ref="shadowHost"
            class="reference-shadow"
            @click.capture="handleLink"
            @auxclick.capture="handleLink"
            @contextmenu.capture="handleLink"
            @dragstart.capture="handleLink"
          />
        </div>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.reference-split,
.reference-split-layout,
.reference-primary {
  display: flex;
  min-width: 0;
  min-height: 0;
  flex: 1;
}

.reference-split {
  container-type: inline-size;
}

.reference-primary,
.reference-pane {
  flex-direction: column;
}

.reference-pane {
  display: flex;
  min-width: 0;
  min-height: 0;
  flex: 0 0 42%;
  border-inline-start: 1px solid var(--color-border);
  background: var(--color-surface);
}

.reference-header {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px 8px 4px 12px;
  border-bottom: 1px solid var(--color-border);
  background: var(--color-surface-muted);
}

.reference-header h2 {
  overflow: hidden;
  flex: 1;
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.reference-picker {
  padding: 6px 12px;
  border-bottom: 1px solid var(--color-border);
}

.reference-picker select {
  width: 100%;
  max-width: 100%;
  min-height: 32px;
  padding: 4px 8px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface);
  color: var(--color-text);
  font: inherit;
}

.reference-status {
  margin: 0;
  padding: 8px 12px;
  color: var(--color-text-muted);
  overflow-wrap: anywhere;
}

.reference-error {
  color: var(--color-danger);
}

.reference-scroll {
  overflow: auto;
  min-width: 0;
  min-height: 0;
  flex: 1;
  overscroll-behavior: contain;
}

.reference-scroll:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: -2px;
}

@container (max-width: 660px) {
  .reference-split-layout {
    flex-direction: column;
  }

  .reference-pane {
    flex: 0 0 42%;
    border-block-start: 1px solid var(--color-border);
    border-inline-start: 0;
  }
}
</style>

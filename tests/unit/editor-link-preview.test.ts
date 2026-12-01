// @vitest-environment jsdom

import { createPinia } from "pinia";
import { createApp, h, nextTick, reactive, type App } from "vue";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import EditorLinkPreview from "@/features/editor/EditorLinkPreview.vue";

const mocks = vi.hoisted(() => ({ copy: vi.fn() }));
vi.mock("@/features/editor/markdown/clipboard-text", () => ({
  writePlainTextClipboard: mocks.copy,
}));

let app: App | undefined;
const address = "Inbox/中文%20笔记.md#小节";
const panel = () => document.querySelector<HTMLElement>(".editor-link-preview");

beforeEach(() => {
  vi.useFakeTimers();
  mocks.copy.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  document.body.replaceChildren();
  vi.useRealTimers();
});

function setup() {
  const host = document.body.appendChild(document.createElement("section"));
  const editor = host.appendChild(document.createElement("div"));
  editor.tabIndex = 0;
  const link = host.appendChild(document.createElement("span"));
  link.dataset.href = address;
  link.tabIndex = 0;
  const label = link.appendChild(document.createElement("strong"));
  label.textContent = "目标";
  const lower = new DOMRect(40, 100, 96, 16);
  const fragments = [new DOMRect(20, 60, 96, 16), lower];
  link.getBoundingClientRect = () => new DOMRect(20, 60, 116, 56);
  link.getClientRects = () =>
    Object.assign(fragments, { item: (index: number) => fragments[index] ?? null });
  const open = vi.fn();
  const state = reactive({ enabled: true, revision: "old", documentKey: "workspace/note-a" });
  let fresh = true;
  const resolveLink = vi.fn((target: HTMLElement) =>
    target === link ? { href: address, current: () => fresh, open } : null,
  );
  app = createApp({ render: () => h(EditorLinkPreview, { host, resolveLink, ...state }) });
  app.use(createPinia());
  app.mount(document.body.appendChild(document.createElement("div")));
  return { host, link, editor, label, resolveLink, open, state, stale: () => (fresh = false) };
}

function pointer(
  node: HTMLElement,
  type: string,
  relatedTarget: HTMLElement | null = null,
  pointerType = "mouse",
) {
  const event = new MouseEvent(type, {
    bubbles: true,
    relatedTarget,
    clientX: 52,
    clientY: 106,
  });
  Object.defineProperty(event, "pointerType", { value: pointerType });
  node.dispatchEvent(event);
}

function key(target: HTMLElement, key: string) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

async function dwell(ms = 300) {
  await vi.advanceTimersByTimeAsync(ms);
  await nextTick();
}

it("uses the hovered rendered fragment without moving focus or activating an address", async () => {
  const { editor, label, resolveLink, open } = setup();
  editor.focus();
  pointer(label, "pointerover", null, "touch");
  await dwell();
  expect(panel()).toBeNull();
  pointer(label, "pointerover");
  await dwell(149);
  expect(panel()).toBeNull();
  await dwell(149);
  expect(panel()?.querySelector(".editor-link-preview-address")?.textContent).toBe(address);
  expect(panel()?.querySelector("a[href]")).toBeNull();
  expect(panel()?.style.left).toBe("40px");
  expect(panel()?.style.top).toBe("122px");
  expect(document.activeElement).toBe(editor);
  expect(resolveLink).toHaveBeenCalledTimes(1);
  expect(open).not.toHaveBeenCalled();
});

it("retains the panel while crossing into it and explicitly copies the authored address", async () => {
  const { label, editor } = setup();
  editor.focus();
  pointer(label, "pointerover");
  await dwell();
  const card = panel()!;
  pointer(label, "pointerout", card);
  await dwell(60);
  pointer(card, "pointerenter", label);
  await dwell();
  expect(panel()).toBe(card);
  const copy = card.querySelectorAll<HTMLButtonElement>("button")[1]!;
  expect(copy.textContent).toBe("复制链接地址");
  copy.click();
  await nextTick();
  expect(mocks.copy).toHaveBeenCalledExactlyOnceWith(document, address);
  expect(document.activeElement).toBe(editor);
  pointer(card, "pointerleave");
  await dwell();
  expect(panel()).toBeNull();
});

it("allows keyboard entry then Escape restores the originating rendered link without reopening", async () => {
  const { link } = setup();
  link.focus();
  await nextTick();
  expect(document.activeElement).toBe(link);
  const open = panel()!.querySelector("button")!;
  expect(open.textContent?.trim()).toBe("打开链接");
  expect(key(link, "Tab")).toBe(true);
  expect(document.activeElement).toBe(open);
  expect(key(open, "Escape")).toBe(true);
  await dwell();
  expect(panel()).toBeNull();
  expect(document.activeElement).toBe(link);
});

it("dismisses on source revision, scroll, disabling and detached target; stale actions are refused", async () => {
  const { label, host, open, state, stale, link } = setup();
  const hover = async () => {
    pointer(label, "pointerover");
    await dwell();
    expect(panel()).not.toBeNull();
  };
  await hover();
  host.dispatchEvent(new Event("scroll"));
  await nextTick();
  expect(panel()).toBeNull();
  await hover();
  state.revision = "new";
  await nextTick();
  expect(panel()).toBeNull();
  await hover();
  state.enabled = false;
  await nextTick();
  expect(panel()).toBeNull();
  state.enabled = true;
  await nextTick();
  await hover();
  link.remove();
  await dwell();
  expect(panel()).toBeNull();

  host.appendChild(link);
  await hover();
  stale();
  panel()?.querySelector("button")?.click();
  await nextTick();
  expect(open).not.toHaveBeenCalled();
  expect(panel()).toBeNull();
});

it("opens only after explicit activation and discards a pending hover on unmount", async () => {
  const { label, open } = setup();
  pointer(label, "pointerover");
  await dwell();
  panel()?.querySelector("button")?.click();
  await nextTick();
  expect(open).toHaveBeenCalledOnce();
  expect(panel()).toBeNull();
  pointer(label, "pointerover");
  app?.unmount();
  app = undefined;
  await dwell();
  expect(panel()).toBeNull();
});

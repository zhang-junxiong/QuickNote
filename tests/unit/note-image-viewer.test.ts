// @vitest-environment jsdom

import { createApp, h, nextTick, type App } from "vue";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import NoteImageViewer from "@/features/editor/NoteImageViewer.vue";

const items = [
  { from: 0, url: "http://qnasset.localhost/?src=wide.png", label: "截图", alt: "宽图" },
  { from: 20, url: "http://qnasset.localhost/?src=missing.png", label: "缺失", alt: "" },
  { from: 42, url: "http://qnasset.localhost/?src=tall.png", label: "长图", alt: "" },
];
let app: App | undefined;
const showModal = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "showModal");

beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.open = true;
    },
  });
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  document.body.replaceChildren();
  if (showModal) Object.defineProperty(HTMLDialogElement.prototype, "showModal", showModal);
  else Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
});

function open(initialIndex = 0) {
  const host = document.body.appendChild(document.createElement("div"));
  const onClose = vi.fn();
  app = createApp({ render: () => h(NoteImageViewer, { initialIndex, items, onClose }) });
  app.mount(host);
  const dialog = document.querySelector<HTMLDialogElement>(".note-image-viewer[open]")!;
  const stage = dialog.querySelector<HTMLDivElement>(".viewer-stage")!;
  vi.spyOn(stage, "getBoundingClientRect").mockReturnValue(new DOMRect(20, 30, 400, 300));
  const image = () => dialog.querySelector<HTMLImageElement>("img")!;
  const title = () => dialog.querySelector("h2")!.textContent;
  const zoom = () => dialog.querySelector("output")!.textContent;
  const press = (key: string) =>
    dialog.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  const load = async (width: number, height: number) => {
    const active = image();
    Object.defineProperties(active, {
      naturalWidth: { value: width },
      naturalHeight: { value: height },
    });
    active.dispatchEvent(new Event("load"));
    await nextTick();
  };
  return { dialog, stage, title, image, zoom, onClose, load, press };
}

it("以选中的图片开启并按源顺序浏览，缺失图片后仍可继续", async () => {
  const viewer = open(1);
  expect(viewer.title()).toBe("缺失");
  expect(viewer.dialog.querySelectorAll("img")).toHaveLength(1);
  const broken = viewer.image();
  broken.dispatchEvent(new Event("error"));
  await nextTick();
  expect(viewer.dialog.querySelector(".viewer-status")?.textContent).toBe("无法加载本地图片");
  expect(viewer.press("ArrowRight")).toBe(false);
  await nextTick();
  expect(viewer.title()).toBe("长图");
  await viewer.load(300, 1600);
  expect(viewer.zoom()).toBe("19%");
  viewer.press("Home");
  await nextTick();
  expect(viewer.title()).toBe("截图");
  expect(viewer.image().getAttribute("src")).toBe(items[0]!.url);
  expect(viewer.image().alt).toBe("宽图");
  viewer.press("Escape");
  expect(viewer.onClose).toHaveBeenCalledTimes(1);
});

it("滚轮围绕指针放大，拖动限制在图片边界，0 恢复适应窗口", async () => {
  const viewer = open();
  await viewer.load(1000, 200);
  expect(viewer.zoom()).toBe("40%");
  expect(viewer.image().style.width).toBe("400px");
  const wheel = new WheelEvent("wheel", {
    deltaY: -240,
    clientX: 320,
    clientY: 180,
    cancelable: true,
  });
  expect(viewer.stage.dispatchEvent(wheel)).toBe(false);
  await nextTick();
  expect(viewer.zoom()).toBe("80%");
  expect(viewer.image().style.left).toBe("calc(50% - 100px)");

  const pointer = (type: string, clientX: number) => {
    const event = new MouseEvent(type, { button: 0, clientX, clientY: 180, cancelable: true });
    Object.defineProperty(event, "pointerId", { value: 1 });
    viewer.stage.dispatchEvent(event);
  };
  pointer("pointerdown", 200);
  pointer("pointermove", 900);
  pointer("pointerup", 900);
  await nextTick();
  expect(viewer.image().style.left).toBe("calc(50% + 200px)");
  expect(viewer.stage.classList.contains("is-panning")).toBe(false);
  viewer.press("0");
  await nextTick();
  expect(viewer.zoom()).toBe("40%");
  expect(viewer.image().style.left).toBe("calc(50% + 0px)");
});

it("翻图禁用暂不可用的缩放按钮时，焦点留在查看器内并能连续翻页", async () => {
  const viewer = open();
  await viewer.load(1000, 200);
  const fit = viewer.dialog.querySelector<HTMLButtonElement>('[title="适应窗口（0）"]')!;
  fit.focus();
  const flip = () =>
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }),
    );
  expect(flip()).toBe(false);
  await nextTick();
  expect(viewer.title()).toBe("缺失");
  expect(viewer.dialog.contains(document.activeElement)).toBe(true);
  expect(flip()).toBe(false);
  await nextTick();
  expect(viewer.title()).toBe("长图");
});

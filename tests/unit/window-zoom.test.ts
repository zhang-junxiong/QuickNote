import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { isWindowZoom, steppedWindowZoom, windowZoomAction } from "@/features/settings/window-zoom";
import { useAppStore } from "@/stores/app";

const mocks = vi.hoisted(() => ({ get: vi.fn(), setZoom: vi.fn() }));
vi.mock("@/services/config.service", () => ({ configService: { get: mocks.get } }));
vi.mock("@/services/system.service", () => ({ systemService: { setZoom: mocks.setZoom } }));

const prefs = {
  theme: "system",
  editorFontSize: 19,
  sidebarCollapsed: false,
  quickCaptureShortcut: "Ctrl+Shift+N",
};

beforeEach(() => {
  setActivePinia(createPinia());
  vi.resetAllMocks();
  mocks.get.mockResolvedValue(prefs);
  mocks.setZoom.mockResolvedValue(undefined);
});

function zoomKey(key: string, init: KeyboardEventInit = {}) {
  return new KeyboardEvent("keydown", { key, ctrlKey: true, shiftKey: true, ...init });
}

describe("界面缩放快捷键", () => {
  it("识别 Windows Shift 字符，同时保留不带 Shift 的标题快捷键", () => {
    expect(windowZoomAction(zoomKey("+", { code: "Equal" }))).toBe("in");
    expect(windowZoomAction(zoomKey("="))).toBe("in");
    expect(windowZoomAction(zoomKey("_", { code: "Minus" }))).toBe("out");
    expect(windowZoomAction(zoomKey("-"))).toBe("out");
    expect(windowZoomAction(zoomKey(")", { code: "Digit0" }))).toBe("reset");
    expect(windowZoomAction(zoomKey("0"))).toBe("reset");
    for (const key of ["=", "-", "0"]) {
      expect(windowZoomAction(zoomKey(key, { shiftKey: false }))).toBeNull();
    }
    expect(windowZoomAction(zoomKey("+", { isComposing: true }))).toBeNull();
    expect(windowZoomAction(zoomKey("+", { altKey: true }))).toBeNull();
  });

  it("支持 50–300 的整数百分比并保持边界", () => {
    expect(isWindowZoom(50) && isWindowZoom(300)).toBe(true);
    expect(isWindowZoom(99.9) || isWindowZoom(301) || isWindowZoom("100")).toBe(false);
    expect(steppedWindowZoom(50, -1)).toBe(50);
    expect(steppedWindowZoom(290, 1)).toBe(300);
    expect(steppedWindowZoom(300, 1)).toBe(300);
  });
});

describe("主窗口缩放偏好", () => {
  it("旧版缺省 100%，新设置在窗口初始化后恢复且不重复写配置", async () => {
    const app = useAppStore();
    await app.initialize();
    await app.restoreWindowZoom();
    expect(app.windowZoom).toBe(100);
    expect(mocks.setZoom).not.toHaveBeenCalled();

    setActivePinia(createPinia());
    mocks.get.mockResolvedValueOnce({ ...prefs, windowZoom: 125 });
    const restarted = useAppStore();
    await restarted.initialize();
    await restarted.restoreWindowZoom();
    expect(mocks.setZoom).toHaveBeenCalledWith(1.25, false);
    expect(restarted.windowZoom).toBe(125);
    expect(restarted.editorFontSize).toBe(19);
    expect(document.documentElement.style.getPropertyValue("--editor-font-size")).toBe("19px");
  });

  it("快速调整按请求顺序持久化，重读其他偏好不重置待处理目标", async () => {
    const app = useAppStore();
    await app.initialize();
    let complete!: () => void;
    mocks.setZoom.mockReturnValueOnce(new Promise<void>((resolve) => (complete = resolve)));
    const first = app.stepWindowZoom(1);
    const second = app.stepWindowZoom(1);
    await app.initialize();
    const third = app.stepWindowZoom(1);
    expect(mocks.setZoom.mock.calls).toEqual([[1.1, true]]);
    expect(app.windowZoomBusy).toBe(true);
    expect(app.windowZoom).toBe(100);
    complete();
    await Promise.all([first, second, third]);
    expect(mocks.setZoom.mock.calls).toEqual([
      [1.1, true],
      [1.2, true],
      [1.3, true],
    ]);
    expect(app.windowZoom).toBe(130);
    expect(app.windowZoomBusy).toBe(false);
  });

  it("调整失败保持实际比例，可按原比例重试和复位", async () => {
    const app = useAppStore();
    await app.initialize();
    mocks.setZoom.mockRejectedValueOnce(new Error("fixture failure"));
    await app.stepWindowZoom(1);
    expect(app.windowZoom).toBe(100);
    await app.stepWindowZoom(1);
    expect(app.windowZoom).toBe(110);
    await app.setWindowZoom(100);
    expect(app.windowZoom).toBe(100);
    expect(mocks.setZoom.mock.calls).toEqual([
      [1.1, true],
      [1.1, true],
      [1, true],
    ]);
  });
});

import { afterEach, expect, it, vi } from "vitest";
import { listenForWindowQuit, windowQuitGeneration } from "@/services/window-quit";

const { handlers, quitReady } = vi.hoisted(() => ({
  handlers: new Map<string, (event: { payload: number }) => void | Promise<void>>(),
  quitReady: vi.fn(async () => {}),
}));

vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({
    listen: async (name: string, handler: (event: { payload: number }) => void | Promise<void>) => {
      handlers.set(name, handler);
      return () => handlers.delete(name);
    },
  }),
}));

vi.mock("@/services/system.service", () => ({ systemService: { quitReady } }));

afterEach(() => {
  handlers.clear();
  quitReady.mockClear();
});

it("表格输入未提交时取消退出且不锁定编辑，完成输入后下一轮可正常保存", async () => {
  const commitInput = vi.fn(() => false);
  const prepare = vi.fn(async () => ({ ok: true }));
  const unlisten = await listenForWindowQuit(prepare, commitInput);
  const request = handlers.get("quicknote-request-quit")!;
  const cancel = handlers.get("quicknote-quit-cancelled")!;
  try {
    await request({ payload: 1 });
    expect(windowQuitGeneration.value).toBeNull();
    expect(prepare).not.toHaveBeenCalled();
    expect(quitReady).toHaveBeenCalledWith(1, false, expect.stringContaining("表格"));
    commitInput.mockReturnValue(true);
    await request({ payload: 2 });
    expect(windowQuitGeneration.value).toBe(2);
    expect(prepare).toHaveBeenCalledOnce();
    expect(quitReady).toHaveBeenLastCalledWith(2, true, undefined);
  } finally {
    await cancel({ payload: 2 });
    unlisten();
  }
});

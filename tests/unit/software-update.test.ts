import { invoke } from "@tauri-apps/api/core";
import { createPinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, nextTick, type App } from "vue";
import SoftwareUpdate from "@/features/settings/SoftwareUpdate.vue";
import type { UpdateEvent } from "@/services/updater.service";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  Channel: class<T> {
    constructor(readonly onmessage: (value: T) => void) {}
  },
}));

function button(label: string): HTMLButtonElement {
  const match = Array.from(document.querySelectorAll("button")).find(
    (element) => element.textContent?.trim() === label,
  );
  if (!match) throw new Error(`找不到按钮：${label}`);
  return match;
}

function status() {
  return document.querySelector("[role='status']")?.textContent;
}

const available = {
  status: "available",
  currentVersion: "0.1.0",
  update: { id: "checked-id", version: "0.2.0", notes: "<img src=x> 编辑器改进" },
};

describe("软件更新设置", () => {
  let app: App;

  beforeEach(() => {
    vi.mocked(invoke).mockReset();
    const host = document.createElement("div");
    document.body.append(host);
    app = createApp(SoftwareUpdate, { currentVersion: "0.1.0" });
    app.use(createPinia());
    app.mount(host);
  });

  afterEach(() => {
    app.unmount();
    document.body.replaceChildren();
  });

  it("按需检查，并区分尚未配置渠道和已经是最新版本", async () => {
    vi.mocked(invoke)
      .mockResolvedValueOnce({ status: "unconfigured", currentVersion: "0.1.0" })
      .mockResolvedValueOnce({ status: "current", currentVersion: "0.1.0" });
    expect(invoke).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("当前版本 v0.1.0");

    button("检查更新").click();
    await vi.waitFor(() => expect(status()).toContain("未配置更新渠道"));
    expect(invoke).toHaveBeenCalledExactlyOnceWith("updater_check", undefined);

    button("检查更新").click();
    await vi.waitFor(() => expect(status()).toBe("已是最新版本。"));
    expect(document.body.textContent).not.toContain("下载并安装");
  });

  it("说明以纯文本展示，取消确认不会开始下载", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(available);
    button("检查更新").click();
    await vi.waitFor(() => expect(status()).toBe("有可用更新 v0.2.0"));
    expect(document.querySelector("details p")?.textContent).toContain("<img src=x>");
    expect(document.querySelector("img")).toBeNull();

    button("下载并安装…").click();
    await nextTick();
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("v0.2.0");
    button("暂不更新").click();
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(status()).toBe("有可用更新 v0.2.0");
  });

  it("仅安装已确认的候选，并提示下载进度与安装前的保存失败", async () => {
    let declineInstall!: (error: unknown) => void;
    vi.mocked(invoke)
      .mockResolvedValueOnce(available)
      .mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            declineInstall = reject;
          }),
      );
    button("检查更新").click();
    await vi.waitFor(() => expect(status()).toBe("有可用更新 v0.2.0"));
    button("下载并安装…").click();
    await nextTick();

    const confirm = button("确认安装");
    confirm.click();
    confirm.click();
    await nextTick();
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke).toHaveBeenLastCalledWith("updater_install", {
      id: "checked-id",
      onEvent: expect.any(Object),
    });
    expect(button("检查更新").disabled).toBe(true);
    expect(document.querySelector("progress")?.hasAttribute("value")).toBe(false);

    const args = vi.mocked(invoke).mock.calls[1]?.[1] as {
      onEvent: { onmessage: (event: UpdateEvent) => void };
    };
    args.onEvent.onmessage({ event: "Started", data: { contentLength: 200 } });
    args.onEvent.onmessage({ event: "Progress", data: { chunkLength: 50 } });
    await nextTick();
    expect(document.querySelector("progress")?.value).toBe(25);
    expect(status()).toContain("25%");
    args.onEvent.onmessage({ event: "Finished" });
    await nextTick();
    expect(status()).toBe("正在验证更新并准备安装…");

    declineInstall({ code: "OPERATION_CANCELLED", message: "有窗口未能保存" });
    await vi.waitFor(() =>
      expect(document.querySelector("[role='alert']")?.textContent).toBe(
        "安装更新失败：有窗口未能保存",
      ),
    );
    expect(button("检查更新").disabled).toBe(false);
    expect(document.body.textContent).not.toContain("下载并安装");
  });

  it("显示检查失败原因，并允许重新检查", async () => {
    vi.mocked(invoke)
      .mockRejectedValueOnce({ code: "UNKNOWN", message: "无法连接更新服务器" })
      .mockResolvedValueOnce({ status: "current", currentVersion: "0.1.0" });
    button("检查更新").click();
    await vi.waitFor(() =>
      expect(document.querySelector("[role='alert']")?.textContent).toBe(
        "检查更新失败：无法连接更新服务器",
      ),
    );
    button("检查更新").click();
    await vi.waitFor(() => expect(status()).toBe("已是最新版本。"));
    expect(document.querySelector("[role='alert']")).toBeNull();
  });
});

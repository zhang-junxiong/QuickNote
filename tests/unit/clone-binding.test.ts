import { describe, expect, it, vi } from "vitest";
import {
  runFrozenClone,
  snapshotRemoteForm,
  type RemoteFormSnapshot,
} from "@/features/sync/clone-binding";

function form(): Omit<RemoteFormSnapshot, "workspaceId"> {
  return {
    remoteUrl: "https://example.com/r1.git",
    username: "user-r1",
    token: "token-r1",
    branch: "release",
    deviceName: "PC-R1",
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

describe("克隆绑定冻结发起时的选择", () => {
  it("克隆等待期间把表单从 R1 改为 R2 并切换当前工作区，仍按 R1 绑定新登记 UUID", async () => {
    const values = form();
    // 发起克隆时冻结；之后的表单编辑只影响可编辑对象本身。
    const initiated = snapshotRemoteForm(values, "ws-a");

    const cloneStarted = deferred<void>();
    const cloneResult = deferred<{ path: string }>();
    const clone = vi.fn(() => {
      cloneStarted.resolve();
      return cloneResult.promise;
    });
    const saveConfig = vi.fn(async () => true);
    const register = vi.fn(async () => ({ id: "uuid-new-workspace" }));
    const bind = vi.fn(async () => undefined);

    const pending = runFrozenClone(
      { saveConfig, clone, register, bind },
      initiated,
      "D:/clone-target",
    );
    await cloneStarted.promise;

    // 克隆尚未完成：用户把表单改成 R2，并切回原工作区（由调用方状态变化模拟）。
    values.remoteUrl = "https://example.com/r2.git";
    values.username = "user-r2";
    values.token = "token-r2";
    values.branch = "dev";
    values.deviceName = "PC-R2";

    cloneResult.resolve({ path: "D:/clone-target" });
    expect(await pending).toBe(true);

    expect(saveConfig).toHaveBeenCalledWith(initiated);
    expect(clone).toHaveBeenCalledWith({
      targetPath: "D:/clone-target",
      branch: "release",
      workspaceId: "ws-a",
      expectedRemoteUrl: "https://example.com/r1.git",
    });
    expect(register).toHaveBeenCalledWith("D:/clone-target");
    expect(bind).toHaveBeenCalledTimes(1);
    expect(bind).toHaveBeenCalledWith({
      remoteUrl: "https://example.com/r1.git",
      username: "user-r1",
      branch: "release",
      deviceName: "PC-R1",
      workspaceId: "uuid-new-workspace",
    });
  });

  it("保存配置或刷新状态尚未返回时切到 B，克隆仍使用发起时的 A 与 R1", async () => {
    const initiated = snapshotRemoteForm(form(), "ws-a");
    const workspaceState = { current: "ws-a" };
    const saveStarted = deferred<void>();
    const saveReleased = deferred<void>();
    const saveConfig = vi.fn(async () => {
      saveStarted.resolve();
      await saveReleased.promise;
      return true;
    });
    const clone = vi.fn(async () => ({ path: "D:/clone-target" }));
    const register = vi.fn(async () => ({ id: "uuid-clone" }));
    const bind = vi.fn(async () => undefined);

    const pending = runFrozenClone(
      { saveConfig, clone, register, bind },
      initiated,
      "D:/clone-target",
    );
    await saveStarted.promise;
    // 异步保存/刷新尚未返回时，用户从 A 切到 B。
    workspaceState.current = "ws-b";
    saveReleased.resolve();
    await pending;

    expect(workspaceState.current).toBe("ws-b");
    expect(clone).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-a",
        expectedRemoteUrl: "https://example.com/r1.git",
      }),
    );
    expect(bind).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: "uuid-clone" }));
  });

  it("保存配置失败时不得发出克隆命令", async () => {
    const initiated = snapshotRemoteForm(form(), "ws-a");
    const clone = vi.fn(async () => ({ path: "D:/clone-target" }));
    const started = await runFrozenClone(
      {
        saveConfig: async () => false,
        clone,
        register: async () => ({ id: "uuid" }),
        bind: async () => undefined,
      },
      initiated,
      "D:/clone-target",
    );
    expect(started).toBe(false);
    expect(clone).not.toHaveBeenCalled();
  });

  it("快照归一化空分支与首尾空白，避免把编辑框临时值带入克隆", () => {
    const initiated = snapshotRemoteForm(
      {
        remoteUrl: "  https://example.com/r1.git  ",
        username: "  user-r1 ",
        token: " token ",
        branch: "   ",
        deviceName: " PC ",
      },
      "ws-a",
    );
    expect(initiated).toEqual({
      workspaceId: "ws-a",
      remoteUrl: "https://example.com/r1.git",
      username: "user-r1",
      token: "token",
      branch: "main",
      deviceName: "PC",
    });
  });
});

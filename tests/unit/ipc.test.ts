import { invoke } from "@tauri-apps/api/core";
import { describe, expect, it, vi } from "vitest";
import { ApiError, normalizeApiError } from "@/services/ipc";
import { noteService } from "@/services/note.service";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

describe("normalizeApiError", () => {
  it("保留 Rust 结构化错误 DTO", () => {
    const error = normalizeApiError({
      code: "WORKSPACE_NOT_CONFIGURED",
      message: "请先选择笔记根目录",
      retryable: false,
    });
    expect(error).toBeInstanceOf(ApiError);
    expect(error.code).toBe("WORKSPACE_NOT_CONFIGURED");
    expect(error.message).toBe("请先选择笔记根目录");
    expect(error.retryable).toBe(false);
  });

  it("未知错误码归为 UNKNOWN 并保留原始码", () => {
    const error = normalizeApiError({
      code: "SOMETHING_NEW",
      message: "新错误",
      retryable: true,
    });
    expect(error.code).toBe("UNKNOWN");
    expect(error.details).toContain("SOMETHING_NEW");
    expect(error.retryable).toBe(true);
  });

  it("兼容字符串与 Error 实例", () => {
    expect(normalizeApiError("直接失败").message).toBe("直接失败");
    expect(normalizeApiError(new Error("异常失败")).message).toBe("异常失败");
  });

  it("对未知输入返回可读错误", () => {
    const error = normalizeApiError(null);
    expect(error.code).toBe("UNKNOWN");
    expect(error.message).toBe("未知错误");
  });
});

it("只有 Wiki 来源读取在 note_read IPC 请求中携带 viaWiki", async () => {
  await noteService.read("Inbox/a.md", "ws-a");
  await noteService.read("Inbox/a.md", "ws-a", { viaWiki: true });
  expect(invoke).toHaveBeenNthCalledWith(1, "note_read", {
    relativePath: "Inbox/a.md",
    workspaceId: "ws-a",
  });
  expect(invoke).toHaveBeenNthCalledWith(2, "note_read", {
    relativePath: "Inbox/a.md",
    workspaceId: "ws-a",
    viaWiki: true,
  });
});

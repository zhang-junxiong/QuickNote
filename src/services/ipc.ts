import { invoke } from "@tauri-apps/api/core";
import { ERROR_CODES, type ApiErrorPayload, type ErrorCode } from "@/types/api";

const KNOWN_CODES = new Set<string>(ERROR_CODES);

/** 统一的前端 API 错误。Rust 侧错误 DTO 会被归一化成该类型。 */
export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly details?: string;
  readonly retryable: boolean;

  constructor(payload: ApiErrorPayload) {
    super(payload.message);
    this.name = "ApiError";
    this.code = payload.code;
    this.details = payload.details;
    this.retryable = payload.retryable;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** 兼容 Tauri 的字符串错误、Error 实例和结构化错误 DTO。 */
export function normalizeApiError(raw: unknown): ApiError {
  if (raw instanceof ApiError) return raw;

  if (typeof raw === "string") {
    return new ApiError({
      code: "UNKNOWN",
      message: raw.trim() || "操作失败",
      retryable: false,
    });
  }

  if (raw instanceof Error) {
    return new ApiError({
      code: "UNKNOWN",
      message: raw.message || "操作失败",
      retryable: false,
    });
  }

  if (isRecord(raw)) {
    const rawCode = typeof raw.code === "string" ? raw.code : "UNKNOWN";
    const code = (KNOWN_CODES.has(rawCode) ? rawCode : "UNKNOWN") as ErrorCode;
    const message =
      typeof raw.message === "string" && raw.message.trim() ? raw.message : "操作失败";
    const details =
      typeof raw.details === "string"
        ? raw.details
        : code === "UNKNOWN" && rawCode !== "UNKNOWN"
          ? `原始错误码：${rawCode}`
          : undefined;
    return new ApiError({
      code,
      message,
      details,
      retryable: raw.retryable === true,
    });
  }

  return new ApiError({
    code: "UNKNOWN",
    message: "未知错误",
    retryable: false,
  });
}

/** 所有 Rust 调用的唯一入口，保证错误形态一致。 */
export async function invokeCommand<T>(
  command: string,
  args?: Record<string, unknown>,
): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (error) {
    throw normalizeApiError(error);
  }
}

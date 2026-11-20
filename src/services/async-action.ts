import { ref } from "vue";
import { ApiError, normalizeApiError } from "./ipc";
import { useToastStore } from "@/stores/toast";

/**
 * 统一的异步调用封装：维护 loading / error，并把可读错误展示给用户。
 * 业务错误不应被静默吞掉，因此错误同时写入 error 状态和 Toast。
 */
export function useAsyncAction() {
  const pending = ref(false);
  const error = ref<ApiError | null>(null);
  const toast = useToastStore();

  async function run<T>(
    action: () => Promise<T>,
    options: { successMessage?: string; silentError?: boolean } = {},
  ): Promise<T | undefined> {
    if (pending.value) return undefined;
    pending.value = true;
    error.value = null;
    try {
      const result = await action();
      if (options.successMessage) toast.success(options.successMessage);
      return result;
    } catch (unknownError) {
      const apiError = normalizeApiError(unknownError);
      error.value = apiError;
      if (!options.silentError) {
        toast.error(
          apiError.details ? `${apiError.message}（${apiError.details}）` : apiError.message,
        );
      }
      return undefined;
    } finally {
      pending.value = false;
    }
  }

  return { pending, error, run };
}

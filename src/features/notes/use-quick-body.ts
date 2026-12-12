import { ref, watch } from "vue";
import { normalizeApiError } from "@/services/ipc";
import { searchService } from "@/services/search.service";
import type { SearchHit } from "@/types/api";

// Keep this query independent of the middle pane's current folder and search filters.
export function useQuickBody(
  scope: () => string,
  target: () => { workspaceId: string; root: string } | null | undefined,
  term: () => string,
) {
  const hits = ref<SearchHit[]>([]);
  const busy = ref(false);
  const error = ref("");
  watch(
    [scope, () => target()?.workspaceId, () => target()?.root, term],
    ([mode, id, root, query], _, cancel) => {
      error.value = "";
      hits.value = [];
      busy.value = false;
      if (mode !== "body" || !query || !id || !root) return;
      let cancelled = false;
      busy.value = true;
      const timer = window.setTimeout(async () => {
        try {
          const result = await searchService.query(query, null, 80, id);
          if (!cancelled) hits.value = result.filter((hit) => hit.contentMatch);
        } catch (cause) {
          if (!cancelled) error.value = normalizeApiError(cause).message;
        } finally {
          if (!cancelled) busy.value = false;
        }
      }, 180);
      cancel(() => {
        cancelled = true;
        window.clearTimeout(timer);
      });
    },
    { flush: "sync" },
  );
  return { hits, busy, error };
}

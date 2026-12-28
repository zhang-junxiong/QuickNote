import { ref, watch } from "vue";
import { normalizeApiError } from "@/services/ipc";
import { searchService } from "@/services/search.service";
import type { SearchHit } from "@/types/api";

// Scope is applied in Rust, before the page limit. Keep the middle pane's
// filters independent, including when a user changes queries during paging.
export function useQuickBody(
  scope: () => string,
  target: () => { workspaceId: string; root: string } | null | undefined,
  term: () => string,
) {
  const hits = ref<SearchHit[]>([]);
  const busy = ref(false);
  const error = ref("");
  const hasMore = ref(false);
  const size = 80;
  let offset = 0;
  let generation = 0;

  async function loadMore() {
    const id = target()?.workspaceId;
    if (scope() !== "body" || !id || !term() || busy.value || !hasMore.value) return;
    const request = generation;
    busy.value = true;
    error.value = "";
    try {
      const result = await searchService.query(term(), null, size + 1, id, {
        bodyOnly: true,
        offset,
        caseSensitive: false,
        wholeWord: false,
        regexp: false,
      });
      if (request !== generation) return;
      const seen = new Set(hits.value.map((h) => h.relativePath));
      const page = result.slice(0, size);
      hits.value.push(...page.filter((h) => h.contentMatch && !seen.has(h.relativePath)));
      offset += page.length;
      hasMore.value = result.length > size;
    } catch (cause) {
      if (request === generation) error.value = normalizeApiError(cause).message;
    } finally {
      if (request === generation) busy.value = false;
    }
  }

  watch(
    [scope, () => target()?.workspaceId, () => target()?.root, term],
    ([mode, id, root, query], _, cancel) => {
      error.value = "";
      hits.value = [];
      offset = 0;
      hasMore.value = false;
      busy.value = false;
      if (mode !== "body" || !query || !id || !root) return;
      busy.value = true;
      const timer = window.setTimeout(() => {
        busy.value = false;
        hasMore.value = true;
        void loadMore();
      }, 180);
      cancel(() => {
        generation++;
        window.clearTimeout(timer);
      });
    },
    { flush: "sync" },
  );
  return { hits, busy, error, hasMore, loadMore };
}

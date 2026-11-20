import { invokeCommand } from "./ipc";
import type { SearchHit } from "@/types/api";

export const searchService = {
  query: (query: string, folderRelativePath?: string | null, limit?: number) =>
    invokeCommand<SearchHit[]>("search_query", {
      query,
      folderRelativePath: folderRelativePath ?? null,
      limit: limit ?? null,
    }),
  rebuildIndex: () => invokeCommand<number>("search_rebuild_index"),
};

import { invokeCommand } from "./ipc";
import type { SearchHit, SearchOptions } from "@/types/api";

export function searchKeyword(keyword: string, { regexp }: SearchOptions): string {
  return regexp ? keyword : keyword.trim();
}

export const searchService = {
  query: (
    query: string,
    folderRelativePath?: string | null,
    limit?: number,
    workspaceId?: string | null,
    options?: SearchOptions & { bodyOnly?: boolean; offset?: number },
  ) =>
    invokeCommand<SearchHit[]>("search_query", {
      query,
      folderRelativePath: folderRelativePath ?? null,
      limit: limit ?? null,
      workspaceId: workspaceId ?? null,
      ...(options &&
      (options.caseSensitive ||
        options.wholeWord ||
        options.regexp ||
        options.bodyOnly ||
        options.offset)
        ? { options }
        : {}),
    }),
  rebuildIndex: (workspaceId?: string | null) =>
    invokeCommand<number>("search_rebuild_index", { workspaceId: workspaceId ?? null }),
};

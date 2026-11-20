import { invokeCommand } from "./ipc";

export const searchService = {
  query: (query: string) => invokeCommand<unknown[]>("search_query", { query }),
  rebuildIndex: () => invokeCommand<void>("search_rebuild_index"),
};

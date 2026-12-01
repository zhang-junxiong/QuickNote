import { shallowRef } from "vue";

export const wikiUnsavedMessage = "Wiki 有未保存的编辑，请先保存或放弃修改";
export const wikiBusyMessage = "Wiki 正在处理，请稍候";

const activeGuard = shallowRef<() => string | undefined>();

export function registerWikiWorkGuard(guard: () => string | undefined): () => void {
  activeGuard.value = guard;
  return () => {
    if (activeGuard.value === guard) activeGuard.value = undefined;
  };
}

export function wikiWorkBlockReason(): string | undefined {
  return activeGuard.value?.();
}

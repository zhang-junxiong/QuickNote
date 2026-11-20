import { defineStore } from "pinia";
import { ref } from "vue";

export type ToastKind = "success" | "error" | "info";

export interface ToastItem {
  id: number;
  kind: ToastKind;
  message: string;
}

let nextId = 1;

export const useToastStore = defineStore("toast", () => {
  const items = ref<ToastItem[]>([]);

  function remove(id: number) {
    items.value = items.value.filter((item) => item.id !== id);
  }

  function push(kind: ToastKind, message: string, durationMs = 4200) {
    const id = nextId;
    nextId += 1;
    items.value = [...items.value, { id, kind, message }];
    window.setTimeout(() => remove(id), durationMs);
  }

  function success(message: string) {
    push("success", message);
  }

  function error(message: string) {
    push("error", message, 6000);
  }

  function info(message: string) {
    push("info", message);
  }

  return { items, push, remove, success, error, info };
});

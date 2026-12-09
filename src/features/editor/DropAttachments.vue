<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref, shallowRef } from "vue";
import { listen } from "@tauri-apps/api/event";
import BaseDialog from "@/components/ui/BaseDialog.vue";
import { invokeCommand, normalizeApiError } from "@/services/ipc";
import { useToastStore } from "@/stores/toast";
import type { DeferredInsertion } from "./editor-adapter";

const props = defineProps<{
  workspaceId: string | null;
  workspaceRoot: string | null;
  notePath: string | null;
  capture: (point: { x: number; y: number }) => DeferredInsertion | null;
  available: () => boolean;
}>();
interface Target {
  workspaceId: string;
  workspaceRoot: string;
  notePath: string;
}
interface FilePlan {
  name: string;
  relativePath: string;
  copy: boolean;
  bytes: number;
  markdown: string;
}
interface Selection {
  ticket: string;
  target: Target;
  insertion: DeferredInsertion;
  files: FilePlan[];
}
const toast = useToastStore();
const selection = shallowRef<Selection | null>(null);
const busy = ref(false);
let alive = true;
let stop: (() => void) | undefined;
function invoke(ticket: string, target: Target, action: "preview" | "copy" | "commit" | "discard") {
  return invokeCommand<FilePlan[]>("note_attachment_drop", { ticket, target, action });
}
function current(pick: Selection) {
  return (
    alive &&
    props.available() &&
    pick.target.notePath === props.notePath &&
    pick.target.workspaceId === props.workspaceId &&
    pick.target.workspaceRoot === props.workspaceRoot &&
    pick.insertion.current()
  );
}
async function discard(pick: Selection) {
  try {
    await invoke(pick.ticket, pick.target, "discard");
  } catch (error) {
    toast.error(normalizeApiError(error).message);
  }
}
async function cancel() {
  if (busy.value || !selection.value) return;
  const pick = selection.value;
  selection.value = null;
  await discard(pick);
}
async function confirm() {
  const pick = selection.value;
  if (!pick || busy.value) return;
  busy.value = true;
  let inserted = false;
  try {
    if (!current(pick)) throw new Error("笔记或光标已变化，请重新拖入附件");
    const files = await invoke(pick.ticket, pick.target, "copy");
    if (current(pick)) {
      inserted = true;
      inserted = pick.insertion.insert(
        "\n" + files.map((file) => file.markdown).join("\n\n") + "\n",
      );
    }
    if (!inserted) throw new Error("笔记已变化，请重新拖入附件");
  } catch (error) {
    toast.error(normalizeApiError(error).message);
  } finally {
    try {
      await invoke(pick.ticket, pick.target, inserted ? "commit" : "discard");
    } catch (error) {
      toast.error(normalizeApiError(error).message);
    }
    busy.value = false;
    selection.value = null;
  }
}
onMounted(async () => {
  const unlisten = await listen<{ ticket: string; x: number; y: number }>(
    "quicknote-attachment-drop",
    async ({ payload }) => {
      if (
        busy.value ||
        selection.value ||
        !props.available() ||
        !props.notePath ||
        !props.workspaceId ||
        !props.workspaceRoot
      )
        return;
      const target = {
        notePath: props.notePath,
        workspaceId: props.workspaceId,
        workspaceRoot: props.workspaceRoot,
      };
      const insertion = props.capture({
        x: payload.x / window.devicePixelRatio,
        y: payload.y / window.devicePixelRatio,
      });
      if (!insertion) return;
      const pick = { ticket: payload.ticket, target, insertion, files: [] as FilePlan[] };
      busy.value = true;
      try {
        pick.files = await invoke(pick.ticket, target, "preview");
        if (current(pick)) selection.value = pick;
        else await discard(pick);
      } catch (error) {
        toast.error(normalizeApiError(error).message);
      } finally {
        busy.value = false;
      }
    },
  ).catch(() => null); // Browser previews have no Tauri host.
  if (!unlisten) return;
  if (alive) stop = unlisten;
  else unlisten();
});
onBeforeUnmount(() => {
  alive = false;
  stop?.();
  if (!busy.value && selection.value) void discard(selection.value);
});
</script>

<template>
  <BaseDialog v-if="selection" :open="true" title="插入附件" @close="cancel">
    <p>将以下附件链接插入 {{ selection.target.notePath }}。复制的文件会放在笔记旁。</p>
    <ul class="attachment-paths">
      <li v-for="file in selection.files" :key="file.relativePath">
        <strong>{{ file.copy ? "复制到" : "引用已有文件" }}</strong> {{ file.relativePath }}
      </li>
    </ul>
    <template #footer>
      <button class="btn" type="button" :disabled="busy" @click="cancel">取消</button>
      <button class="btn btn-primary" type="button" :disabled="busy" @click="confirm">
        确认并插入
      </button>
    </template>
  </BaseDialog>
</template>
<style scoped>
.attachment-paths {
  max-height: 40vh;
  overflow: auto;
  overflow-wrap: anywhere;
}
</style>

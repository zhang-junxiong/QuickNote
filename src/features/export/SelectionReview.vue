<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from "vue";
import BaseDialog from "@/components/ui/BaseDialog.vue";
import FileReview from "@/components/ui/FileReview.vue";
import { invokeCommand, normalizeApiError } from "@/services/ipc";
import { useNoteSessionStore } from "@/stores/note-session";
import { useToastStore } from "@/stores/toast";
import { useWorkspaceStore } from "@/stores/workspace";

type Selection = { workspaceId: string; workspaceRoot: string; paths: string[] };
interface Preview {
  notes: string[];
  attachments: string[];
  unavailable: string[];
  unselected: string[];
  externalSources: string[];
  sameNames: string[];
  totalBytes: number;
  revision: string;
}

const props = defineProps<{ source: Selection }>();
const emit = defineEmits<{ close: []; done: [] }>();
const workspace = useWorkspaceStore();
const session = useNoteSessionStore();
const toast = useToastStore();
const plan = shallowRef<Preview | null>(null);
const busy = ref(false);
const error = ref("");
const selected = new Set(props.source.paths.map((p) => p.toLowerCase()));
const changed = computed(
  () =>
    session.openSessions.some(
      (tab) =>
        tab.workspaceId === props.source.workspaceId &&
        selected.has(tab.path.toLowerCase()) &&
        tab.dirty,
    ) ||
    (session.workspaceId === props.source.workspaceId &&
      session.path &&
      selected.has(session.path.toLowerCase()) &&
      (session.dirty || session.conflict || session.saveError)),
);
let alive = true;
onBeforeUnmount(() => {
  alive = false;
});
function current() {
  return (
    alive &&
    workspace.currentWorkspaceId === props.source.workspaceId &&
    workspace.root === props.source.workspaceRoot
  );
}
async function run(save = false) {
  if (!current() || busy.value || session.exitLocked || changed.value) return;
  const revision = plan.value?.revision;
  if (save && !revision) return;
  busy.value = true;
  error.value = "";
  try {
    const source = props.source;
    if (save) {
      const path = await invokeCommand<string | null>("portable_selection_save", {
        source,
        revision,
      });
      if (path && current()) {
        toast.success("交付包已保存到 " + path);
        emit("done");
      }
    } else {
      plan.value = null;
      const result = await invokeCommand<Preview>("portable_selection_preview", { source });
      if (current()) plan.value = result;
    }
  } catch (reason) {
    plan.value = null;
    error.value = normalizeApiError(reason).message;
  } finally {
    busy.value = false;
  }
}
onMounted(() => void run());
</script>

<template>
  <BaseDialog
    open
    title="核对多篇笔记交付包"
    width="610px"
    :dismissible="!busy"
    @close="emit('close')"
  >
    <section class="selection-review">
      <p v-if="changed" role="alert" class="warning">
        所选笔记有未保存的内容或冲突，请先处理后重新预览。
      </p>
      <p v-if="error" role="alert" class="warning">{{ error }}</p>
      <p v-if="busy" role="status">{{ plan ? "等待保存并复核文件…" : "正在检查笔记和附件…" }}</p>
      <template v-if="plan">
        <strong
          >{{ plan.notes.length }} 篇笔记 · {{ plan.attachments.length }} 个附件 ·
          {{ plan.totalBytes.toLocaleString("zh-CN") }} 字节（压缩前）</strong
        >
        <p>
          仅打包已保存的文件，保留原文和目录结构。未选中的笔记、其他无关文件和恢复草稿均不加入。请检查原文中是否有不宜分享的信息。
        </p>
        <FileReview label="选中的笔记" :paths="plan.notes" expanded />
        <FileReview label="随包附件（已去重）" :paths="plan.attachments" expanded />
        <FileReview
          v-if="plan.sameNames.length"
          label="同名附件（按原目录分别保留）"
          :paths="plan.sameNames"
        />
        <div
          v-if="plan.unavailable.length || plan.unselected.length || plan.externalSources.length"
          class="warning"
        >
          <p>以下链接保留在原文中，目标文件未打包。收件人可能无法直接打开。</p>
          <FileReview
            v-if="plan.unavailable.length"
            label="缺失、无法读取或不支持的链接"
            :paths="plan.unavailable"
            expanded
          />
          <FileReview
            v-if="plan.unselected.length"
            label="链接到未选中的笔记"
            :paths="plan.unselected"
            expanded
          />
          <FileReview
            v-if="plan.externalSources.length"
            label="含外部地址或越界路径的笔记"
            :paths="plan.externalSources"
            expanded
          />
        </div>
      </template>
    </section>
    <template #footer>
      <button class="btn" :disabled="busy" @click="emit('close')">返回选择</button>
      <button class="btn" :disabled="busy || !!changed || session.exitLocked" @click="run()">
        重新预览
      </button>
      <button
        v-if="plan"
        class="btn btn-primary"
        :disabled="busy || !!changed || session.exitLocked"
        @click="run(true)"
      >
        确认另存 ZIP…
      </button>
    </template>
  </BaseDialog>
</template>

<style scoped>
.selection-review {
  line-height: 1.6;
  font-size: 13px;
  overflow-wrap: anywhere;
}
p {
  margin: 6px 0 10px;
}
.warning {
  color: var(--color-warning);
  margin-top: 10px;
}
</style>

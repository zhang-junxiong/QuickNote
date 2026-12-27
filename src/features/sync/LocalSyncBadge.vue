<script setup lang="ts">
import { computed, shallowRef, watch } from "vue";
import { invokeCommand } from "@/services/ipc";
import { useWorkspaceStore } from "@/stores/workspace";
import { useNoteSessionStore } from "@/stores/note-session";
import AppIcon from "@/components/ui/AppIcon.vue";

interface Overview {
  kind: "unbound" | "whole" | "team" | "disabled" | "paused";
  lastSuccess: string | null;
  failed: boolean;
}
const workspace = useWorkspaceStore();
const session = useNoteSessionStore();
const snapshot = shallowRef<Overview | null>(null);
const unavailable = shallowRef(false);
watch(
  [() => workspace.currentWorkspaceId, () => workspace.root],
  async ([workspaceId, expectedWorkspaceRoot], _, cancel) => {
    let valid = true;
    cancel(() => {
      valid = false;
    });
    snapshot.value = null;
    unavailable.value = false;
    if (!workspaceId || !expectedWorkspaceRoot) return;
    try {
      const value = await invokeCommand<Overview>("sync_local_overview", {
        workspaceId,
        expectedWorkspaceRoot,
      });
      if (valid) snapshot.value = value;
    } catch {
      if (valid) unavailable.value = true;
    }
  },
  { immediate: true },
);
const status = computed<{ label: string; time?: string }>(() => {
  const value = snapshot.value;
  if (!value) return { label: unavailable.value ? "同步状态不可用" : "读取同步状态…" };
  if (value.kind === "unbound") return { label: "未配置同步" };
  if (value.kind === "disabled") return { label: "同步已关闭" };
  if (value.kind === "paused") return { label: "同步已暂停" };
  if (value.failed) return { label: "上次同步失败" };
  const last = value.lastSuccess ? new Date(value.lastSuccess) : null;
  if (!last || !Number.isFinite(last.getTime())) return { label: "尚未同步" };
  return {
    label: "上次同步 " + last.toLocaleDateString("zh-CN", { month: "2-digit", day: "2-digit" }),
    time: last.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false }),
  };
});
const failed = computed(() => snapshot.value?.kind === "whole" && snapshot.value.failed);
const fullLabel = computed(() => [status.value.label, status.value.time].filter(Boolean).join(" "));
</script>
<template>
  <RouterLink
    class="sync-badge"
    :class="{ failed }"
    :to="snapshot?.kind === 'team' ? '/sync?tab=team-directory' : '/sync'"
    :aria-label="fullLabel"
    :title="fullLabel + '。未自动检查远端，点击查看同步详情'"
    @click="session.exitLocked && $event.preventDefault()"
  >
    <AppIcon :name="failed ? 'cloud-alert' : 'sync'" :size="15" />
    <span>{{ status.label }}</span>
    <span v-if="status.time" class="sync-time">{{ " " + status.time }}</span>
  </RouterLink>
</template>
<style scoped>
.sync-badge {
  display: flex;
  gap: 4px;
  align-items: center;
  text-decoration: none;
  color: var(--color-text-muted);
  white-space: nowrap;
  flex-shrink: 0;
}
.sync-badge:hover {
  color: var(--color-accent);
}
.sync-badge.failed {
  color: var(--color-danger);
}
@media (max-width: 540px) {
  .sync-time {
    display: none;
  }
}
</style>

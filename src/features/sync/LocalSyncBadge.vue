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
const label = computed(() => {
  const value = snapshot.value;
  if (!value) return unavailable.value ? "同步状态不可用" : "读取同步状态…";
  if (value.kind === "unbound") return "未配置同步";
  if (value.kind === "disabled") return "同步已关闭";
  if (value.kind === "paused") return "同步已暂停";
  if (value.failed) return "上次同步失败";
  const last = value.lastSuccess ? new Date(value.lastSuccess) : null;
  return last && Number.isFinite(last.getTime())
    ? "上次同步 " +
        last.toLocaleString("zh-CN", {
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
          hour12: false,
        })
    : "尚未同步";
});
</script>
<template>
  <RouterLink
    class="sync-badge"
    :class="{ failed: snapshot?.failed && snapshot.kind === 'whole' }"
    :to="snapshot?.kind === 'team' ? '/sync?tab=team-directory' : '/sync'"
    :title="label + '。未自动检查远端，点击查看同步详情'"
    @click="session.exitLocked && $event.preventDefault()"
  >
    <AppIcon name="sync" :size="13" /><span>{{ label }}</span>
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
  .sync-badge span {
    display: none;
  }
}
</style>

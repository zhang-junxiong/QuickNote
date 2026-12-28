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
  previewFailed?: boolean;
  cancelled?: boolean;
  lastAttempt?: string | null;
  fileIncluded?: boolean | null;
}
const workspace = useWorkspaceStore();
const session = useNoteSessionStore();
const snapshot = shallowRef<Overview | null>(null);
const unavailable = shallowRef(false);
watch(
  [
    () => workspace.currentWorkspaceId,
    () => workspace.root,
    () => (session.workspaceId === workspace.currentWorkspaceId ? session.path : null),
  ],
  async ([workspaceId, expectedWorkspaceRoot, notePath], _, cancel) => {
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
        notePath: notePath || null,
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
  if (value.previewFailed) return { label: "上次预览失败" };
  if (value.cancelled) return { label: "上次同步已取消" };
  if (value.failed) return { label: "上次同步失败" };
  const last = value.lastSuccess ? new Date(value.lastSuccess) : null;
  if (!last || !Number.isFinite(last.getTime())) return { label: "尚未同步" };
  return {
    label: "上次同步 " + last.toLocaleDateString("zh-CN", { month: "2-digit", day: "2-digit" }),
    time: last.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false }),
  };
});
const failed = computed(
  () => ["whole", "team"].includes(snapshot.value?.kind ?? "") && snapshot.value?.failed,
);
function localTime(value?: string | null) {
  if (!value) return "";
  const time = new Date(value);
  if (!Number.isFinite(time.getTime())) return "";
  return time.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}
const detail = computed(() => {
  const value = snapshot.value;
  if (!value || value.kind === "unbound") return "";
  const lines: string[] = [];
  const last = localTime(value.lastSuccess);
  const attempted = localTime(value.lastAttempt);
  if (attempted && (failed.value || value.cancelled))
    lines.push(status.value.label + " " + attempted);
  if (last) lines.push("工作区上次成功 " + last);
  if (session.path) {
    lines.push(
      value.fileIncluded == null
        ? "本篇同步范围待检查"
        : value.fileIncluded
          ? "本篇在所选目录范围内，远端版本待检查"
          : "本篇不在同步范围内",
    );
  }
  return lines.join("。");
});
const fullLabel = computed(() => [status.value.label, status.value.time].filter(Boolean).join(" "));
</script>
<template>
  <RouterLink
    class="sync-badge"
    :class="{ failed }"
    :to="snapshot?.kind === 'team' ? '/sync?tab=team-directory' : '/sync'"
    :aria-label="[fullLabel, detail].filter(Boolean).join('。')"
    :title="[fullLabel + '。未自动检查远端，点击查看同步详情', detail].filter(Boolean).join('。')"
    @click="session.exitLocked && $event.preventDefault()"
  >
    <AppIcon :name="failed ? 'cloud-alert' : 'sync'" :size="15" />
    <span>{{ status.label }}</span>
    <span v-if="snapshot?.fileIncluded === false && session.path" class="scope-warning"
      >本篇在范围外</span
    >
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
.scope-warning {
  color: var(--color-warning);
}
@media (max-width: 960px) {
  .scope-warning {
    display: none;
  }
}
@media (max-width: 540px) {
  .sync-time {
    display: none;
  }
}
</style>

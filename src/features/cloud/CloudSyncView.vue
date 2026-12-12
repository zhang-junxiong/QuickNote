<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import CloudAccounts from "@/features/cloud/CloudAccounts.vue";
import ExistingLibrary from "@/features/sync/ExistingLibrary.vue";
import SyncCenter from "@/features/sync/SyncCenter.vue";
import TeamDirectorySync from "@/features/sync/TeamDirectorySync.vue";
import { normalizeApiError } from "@/services/ipc";
import { teamSyncService } from "@/services/team-sync.service";
import { useWorkspaceStore } from "@/stores/workspace";
import type { TeamBinding } from "@/types/api";

type CloudSyncTab = "sync" | "accounts" | "team-directory" | "open";

const route = useRoute();
const router = useRouter();
const workspace = useWorkspaceStore();
const teamBinding = ref<TeamBinding | null>(null);
const loadingTeamBinding = ref(false);
const teamBindingError = ref("");
const teamBusy = ref(false);
const retry = ref(0);
const tab = computed<CloudSyncTab>(() =>
  route.query.tab === "accounts" ||
  route.query.tab === "team-directory" ||
  route.query.tab === "open"
    ? route.query.tab
    : "sync",
);

watch(
  [() => workspace.currentWorkspaceId, () => workspace.root, tab, retry],
  async ([workspaceId], _previous, onCleanup) => {
    let active = true;
    onCleanup(() => {
      active = false;
    });
    teamBinding.value = null;
    teamBindingError.value = "";
    loadingTeamBinding.value = Boolean(workspaceId);
    if (!workspaceId) return;
    try {
      const binding = await teamSyncService.binding(workspaceId);
      if (active) teamBinding.value = binding;
    } catch (error) {
      if (active) teamBindingError.value = normalizeApiError(error).message;
    } finally {
      if (active) loadingTeamBinding.value = false;
    }
  },
  { immediate: true },
);

onMounted(() => {
  if (!workspace.status) void workspace.refreshStatus();
});

/** 标签页只改查询参数，避免在浏览器历史中堆积中间状态。 */
function setTab(next: CloudSyncTab) {
  if (teamBusy.value) return;
  void router.replace({
    path: "/sync",
    query: next === "sync" ? {} : { tab: next },
  });
}
</script>

<template>
  <div class="cloud-sync-page">
    <header class="cloud-sync-header">
      <h1>云同步</h1>
      <div class="cloud-sync-actions">
        <button
          v-if="tab !== 'open'"
          class="btn open-library"
          :disabled="teamBusy"
          @click="setTab('open')"
        >
          在这台电脑打开已有笔记库
        </button>
        <RouterLink v-if="!teamBusy" class="btn" to="/">返回笔记</RouterLink>
        <button v-else type="button" class="btn" disabled>返回笔记</button>
      </div>
    </header>

    <nav class="cloud-sync-tabs" role="tablist" aria-label="云同步分区">
      <button
        v-if="!teamBinding"
        type="button"
        role="tab"
        :aria-selected="tab === 'sync'"
        :class="{ active: tab === 'sync' }"
        :disabled="teamBusy"
        @click="setTab('sync')"
      >
        同步
      </button>
      <button
        type="button"
        role="tab"
        :aria-selected="tab === 'team-directory' || (tab === 'sync' && !!teamBinding)"
        :class="{ active: tab === 'team-directory' || (tab === 'sync' && !!teamBinding) }"
        :disabled="teamBusy"
        @click="setTab('team-directory')"
      >
        团队目录
      </button>
      <button
        type="button"
        role="tab"
        :aria-selected="tab === 'accounts'"
        :class="{ active: tab === 'accounts' }"
        :disabled="teamBusy"
        @click="setTab('accounts')"
      >
        账号与仓库
      </button>
    </nav>

    <div class="cloud-sync-body">
      <ExistingLibrary v-if="tab === 'open'" @busy-change="teamBusy = $event" />
      <CloudAccounts
        v-else-if="tab === 'accounts'"
        embedded
        :legacy-controls="!loadingTeamBinding && !teamBinding && !teamBindingError"
      />
      <p v-else-if="loadingTeamBinding" class="muted" role="status">正在读取团队目录绑定…</p>
      <section v-else-if="teamBindingError" class="panel cloud-sync-notice">
        <p role="alert">{{ teamBindingError }}</p>
        <button type="button" class="btn" @click="retry += 1">重新读取</button>
      </section>
      <TeamDirectorySync
        v-else-if="tab === 'team-directory' || teamBinding"
        :key="workspace.currentWorkspaceId ?? ''"
        :binding="teamBinding"
        @binding-change="teamBinding = $event"
        @busy-change="teamBusy = $event"
      />
      <SyncCenter v-else embedded @busy-change="teamBusy = $event" />
    </div>
  </div>
</template>

<style scoped>
.cloud-sync-page {
  display: flex;
  height: 100vh;
  flex-direction: column;
  background: var(--color-bg);
}

.cloud-sync-page:has(.sync-setup) .open-library {
  display: none;
}

.cloud-sync-header {
  display: flex;
  flex-shrink: 0;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-4);
  padding: var(--space-5) var(--space-5) var(--space-3);
}

.cloud-sync-header h1 {
  margin: 0 0 4px;
  font-size: 22px;
}
.cloud-sync-actions {
  display: flex;
  gap: var(--space-2);
  flex-wrap: wrap;
}

.cloud-sync-header p {
  margin: 0;
}

.cloud-sync-tabs {
  display: flex;
  flex-shrink: 0;
  gap: 4px;
  padding: 0 var(--space-5);
  border-bottom: 1px solid var(--color-border);
}

.cloud-sync-tabs button {
  margin-bottom: -1px;
  padding: 8px 14px;
  border: 0;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: var(--color-text-muted);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}

.cloud-sync-tabs button:hover {
  color: var(--color-text);
}

.cloud-sync-tabs button.active {
  border-bottom-color: var(--color-accent);
  color: var(--color-accent);
  font-weight: 600;
}

.cloud-sync-body {
  flex: 1;
  min-height: 0;
  padding: var(--space-4) var(--space-5) var(--space-5);
  overflow-y: auto;
}

.cloud-sync-notice {
  padding: var(--space-4);
}
</style>

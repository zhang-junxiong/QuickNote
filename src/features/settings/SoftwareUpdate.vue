<script setup lang="ts">
import { computed, ref } from "vue";
import BaseDialog from "@/components/ui/BaseDialog.vue";
import { useUpdaterStore } from "./update-state";

defineProps<{ currentVersion: string }>();
const updater = useUpdaterStore();
const confirmingId = ref<string | null>(null);
const confirmedOffer = computed(() =>
  updater.offer?.id === confirmingId.value ? updater.offer : null,
);

const status = computed(() => {
  switch (updater.activity) {
    case "checking":
      return "正在检查更新…";
    case "downloading":
      return updater.percent === null ? "正在下载更新…" : `正在下载更新（${updater.percent}%）`;
    case "preparing":
      return "正在验证更新并准备安装…";
    case "installing":
      return "安装程序已启动";
    default:
      if (updater.checkStatus === "unconfigured") return "此版本未配置更新渠道。";
      if (updater.checkStatus === "current") return "已是最新版本。";
      if (updater.offer) return `有可用更新 v${updater.offer.version}`;
      return "";
  }
});

function confirmInstall() {
  const id = confirmedOffer.value?.id;
  confirmingId.value = null;
  if (id) void updater.install(id);
}
</script>

<template>
  <div class="row wrap">
    <span>当前版本 v{{ updater.currentVersion || currentVersion }}</span>
    <button class="btn" type="button" :disabled="updater.busy" @click="updater.check()">
      检查更新
    </button>
    <button
      v-if="updater.offer"
      class="btn btn-primary"
      type="button"
      @click="confirmingId = updater.offer.id"
    >
      下载并安装…
    </button>
  </div>

  <p v-if="status" class="update-status muted" role="status">{{ status }}</p>
  <p v-if="updater.error" class="update-error" role="alert">{{ updater.error }}</p>
  <progress
    v-if="updater.activity === 'downloading'"
    class="update-progress"
    aria-label="更新下载进度"
    :value="updater.percent ?? undefined"
    :max="100"
  />
  <details v-if="updater.offer?.notes" class="update-notes">
    <summary>更新说明</summary>
    <p>{{ updater.offer.notes }}</p>
  </details>

  <BaseDialog
    :open="confirmedOffer !== null"
    title="安装 QuickNote 更新"
    @close="confirmingId = null"
  >
    <p>安装 v{{ confirmedOffer?.version }} 前，QuickNote 会先保存打开的文档，再关闭窗口。</p>
    <template #footer>
      <button class="btn" type="button" @click="confirmingId = null">暂不更新</button>
      <button class="btn btn-primary" type="button" @click="confirmInstall">确认安装</button>
    </template>
  </BaseDialog>
</template>

<style scoped>
.update-status,
.update-error,
.update-notes,
.update-progress {
  margin: var(--space-3) 0 0;
}

.update-error {
  color: var(--color-danger);
}

.update-progress {
  width: min(100%, 360px);
  accent-color: var(--color-accent);
}

.update-notes summary {
  cursor: pointer;
}

.update-notes p {
  max-height: 200px;
  overflow: auto;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
</style>

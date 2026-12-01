import { defineStore } from "pinia";
import { computed, ref, shallowRef } from "vue";
import { normalizeApiError } from "@/services/ipc";
import { updaterService, type AvailableUpdate, type UpdateEvent } from "@/services/updater.service";

type Activity = "checking" | "downloading" | "preparing" | "installing";
type CheckStatus = "current" | "unconfigured" | null;

export const useUpdaterStore = defineStore("software-update", () => {
  const currentVersion = ref("");
  const offer = shallowRef<AvailableUpdate | null>(null);
  const checkStatus = ref<CheckStatus>(null);
  const activity = ref<Activity | null>(null);
  const error = ref("");
  const downloaded = ref(0);
  const contentLength = ref<number | null>(null);

  const busy = computed(() => activity.value !== null);
  const percent = computed(() => {
    if (contentLength.value === null) return null;
    return Math.floor(Math.min(100, (downloaded.value / contentLength.value) * 100));
  });

  async function check() {
    if (busy.value) return;
    offer.value = null;
    checkStatus.value = null;
    error.value = "";
    activity.value = "checking";
    try {
      const result = await updaterService.check();
      currentVersion.value = result.currentVersion;
      if (result.status === "available") offer.value = result.update;
      else checkStatus.value = result.status;
    } catch (cause) {
      error.value = `检查更新失败：${normalizeApiError(cause).message}`;
    } finally {
      activity.value = null;
    }
  }

  function onProgress(event: UpdateEvent) {
    if (activity.value !== "downloading") return;
    if (event.event === "Started") {
      const length = event.data.contentLength ?? 0;
      contentLength.value = Number.isSafeInteger(length) && length > 0 ? length : null;
    } else if (event.event === "Progress") {
      const length = event.data.chunkLength;
      if (Number.isSafeInteger(length) && length > 0) downloaded.value += length;
    } else if (event.event === "Finished") {
      activity.value = "preparing";
    }
  }

  async function install(id: string) {
    if (busy.value || offer.value?.id !== id) return;
    offer.value = null;
    error.value = "";
    downloaded.value = 0;
    contentLength.value = null;
    activity.value = "downloading";
    try {
      await updaterService.install(id, onProgress);
      activity.value = "installing";
    } catch (cause) {
      error.value = `安装更新失败：${normalizeApiError(cause).message}`;
      activity.value = null;
    }
  }

  return { currentVersion, offer, checkStatus, activity, busy, percent, error, check, install };
});

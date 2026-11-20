<script setup lang="ts">
import { onMounted } from "vue";
import { useAppStore } from "@/stores/app";
import ToastHost from "@/components/feedback/ToastHost.vue";
import WorkspacePreviewDialog from "@/features/notes/WorkspacePreviewDialog.vue";

const app = useAppStore();

onMounted(() => {
  void app.initialize();
});
</script>

<template>
  <RouterView />
  <WorkspacePreviewDialog />
  <ToastHost />
</template>

<script setup lang="ts">
import { onMounted } from "vue";
import { useAppStore } from "@/stores/app";
import ToastHost from "@/components/feedback/ToastHost.vue";

const app = useAppStore();

onMounted(() => {
  void app.initialize();
});
</script>

<template>
  <RouterView />
  <ToastHost />
</template>

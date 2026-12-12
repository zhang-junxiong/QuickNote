<script setup lang="ts">
import { ref } from "vue";
import OrganizeDialog from "./OrganizeDialog.vue";
defineProps<{ path: string; menuItem?: boolean }>();
const opened = ref(false);
</script>
<template>
  <button
    class="btn"
    type="button"
    :role="menuItem ? 'menuitem' : undefined"
    title="查看哪些笔记链接到本文"
    @click="opened = true"
  >
    反向链接
  </button>
  <OrganizeDialog
    v-if="opened"
    :request="{ mode: 'links', paths: [path] }"
    @close="opened = false"
  />
</template>

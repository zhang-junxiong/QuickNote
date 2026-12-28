<script setup lang="ts">
import { computed, ref, watch } from "vue";

const props = defineProps<{ label: string; paths: string[]; expanded?: boolean }>();
const size = 60;
const query = ref("");
const page = ref(0);
const filtered = computed(() => {
  const text = query.value.trim().toLowerCase();
  return text ? props.paths.filter((path) => path.toLowerCase().includes(text)) : props.paths;
});
watch(filtered, () => {
  page.value = 0;
});
const visible = computed(() => filtered.value.slice(page.value * size, (page.value + 1) * size));
</script>
<template>
  <details class="file-review" :open="expanded && paths.length > 0">
    <summary>{{ label }} · {{ paths.length }}</summary>
    <div v-if="paths.length > size" class="row wrap">
      <input v-model="query" type="search" placeholder="筛选文件名" :aria-label="'筛选' + label" />
      <button class="btn" :disabled="!page" @click="page--">上一页</button>
      <span>{{ page + 1 }} / {{ Math.max(1, Math.ceil(filtered.length / size)) }}</span>
      <button class="btn" :disabled="(page + 1) * size >= filtered.length" @click="page++">
        下一页
      </button>
    </div>
    <ul v-if="visible.length">
      <li v-for="(path, i) in visible" :key="i">{{ path }}</li>
    </ul>
    <p v-else class="muted">没有匹配的文件</p>
  </details>
</template>
<style scoped>
.file-review {
  font-size: 13px;
  line-height: 1.65;
  overflow-wrap: anywhere;
  min-width: 0;
}
summary {
  cursor: pointer;
  font-weight: 600;
  padding: 4px 0;
}
ul {
  list-style: none;
  background: var(--color-surface);
  max-height: min(24vh, 200px);
  padding: 6px 10px;
  margin: 3px 0 8px;
  overflow: auto;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
}
input {
  min-width: 0;
  max-width: 100%;
  flex: 1 1 120px;
}
.row {
  flex-wrap: wrap;
}
</style>

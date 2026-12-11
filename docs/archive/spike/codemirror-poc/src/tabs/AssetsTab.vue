<script setup lang="ts">
import { onMounted, ref } from "vue";
import { api, PocError, type AssetInfo } from "../lib/api";

const last = ref<AssetInfo | null>(null);
const assets = ref<string[]>([]);
const error = ref("");

async function saveImage() {
  error.value = "";
  try {
    last.value = await api.saveClipboardImage();
    await refresh();
  } catch (err) {
    error.value = `${(err as PocError).code}：${(err as PocError).message}`;
  }
}

async function refresh() {
  try {
    assets.value = await api.listAssets();
  } catch (err) {
    error.value = (err as PocError).message;
  }
}

onMounted(refresh);
</script>

<template>
  <section class="stack">
    <div class="panel">
      <h2>剪贴板图片 → 本地附件</h2>
      <div class="row">
        <button class="primary" @click="saveImage">从剪贴板保存图片</button>
        <button @click="refresh">刷新附件列表</button>
      </div>
      <p v-if="last" class="muted">
        相对路径：<code>{{ last.relative_path }}</code><br />
        Markdown：<code>{{ last.markdown }}</code><br />
        绝对路径：<code>{{ last.absolute_path }}</code>
      </p>
      <p v-if="error" class="error-text">{{ error }}</p>
    </div>

    <div class="panel">
      <h2>附件列表（{{ assets.length }}）</h2>
      <ul class="log">
        <li v-for="a in assets" :key="a"><code>{{ a }}</code></li>
      </ul>
      <p v-if="!assets.length" class="muted">暂无附件</p>
      <p class="muted">插入到编辑器请使用“编辑器与往返”页的“粘贴图片并插入光标处”。</p>
    </div>
  </section>
</template>

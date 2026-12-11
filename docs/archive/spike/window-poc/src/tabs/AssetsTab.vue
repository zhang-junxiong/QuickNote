<script setup lang="ts">
import { onMounted, ref } from "vue";
import { api, SpikeError, type AssetInfo } from "../lib/api";

const lastAsset = ref<AssetInfo | null>(null);
const assets = ref<string[]>([]);
const message = ref("");
const error = ref("");
const traversalError = ref("");

async function saveImage() {
  error.value = "";
  message.value = "";
  try {
    lastAsset.value = await api.saveClipboardImage();
    message.value = `已保存：${lastAsset.value.relative_path}`;
    await refresh();
  } catch (err) {
    const e = err as SpikeError;
    error.value = `${e.code}：${e.message}`;
  }
}

async function refresh() {
  try {
    assets.value = await api.listAssets();
  } catch (err) {
    error.value = (err as SpikeError).message;
  }
}

async function testTraversal() {
  traversalError.value = "";
  try {
    await api.noteRead("../outside.md");
    traversalError.value = "错误：路径穿越没有被拦截";
  } catch (err) {
    const e = err as SpikeError;
    traversalError.value = `已拒绝（${e.code}）：${e.message}`;
  }
}

onMounted(refresh);
</script>

<template>
  <section class="stack">
    <div class="panel">
      <h2>剪贴板图片 → 本地附件</h2>
      <p class="muted">
        先在任意截图工具或浏览器中复制一张 PNG 到剪贴板，再点击下方按钮。Rust 使用 arboard 读取图片，
        以 PNG 写入测试工作区 <code>assets/images/</code>，并返回 Markdown 相对路径。
      </p>
      <div class="row">
        <button class="primary" @click="saveImage">从剪贴板保存图片</button>
        <button @click="refresh">刷新附件列表</button>
      </div>
      <p v-if="message" class="ok">{{ message }}</p>
      <p v-if="error" class="error-text">{{ error }}</p>

      <div v-if="lastAsset" class="result">
        <p><strong>相对路径：</strong><code>{{ lastAsset.relative_path }}</code></p>
        <p><strong>绝对路径：</strong><code class="wrap">{{ lastAsset.absolute_path }}</code></p>
        <p><strong>Markdown：</strong><code>{{ lastAsset.markdown }}</code></p>
      </div>
    </div>

    <div class="panel">
      <h2>附件列表（{{ assets.length }}）</h2>
      <ul class="file-list">
        <li v-for="item in assets" :key="item"><code>{{ item }}</code></li>
      </ul>
      <p v-if="!assets.length" class="muted">暂无附件</p>
    </div>

    <div class="panel">
      <h2>路径安全</h2>
      <button @click="testTraversal">尝试读取 ../outside.md</button>
      <p v-if="traversalError" class="ok">{{ traversalError }}</p>
    </div>

    <div class="panel">
      <h2>说明与局限</h2>
      <ul class="muted">
        <li>本页只验证“图片落盘 + 相对路径生成”，未验证编辑器内图片即时渲染。</li>
        <li>正式产品需要为工作区注册资源协议或自定义协议，才能显示相对路径图片。</li>
        <li>失败场景：剪贴板无图片时应返回 CLIPBOARD_NO_IMAGE，且不修改任何文件。</li>
      </ul>
    </div>
  </section>
</template>

<style scoped>
.result p {
  margin: 6px 0;
}
.file-list {
  margin: 0;
  padding-left: 20px;
  line-height: 1.9;
}
</style>

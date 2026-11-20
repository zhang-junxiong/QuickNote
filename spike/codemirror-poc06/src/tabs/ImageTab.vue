<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import CodeMirrorEditor from "../components/CodeMirrorEditor.vue";
import { api, type AssetStat } from "../lib/api";

const editor = ref<InstanceType<typeof CodeMirrorEditor> | null>(null);
const assets = ref<string[]>([]);
const stats = ref<AssetStat[]>([]);
const importPath = ref("");
const message = ref("");
const error = ref("");
let unlisten: (() => void) | null = null;

const initial = `# 图片 Widget 测试

![](assets/images/demo.png)

把图片粘贴或拖入窗口，Markdown 中只写入相对路径。`;

async function refresh() {
  try {
    assets.value = await api.listAssets();
    stats.value = await Promise.all(
      assets.value.map(async (rel) => {
        try {
          return await api.assetStat(rel);
        } catch {
          return { relative_path: rel, bytes: 0, width: 0, height: 0 };
        }
      }),
    );
  } catch (err) {
    error.value = (err as Error).message;
  }
}

async function pasteImage() {
  error.value = "";
  try {
    const asset = await api.saveClipboardImage();
    editor.value?.insertAtCursor(`\n${asset.markdown}\n`);
    message.value = `已粘贴：${asset.relative_path}（${asset.bytes} 字节）`;
    await refresh();
  } catch (err) {
    error.value = (err as Error).message;
  }
}

async function importFile() {
  error.value = "";
  if (!importPath.value.trim()) return;
  try {
    const asset = await api.importFile(importPath.value.trim());
    editor.value?.insertAtCursor(`\n${asset.markdown}\n`);
    message.value = `已导入：${asset.relative_path}（${asset.bytes} 字节）`;
    await refresh();
  } catch (err) {
    error.value = (err as Error).message;
  }
}

function insertText(text: string) {
  editor.value?.insertAtCursor(text);
}

async function insertFirstAsset() {
  if (!assets.value.length) await refresh();
  const first = assets.value[0];
  if (first) {
    editor.value?.insertAtCursor(`\n![](${first})\n`);
    message.value = `已插入 ${first}`;
  } else {
    message.value = "暂无附件，请先粘贴或导入图片";
  }
}

onMounted(async () => {
  await refresh();
  unlisten = await api.onFileDrop(async (paths) => {
    for (const path of paths) {
      try {
        const asset = await api.importFile(path);
        editor.value?.insertAtCursor(`\n${asset.markdown}\n`);
        message.value = `拖放导入：${asset.relative_path}`;
      } catch (err) {
        error.value = (err as Error).message;
      }
    }
    await refresh();
  });
});

onBeforeUnmount(() => unlisten?.());
</script>

<template>
  <section class="stack">
    <div class="panel">
      <div class="row wrap">
        <button class="primary" @click="pasteImage">粘贴剪贴板图片</button>
        <button @click="insertFirstAsset">插入第一个附件</button>
        <input v-model="importPath" placeholder="本地图片绝对路径（模拟拖放导入）" style="min-width: 320px" />
        <button @click="importFile">导入文件</button>
      </div>
      <div class="row wrap" style="margin-top: 8px">
        <button @click="insertText('\n![](../secret.png)\n')">插入越界路径</button>
        <button @click="insertText('\n![](http://evil.example/x.png)\n')">插入远程 URL</button>
        <button @click="insertText('\n![](assets/images/not-exist.png)\n')">插入不存在文件</button>
      </div>
      <p v-if="message" class="ok">{{ message }}</p>
      <p v-if="error" class="error-text">{{ error }}</p>
      <p class="muted">
        图片 Widget 通过自定义协议 <code>http://qnasset.localhost/</code> 加载，Rust 侧会校验路径必须位于工作区内。
        原生拖放由 Tauri 的 DragDrop 事件接入；本页“导入文件”走同一条导入链路。
      </p>
    </div>

    <CodeMirrorEditor ref="editor" :height="420" :initial="initial" />

    <div class="panel">
      <h2>附件与尺寸</h2>
      <table class="grid">
        <thead><tr><th>相对路径</th><th>文件大小</th><th>像素尺寸</th></tr></thead>
        <tbody>
          <tr v-for="s in stats" :key="s.relative_path">
            <td><code>{{ s.relative_path }}</code></td>
            <td>{{ s.bytes }} B</td>
            <td>{{ s.width }}×{{ s.height }}</td>
          </tr>
        </tbody>
      </table>
      <p v-if="!stats.length" class="muted">暂无附件</p>
    </div>
  </section>
</template>

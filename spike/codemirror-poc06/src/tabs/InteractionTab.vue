<script setup lang="ts">
import { ref } from "vue";
import CodeMirrorEditor from "../components/CodeMirrorEditor.vue";

const editor = ref<InstanceType<typeof CodeMirrorEditor> | null>(null);
const status = ref("点击标记、移动光标、Shift 选择、撤销重做，观察源码是否变化。");
const initial = `# 交互测试

这是 **粗体**、*斜体*、~~删除线~~ 和 \`行内代码\`，还有 [链接](https://example.com)。

> 引用文字

| 列 A | 列 B |
| --- | --- |
| 1 | 2 |

- [ ] 任务一
- [x] 任务二
`;

function reportSelection() {
  const selection = editor.value?.getSelection();
  status.value = selection
    ? `选区：${selection.from} → ${selection.to}（head ${selection.head}）`
    : "没有选区";
}

function reportMarkers() {
  const rendered = document.querySelector(".cm-content")?.textContent ?? "";
  const source = editor.value?.getDoc() ?? "";
  status.value = `源码 ${source.length} 字符；DOM 可见 ${rendered.length} 字符；源码包含 **：${source.includes("**")}；DOM 包含 **：${rendered.includes("**")}`;
}

async function restore() {
  editor.value?.setDoc(initial);
  status.value = "已恢复初始内容";
}
</script>

<template>
  <section class="stack">
    <div class="panel">
      <div class="row wrap">
        <button @click="reportSelection">显示选区</button>
        <button @click="reportMarkers">对比源码与 DOM 标记</button>
        <button @click="restore">恢复初始内容</button>
      </div>
      <p class="muted">{{ status }}</p>
      <p class="muted">
        建议手工验证：点击粗体标记、左右移动、Shift 选择、输入中文、部分选中删除、Ctrl+Z/Ctrl+Y；
        标记应在光标进入时显示、离开时隐藏，源码不得变化。
      </p>
    </div>

    <CodeMirrorEditor ref="editor" :height="520" :initial="initial" />
  </section>
</template>

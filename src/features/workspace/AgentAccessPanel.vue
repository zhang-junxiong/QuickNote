<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { onBeforeRouteLeave, onBeforeRouteUpdate } from "vue-router";
import { agentService, activeAgent } from "@/services/agent.service";
import { normalizeApiError } from "@/services/ipc";
import { useWorkspaceStore } from "@/stores/workspace";

const workspace = useWorkspaceStore();
const folder = ref("");
const create = ref(false);
const state = ref<"idle" | "read" | "enable" | "revoke">("idle");
const busy = computed(() => state.value !== "idle");
const error = ref("");
const known = ref(false);
const paths = computed(
  () =>
    workspace.scan?.entries
      .filter((e) => e.isDir)
      .map((e) => e.relativePath)
      .sort() ?? [],
);
const valid = computed(() => folder.value === "." || paths.value.includes(folder.value));
// A newly chosen directory always starts read-only, even after a broader selection.
watch(
  folder,
  () => {
    create.value = false;
  },
  { flush: "sync" },
);
let revision = 0;
onBeforeRouteLeave(() => state.value !== "enable" && state.value !== "revoke");
onBeforeRouteUpdate(() => state.value !== "enable" && state.value !== "revoke");

async function change(action: "read" | "enable" | "revoke") {
  if (action !== "read" && busy.value) return;
  const workspaceId = workspace.currentWorkspaceId,
    root = workspace.root;
  const current = ++revision;
  state.value = action;
  error.value = "";
  try {
    if (action === "enable") {
      if (!workspaceId || !root || !valid.value || !known.value || activeAgent.value) return;
      const granted = await agentService.enable(
        workspaceId,
        root,
        folder.value === "." ? "" : folder.value,
        create.value,
      );
      if (current === revision && workspace.currentWorkspaceId === granted.workspaceId)
        activeAgent.value = granted;
    } else if (action === "revoke") {
      await agentService.revoke();
      if (current === revision) {
        activeAgent.value = null;
        folder.value = "";
        create.value = false;
        known.value = true;
      }
    } else {
      const status = await agentService.status();
      if (current === revision) {
        activeAgent.value = status;
        known.value = true;
      }
      if (!status && workspaceId && !workspace.scan) await workspace.refreshScan();
    }
  } catch (reason) {
    if (current === revision) {
      error.value = normalizeApiError(reason).message;
      if (action === "read") known.value = false;
    }
  } finally {
    if (current === revision) state.value = "idle";
  }
}
watch(
  [() => workspace.currentWorkspaceId, () => workspace.root],
  () => {
    folder.value = "";
    create.value = false;
    known.value = false;
    void change("read");
  },
  { immediate: true },
);
</script>
<template>
  <section aria-label="命令行授权" class="panel agent-access">
    <h2>命令行与 Agent</h2>
    <p>
      授权本机的 <code>quicknote-cli.exe</code> 读取已保存的 Markdown。无需设置 API Key，QuickNote
      不会因此调用模型或上传笔记。
    </p>
    <p class="muted">
      任何能在本机启动这份命令行工具的程序都可能使用该权限，包括你调用的
      Agent。建议选择专用目录。切换工作区或退出 QuickNote 后失效。
    </p>
    <p v-if="error" role="alert" class="error">{{ error }}</p>
    <p v-if="busy" role="status">
      正在{{ state === "read" ? "核对" : state === "enable" ? "开启" : "撤销" }}授权…
    </p>
    <div v-if="activeAgent" class="active">
      <strong>已授权 · {{ activeAgent.allowCreate ? "读取和新建" : "只读" }}</strong>
      <p>
        {{ workspace.currentWorkspaceName }} /
        {{ activeAgent.folder || "整个工作区" }}（包含子目录）
      </p>
      <p>
        从程序所在目录运行
        <code>.\quicknote-cli.exe status</code>
        核对会话与范围。撤销后旧命令将失效，已创建的笔记保留。
      </p>
      <button type="button" class="btn btn-danger" :disabled="busy" @click="change('revoke')">
        撤销命令行授权
      </button>
    </div>
    <template v-else-if="known && workspace.configured">
      <label class="scope"
        >允许访问的目录
        <select v-model="folder" :disabled="busy">
          <option value="" disabled>请选择目录…</option>
          <option v-for="p of paths" :key="p" :value="p">{{ p }}</option>
          <option value=".">整个工作区（包含所有子目录）</option>
        </select>
      </label>
      <p v-if="valid" class="scope-path">
        {{ workspace.root }}{{ folder === "." ? "" : "/" + folder }}（含子目录）
      </p>
      <label class="row wrap"
        ><input
          type="checkbox"
          v-model="create"
          :disabled="busy || !valid"
        />允许在选定目录新建笔记</label
      >
      <p class="muted">
        只允许在选定目录直接新建，不会修改、覆盖或删除已有文件。相同标题会返回错误。
      </p>
      <button
        class="btn btn-primary"
        type="button"
        :disabled="!valid || busy"
        @click="change('enable')"
      >
        {{ create ? "授权读取和新建" : "授予只读权限" }}
      </button>
    </template>
    <p v-else-if="known">先打开工作区，再选择要授权的目录。</p>
    <button v-if="!known && !busy" type="button" class="btn" @click="change('read')">
      重新核对
    </button>
  </section>
</template>
<style scoped>
.agent-access {
  font-size: 13px;
  line-height: 1.7;
  overflow-wrap: anywhere;
  min-width: 0;
  padding: var(--space-4);
}
h2 {
  font-size: 16px;
  margin: 0;
}
.active {
  max-width: 720px;
  border: 1px solid var(--color-border);
  background: var(--color-surface-muted);
  padding: var(--space-4);
  border-radius: var(--radius-md);
}
.scope {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-width: 500px;
  margin: 12px 0;
}
select {
  min-width: 0;
  max-width: 100%;
  color: var(--color-text);
  background: var(--color-surface);
  padding: 7px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
}
.scope-path {
  font-family: var(--font-mono);
  color: var(--color-accent);
}
.error {
  color: var(--color-danger);
}
</style>

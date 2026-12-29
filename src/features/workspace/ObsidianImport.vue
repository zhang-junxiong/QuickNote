<script setup lang="ts">
import { computed, ref, shallowRef } from "vue";
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRouter } from "vue-router";
import { normalizeApiError } from "@/services/ipc";
import {
  obsidianService,
  type VaultPreview,
  type VaultParent,
  type VaultReceipt,
} from "@/services/obsidian.service";
import { useWorkspaceStore } from "@/stores/workspace";
import FileReview from "@/components/ui/FileReview.vue";
import AppIcon from "@/components/ui/AppIcon.vue";

const workspace = useWorkspaceStore();
const router = useRouter();
const plan = shallowRef<VaultPreview | null>(null);
const parent = shallowRef<VaultParent | null>(null);
const result = shallowRef<VaultReceipt | null>(null);
const busy = ref("");
const error = ref("");
const name = ref("");
const stale = ref(false);
const badName = computed(
  () =>
    !name.value.trim() ||
    name.value !== name.value.trim() ||
    name.value.startsWith(".") ||
    /[<>:"/\\|?*]|[. ]$/.test(name.value),
);
const ready = computed(
  () =>
    plan.value && parent.value && !stale.value && !badName.value && !busy.value && !result.value,
);
onBeforeRouteLeave(() => !busy.value);
onBeforeRouteUpdate(() => !busy.value);
function reset() {
  plan.value = null;
  parent.value = null;
  result.value = null;
  error.value = "";
  name.value = "";
  stale.value = false;
}
async function run(operation: "preview" | "pick" | "copy" | "open") {
  if (busy.value) return;
  if (operation === "copy" && !ready.value) return;
  error.value = "";
  busy.value = {
    preview: "正在检查原库和链接…",
    pick: "正在选择保存位置…",
    copy: "正在复核来源并生成副本，请保持窗口打开…",
    open: "正在打开新库…",
  }[operation];
  try {
    if (operation === "preview") {
      const next = await obsidianService.preview();
      if (!next) return;
      reset();
      plan.value = next;
      name.value = next.suggestedName;
    } else if (operation === "pick") {
      const folder = await obsidianService.destination();
      if (folder) parent.value = folder;
    } else if (operation === "copy" && plan.value && parent.value) {
      result.value = await obsidianService.copy(plan.value, parent.value, name.value);
    } else if (operation === "open" && result.value) {
      if (!(await workspace.addWorkspace(result.value.path)))
        throw new Error(workspace.error?.message ?? "副本已保留，打开失败，请从工作区管理重试。");
      busy.value = "";
      await router.push("/");
    }
  } catch (cause) {
    const detail = normalizeApiError(cause);
    if (operation === "copy" && detail.code === "EXTERNAL_MODIFICATION_CONFLICT")
      stale.value = true;
    error.value = detail.message;
  } finally {
    busy.value = "";
  }
}
</script>
<template>
  <section class="panel vault-import" aria-label="导入 Obsidian 库">
    <h2>从 Obsidian 复制到新库</h2>
    <p class="muted">
      先在本机检查 Markdown、双链和附件。确认后只创建副本，原库保持不变，不开启同步或 AI。
    </p>
    <div v-if="!result" class="row wrap">
      <button
        type="button"
        class="btn"
        :class="{ 'btn-primary': !plan || stale }"
        :disabled="!!busy"
        @click="run('preview')"
      >
        <AppIcon name="folder-open" :size="16" />{{ plan ? "重新选择并检查" : "选择 Obsidian 库…" }}
      </button>
      <button v-if="plan" type="button" class="btn btn-ghost" :disabled="!!busy" @click="reset">
        取消导入
      </button>
    </div>
    <p v-if="busy" role="status">{{ busy }}</p>
    <p v-if="error" role="alert" class="error">{{ error }}</p>
    <template v-if="plan && !result">
      <p class="path"><span>原库</span> {{ plan.sourceRoot }}</p>
      <div class="inventory">
        <strong
          >{{ plan.notes.length }} 篇笔记 · {{ plan.attachments.length }} 个附件 · 转换
          {{ plan.converted }} 处链接</strong
        >
        <p class="muted">
          共检查
          {{ plan.checked }}
          处链接。复制所有列出的附件，包括未引用的文件。配置、插件、隐藏目录、Canvas 和 Bases
          不导入。
        </p>
        <FileReview
          v-if="plan.warnings.length"
          label="请核对这些链接"
          class="warning"
          :paths="plan.warnings"
          expanded
        />
        <FileReview
          v-if="plan.examples.length"
          label="转换示例（最多 8 条）"
          :paths="plan.examples"
          expanded
        />
        <FileReview label="将复制的笔记" :paths="plan.notes" />
        <FileReview label="将复制的附件" :paths="plan.attachments" />
        <FileReview v-if="plan.skipped.length" label="已跳过的文件或目录" :paths="plan.skipped" />
      </div>
      <div class="row wrap">
        <button
          type="button"
          class="btn"
          :class="{ 'btn-primary': !parent }"
          :disabled="!!busy || stale"
          @click="run('pick')"
        >
          {{ parent ? "更改存放位置…" : "选择新库的存放位置…" }}
        </button>
      </div>
      <div v-if="parent" class="target">
        <label
          >新文件夹名称<input
            class="input"
            v-model="name"
            maxlength="120"
            :disabled="!!busy || stale"
        /></label>
        <p v-if="badName" class="error">请填写一个有效的文件夹名称。</p>
        <p v-else class="path"><span>新库</span> {{ parent.path }}\{{ name }}</p>
        <p class="muted">
          保存到原库和已登记工作区以外的位置。不覆盖同名目录，完成后可单独打开新库。
        </p>
        <button class="btn btn-primary" type="button" :disabled="!ready" @click="run('copy')">
          确认复制到新库
        </button>
      </div>
    </template>
    <template v-else-if="result">
      <p role="status">
        已复制 {{ result.notes }} 篇笔记、{{ result.attachments }} 个附件，转换
        {{ result.converted }} 处链接。
      </p>
      <p class="path"><span>新库</span> {{ result.path }}</p>
      <div class="row wrap">
        <button type="button" class="btn btn-primary" :disabled="!!busy" @click="run('open')">
          打开导入的副本
        </button>
        <button type="button" class="btn" :disabled="!!busy" @click="reset">完成</button>
      </div>
    </template>
    <p v-else class="muted">
      选择包含 .obsidian 的根目录。也支持普通 Markdown 文件夹。可先预览再取消。
    </p>
  </section>
</template>
<style scoped>
.vault-import {
  font-size: 13px;
  line-height: 1.65;
  min-width: 0;
  overflow-wrap: anywhere;
  padding: var(--space-4);
}
h2 {
  margin: 0;
  font-size: 16px;
}
.inventory,
.target {
  padding: var(--space-3);
  margin: var(--space-3) 0;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-surface-muted);
}
.target label {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
input {
  min-width: 0;
  width: min(100%, 340px);
}
.error {
  color: var(--color-danger);
}
.warning {
  color: var(--color-warning);
}
.path span {
  font-weight: 600;
  margin-right: 6px;
}
</style>

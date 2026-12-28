<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { useRouter } from "vue-router";
import { aiService, type BriefFinding, type BriefPlan } from "@/services/ai.service";
import { normalizeApiError } from "@/services/ipc";
import { useWorkspaceStore } from "@/stores/workspace";
import { useNoteSessionStore } from "@/stores/note-session";
import { useToastStore } from "@/stores/toast";
import type { NoteSummary } from "@/types/api";
import { assembleBrief } from "./brief";
import BaseDialog from "@/components/ui/BaseDialog.vue";

const props = defineProps<{ workspaceId: string; sources: NoteSummary[]; canAsk: boolean }>();
const emit = defineEmits<{ usage: []; lock: [value: boolean] }>();
const workspace = useWorkspaceStore(),
  session = useNoteSessionStore(),
  router = useRouter(),
  toast = useToastStore();
const id = props.workspaceId,
  root = workspace.root;
const filter = ref(""),
  title = ref("项目交接记录"),
  error = ref(""),
  busy = ref(""),
  operation = ref("");
const selected = ref<string[]>([]);
const paths = computed(() => props.sources.map((n) => n.relativePath));
const filtered = computed(() =>
  paths.value.filter((p) => p.toLowerCase().includes(filter.value.trim().toLowerCase())),
);
const plan = shallowRef<BriefPlan>();
const findings = shallowRef<BriefFinding[]>([]);
const confirm = ref<"send" | "write" | null>(null);
const draft = computed(() =>
  plan.value ? assembleBrief(title.value, plan.value, findings.value) : "",
);
let alive = true;
const current = () =>
  alive && workspace.currentWorkspaceId === id && workspace.root === root && !session.exitLocked;
watch(
  selected,
  () => {
    plan.value = undefined;
    findings.value = [];
    error.value = "";
    confirm.value = null;
  },
  { deep: true },
);
watch(paths, (valid) => {
  if (selected.value.some((p) => !valid.includes(p)))
    selected.value = selected.value.filter((p) => valid.includes(p));
});

async function cancel() {
  if (!operation.value) return;
  try {
    await aiService.cancel(id, operation.value);
  } catch (e) {
    if (current()) error.value = normalizeApiError(e).message;
  }
}
onBeforeUnmount(() => {
  alive = false;
  void cancel();
  emit("lock", false);
});

async function handle(action: "preview" | "send" | "write") {
  if (busy.value || !current() || selected.value.length < 2 || selected.value.length > 12) return;
  confirm.value = null;
  const request = [...selected.value];
  const version = plan.value;
  const label = title.value.trim();
  const markdown = draft.value;
  if (action !== "preview" && !version) return;
  if (action === "send" && !props.canAsk) return;
  if (action === "write" && !label) return;
  busy.value =
    action === "preview"
      ? "正在本机核对来源…"
      : action === "send"
        ? "正在生成交接稿…"
        : "正在复核并保存…";
  emit("lock", true);
  error.value = "";
  try {
    if (!(await session.flushUntilClean())) throw new Error("请先处理未保存的笔记。");
    if (!current()) return;
    const fresh = await aiService.briefPlan(id, request);
    if (!current()) return;
    if (action === "preview") {
      plan.value = fresh;
      findings.value = [];
      return;
    }
    if (version?.revision !== fresh.revision) {
      plan.value = undefined;
      findings.value = [];
      throw new Error("来源有变化，请重新预览。");
    }
    if (action === "send") {
      operation.value = crypto.randomUUID();
      const answer = await aiService.briefGenerate(id, request, version.revision, operation.value);
      if (current()) findings.value = answer;
    } else {
      const created = await workspace.createNote("", label, markdown);
      if (!current()) return;
      toast.success("汇总已保存为新笔记：" + created.relativePath);
      if ((await session.open(created.relativePath, id)) && current()) {
        workspace.followNote(created.relativePath);
        emit("lock", false);
        await router.push("/");
      } else if (current()) error.value = "已保存，请从文件树打开新笔记。";
    }
  } catch (e) {
    if (current()) error.value = normalizeApiError(e).message;
  } finally {
    if (operation.value && current()) emit("usage");
    busy.value = "";
    operation.value = "";
    emit("lock", false);
  }
}
</script>
<template>
  <section class="panel brief" aria-label="多笔记汇总">
    <h2>多笔记汇总</h2>
    <p>
      从授权目录选择 2–12 篇笔记。先在本机预览每篇开头的摘录，最多 80 行、3
      KiB。只保存新笔记，原文件不变。
    </p>
    <p v-if="!paths.length">
      当前没有可选笔记。请在设置中选择授权目录，无需启用 AI 即可在本机整理。
    </p>
    <template v-else>
      <div class="row wrap">
        <input
          v-model="filter"
          placeholder="按文件名或目录筛选"
          aria-label="筛选汇总来源"
          :disabled="!!busy"
        />
        <span>已选 {{ selected.length }} 篇</span>
        <button class="btn" :disabled="!!busy || !selected.length" @click="selected = []">
          清空选择
        </button>
      </div>
      <div class="source-box">
        <label v-for="p in filtered.slice(0, 120)" :key="p"
          ><input
            type="checkbox"
            v-model="selected"
            :value="p"
            :disabled="!!busy || (selected.length >= 12 && !selected.includes(p))"
          />
          {{ p }}</label
        >
        <span v-if="filtered.length > 120">显示前 120 条，请缩小筛选范围。</span>
      </div>
      <div class="row wrap">
        <button
          type="button"
          class="btn btn-primary"
          :disabled="!!busy || selected.length < 2"
          @click="handle('preview')"
        >
          本机预览
        </button>
        <button v-if="operation" class="btn" @click="cancel">取消任务</button>
        <span role="status">{{ busy }}</span>
      </div>
      <div v-if="error" role="alert">{{ error }}</div>
      <template v-if="plan">
        <div class="row wrap">
          <label
            >新笔记名称
            <input v-model="title" aria-label="新笔记名称" maxlength="80" :disabled="!!busy"
          /></label>
          <button
            v-if="canAsk"
            type="button"
            class="btn"
            :disabled="!!busy"
            @click="confirm = 'send'"
          >
            用 OpenAI 汇总…
          </button>
          <button
            type="button"
            :disabled="!!busy || !title.trim()"
            class="btn btn-primary"
            @click="confirm = 'write'"
          >
            保存为新笔记…
          </button>
        </div>
        <p v-if="findings.length">
          以下为模型生成的候选。请对照来源核实事实和推测，再决定是否保存。
        </p>
        <p v-else>
          当前为本机摘录。{{
            canAsk ? "只有确认发送后才会调用模型。" : "若需要模型汇总，请启用证据问答并配置 Key。"
          }}
        </p>
        <section class="preview" aria-label="汇总预览">
          <strong>{{ title.trim() || "未命名" }}</strong>
          <template v-for="group in ['记录事实', '待验证推测', '后续行动']" :key="group">
            <section v-if="findings.some((f) => f.category === group)" class="finding">
              <h3>{{ group }}</h3>
              <p v-for="(item, index) in findings.filter((f) => f.category === group)" :key="index">
                {{ item.text }} <span class="muted">来源 {{ item.sources.join("、") }}</span>
              </p>
            </section>
          </template>
          <details
            v-for="(source, index) in plan.sources"
            :key="source.path"
            :open="!findings.length"
          >
            <summary>
              来源 {{ index + 1 }} · {{ source.path }} · 第 1–{{ source.lastLine }} 行{{
                source.partial ? "（部分）" : ""
              }}
            </summary>
            <pre>{{ source.excerpt }}</pre>
          </details>
        </section>
        <details>
          <summary>查看 Markdown 源码</summary>
          <textarea aria-label="汇总草稿" readonly :value="draft" />
        </details>
        <BaseDialog
          :open="!!confirm"
          :title="confirm === 'send' ? '确认发送摘录' : '保存为新笔记'"
          width="650px"
          @close="confirm = null"
        >
          <template v-if="confirm === 'send'">
            <p>
              将以下 {{ plan.sources.length }} 段摘录与编号发给
              OpenAI，使用当前工作区问答权限和预算。路径只用于本机标注。请先检查正文是否含有不适合发送的内容。
            </p>
            <article v-for="s in plan.sources" :key="s.path">
              <strong
                >{{ s.path }} · 第 1–{{ s.lastLine }} 行 {{ s.partial ? "（部分）" : "" }}</strong
              >
              <pre>{{ s.excerpt }}</pre>
            </article>
          </template>
          <p v-else>
            在当前工作区根目录创建“{{ title.trim() }}.md”。同名时自动加序号。原笔记与附件不变。
          </p>
          <template #footer>
            <button class="btn" @click="confirm = null">取消</button>
            <button class="btn btn-primary" :disabled="!!busy" @click="confirm && handle(confirm)">
              {{ confirm === "send" ? "确认发送" : "确认创建" }}
            </button>
          </template>
        </BaseDialog>
      </template>
    </template>
  </section>
</template>
<style scoped>
.preview {
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  padding: var(--space-4);
  display: grid;
  gap: var(--space-2);
  max-height: 45vh;
  overflow: auto;
}
.preview > strong {
  font-size: 18px;
}
.finding h3 {
  font-size: 14px;
  margin: 0 0 4px;
}
.finding .muted,
summary {
  font-size: 13px;
  color: var(--color-text-muted);
}
summary {
  cursor: pointer;
}
.preview pre {
  background: var(--color-surface-muted);
  border-radius: var(--radius-sm);
  padding: 8px;
  margin: 6px 0;
  font: 13px/1.6 var(--font-ui);
}

.brief {
  padding: 16px;
  display: grid;
  gap: 12px;
  overflow-wrap: anywhere;
  min-width: 0;
}
p,
h2 {
  margin: 0;
}
h2 {
  font-size: 17px;
}
.source-box {
  display: grid;
  gap: 4px;
  max-height: 210px;
  overflow: auto;
}
.source-box label {
  padding: 4px 8px;
  cursor: pointer;
}
.source-box label:hover {
  background: var(--color-surface-muted);
}
input:not([type="checkbox"]),
textarea {
  max-width: 100%;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  padding: 8px;
  background: var(--color-surface);
  color: var(--color-text);
}
textarea {
  width: 100%;
  min-height: 225px;
  font: 13px/1.6 var(--font-mono);
}
pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
[role="alert"] {
  color: var(--color-danger);
}
</style>

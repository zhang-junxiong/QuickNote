<script setup lang="ts">
import {
  computed,
  defineAsyncComponent,
  nextTick,
  onBeforeUnmount,
  ref,
  shallowRef,
  watch,
} from "vue";
import { evidenceVisit, questionBytes, questionByteLimit } from "./evidence-visit";
const BriefReview = defineAsyncComponent(() => import("./BriefReview.vue"));
import { onBeforeRouteLeave, useRouter } from "vue-router";
import BaseDialog from "@/components/ui/BaseDialog.vue";
import WikiDiff from "@/features/wiki/WikiDiff.vue";
import {
  aiService,
  type AiConversation,
  type AiEvidence,
  type AiIndexPlan,
  type AiSettings,
  type AiStatus,
  type AiTask,
  type OrganizeRecord,
  type OrganizeReview,
  type SearchMode,
  type SearchState,
} from "@/services/ai.service";
import { normalizeApiError } from "@/services/ipc";
import { useNoteSessionStore } from "@/stores/note-session";
import { useWorkspaceStore } from "@/stores/workspace";

type Tab = "ask" | "organize" | "brief" | "settings";
type ClearSelection = { index: boolean; conversations: boolean; organizeHistory: boolean };
type Confirmation = "delete-key" | "clear-local" | "rebuild-index";
type Job = { workspaceId: string; operationId: string | null; label: string };

const tabs: { id: Tab; label: string }[] = [
  { id: "ask", label: "问答" },
  { id: "organize", label: "整理" },
  { id: "brief", label: "多笔记汇总" },
  { id: "settings", label: "设置" },
];
const taskOptions: { id: AiTask; label: string }[] = [
  { id: "ask", label: "证据问答" },
  { id: "organize", label: "笔记整理" },
  { id: "wiki", label: "Wiki 增强" },
  { id: "index", label: "语义索引" },
];
const scopeOptions = [
  { id: "allow", label: "授权目录", empty: "尚未选择授权目录" },
  { id: "exclude", label: "排除目录", empty: "尚未选择排除目录" },
] as const;
const budgetOptions = [
  { id: "single", label: "单次预算", maxMicros: 250_000 },
  { id: "daily", label: "每日预算", maxMicros: 1_000_000 },
  { id: "monthly", label: "每月预算", maxMicros: 5_000_000 },
] as const;
type ScopeKind = (typeof scopeOptions)[number]["id"];
type BudgetPeriod = (typeof budgetOptions)[number]["id"];
const BUDGET_STEP_MICROS = 10_000;
const operationLabels: Record<string, string> = {
  review: "待审阅",
  applied: "已写入",
  undone: "已撤销",
  apply_interrupted: "写入中断",
  undo_interrupted: "撤销中断",
  conflict: "文件已变化",
};

const router = useRouter();
const workspace = useWorkspaceStore();
const notes = useNoteSessionStore();
const tab = ref<Tab>("ask");
const current = ref<string | null>(null);
const active = shallowRef<Job | null>(null);
const status = ref<AiStatus | null>(null);
const error = ref("");
const notice = ref("");

const enabled = ref(false);
const scope = ref<Record<ScopeKind, string[]>>({ allow: [], exclude: [] });
const tasks = ref<AiTask[]>([]);
const budget = ref({ single: "", daily: "", monthly: "" });
const savedBudget = ref({ single: 0, daily: 0, monthly: 0 });
const keyDraft = ref("");
const indexPlan = ref<AiIndexPlan | null>(null);
const clear = ref<ClearSelection>({ index: false, conversations: false, organizeHistory: false });
const confirmation = ref<Confirmation | null>(null);

const question = ref("");
const semantic = ref(false);
const searchState = ref<SearchState | null>(null);
const evidence = ref<AiEvidence[]>([]);
const answer = ref("");
const history = ref<AiConversation[] | null>(null);
const truncated = ref(false);
const coverage = ref("");
const submitted = ref("");
const resultMode = ref<SearchMode>("auto");
const turnId = ref<string | null>(null);
const bytes = computed(() => questionBytes(question.value));
const missingScope = computed(() => !!status.value && status.value.settings.folders.length === 0);
const invalidQuestion = computed(
  () =>
    !question.value.trim() ||
    bytes.value > questionByteLimit ||
    missingScope.value ||
    !status.value,
);
const pendingSettings = computed(() => {
  const current = status.value?.settings;
  return (
    !!current &&
    (current.enabled !== enabled.value ||
      JSON.stringify(scope.value.allow) !== JSON.stringify(current.folders) ||
      JSON.stringify(scope.value.exclude) !== JSON.stringify(current.exclusions) ||
      JSON.stringify(tasks.value) !== JSON.stringify(current.tasks) ||
      budgetOptions.some((o) => budget.value[o.id] !== money(savedBudget.value[o.id])))
  );
});

const selected = ref("");
const organizeHistory = ref<OrganizeRecord[] | null>(null);
const review = ref<{ draft: OrganizeReview; undo: boolean } | null>(null);

const briefing = ref(false);
const busy = computed(() => active.value !== null || briefing.value);
const canSend = (task: AiTask) =>
  Boolean(
    !pendingSettings.value &&
    status.value?.credentialConfigured &&
    status.value.settings.enabled &&
    status.value.settings.tasks.includes(task),
  );
const allowedNotes = computed(() => {
  const settings = status.value?.settings;
  if (!settings) return [];
  const inside = (path: string, folder: string) =>
    !folder || path === folder || path.startsWith(`${folder}/`);
  return workspace.notes.filter((note) => {
    const path = note.relativePath;
    return (
      settings.folders.some((folder) => inside(path, folder)) &&
      !settings.exclusions.some((folder) => inside(path.toLowerCase(), folder.toLowerCase()))
    );
  });
});

function money(micros: number): string {
  const remainder = micros % 1_000_000;
  const whole = (micros - remainder) / 1_000_000;
  const fraction = String(remainder).padStart(6, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : String(whole);
}

function micros(dollars: string): number {
  if (!/^\d+(?:\.\d{1,6})?$/.test(dollars)) {
    throw new Error("预算需为非负美元数值，最多保留 6 位小数。");
  }
  const [whole, fraction = ""] = dollars.split(".");
  const value = Number(whole) * 1_000_000 + Number(fraction.padEnd(6, "0"));
  if (!Number.isSafeInteger(value)) throw new Error("预算数值过大。");
  return value;
}

const budgetSliders = computed(() =>
  budgetOptions.map((option) => {
    // An unfinished amount input does not move the slider or change any other cap.
    let value = savedBudget.value[option.id];
    try {
      value = micros(budget.value[option.id].trim());
    } catch {
      // The settings form validates the exact amount on save.
    }
    const max = Math.max(option.maxMicros, savedBudget.value[option.id], value);
    return { ...option, value, max, progress: `${(value / max) * 100}%` };
  }),
);

function setBudgetFromSlider(period: BudgetPeriod, event: Event) {
  budget.value[period] = money((event.currentTarget as HTMLInputElement).valueAsNumber);
}

function pickScopeFolder(kind: ScopeKind) {
  void run(
    "选择文件夹",
    ({ workspaceId }) => aiService.pickScopeFolder(workspaceId),
    (path) => {
      if (path !== null && !scope.value[kind].includes(path)) scope.value[kind].push(path);
    },
  );
}

function acceptStatus(next: AiStatus) {
  status.value = next;
  const settings = next.settings;
  enabled.value = settings.enabled;
  scope.value = { allow: [...settings.folders], exclude: [...settings.exclusions] };
  tasks.value = [...settings.tasks];
  savedBudget.value = {
    single: settings.budget.singleMicros,
    daily: settings.budget.dailyMicros,
    monthly: settings.budget.monthlyMicros,
  };
  budget.value = {
    single: money(savedBudget.value.single),
    daily: money(savedBudget.value.daily),
    monthly: money(savedBudget.value.monthly),
  };
  if (!allowedNotes.value.some((note) => note.relativePath === selected.value)) {
    selected.value =
      allowedNotes.value.find((note) => note.relativePath === workspace.selectedPath)
        ?.relativePath ??
      allowedNotes.value[0]?.relativePath ??
      "";
  }
}

// Key and usage updates must not erase edits to the per-workspace form.
function refreshMeters(next: AiStatus) {
  if (!status.value) return;
  status.value = {
    ...status.value,
    usage: next.usage,
    credentialConfigured: next.credentialConfigured,
  };
  if (!next.credentialConfigured) semantic.value = false;
}
async function updateUsage() {
  const id = current.value,
    root = workspace.root;
  if (!id) return;
  try {
    const next = await aiService.status(id);
    if (id === current.value && root === workspace.root) refreshMeters(next);
  } catch {
    if (id === current.value && root === workspace.root)
      notice.value = "未能刷新用量，请在设置中重新核对。";
  }
}

function isCurrent(job: Job): boolean {
  return current.value === job.workspaceId && active.value === job;
}

async function run<T>(
  label: string,
  call: (job: Job) => Promise<T>,
  finish: (result: T) => void,
  network = false,
) {
  const workspaceId = current.value;
  if (!workspaceId || busy.value) return;
  const job = { workspaceId, operationId: network ? crypto.randomUUID() : null, label };
  active.value = job;
  error.value = "";
  notice.value = "";
  try {
    const result = await call(job);
    if (isCurrent(job)) finish(result);
  } catch (cause) {
    if (isCurrent(job)) error.value = normalizeApiError(cause).message;
  } finally {
    if (network && isCurrent(job)) await updateUsage();
    if (active.value === job) active.value = null;
  }
}

async function cancel() {
  const job = active.value;
  if (!job?.operationId) return;
  try {
    await aiService.cancel(job.workspaceId, job.operationId);
    if (isCurrent(job)) notice.value = "正在取消任务。";
  } catch (cause) {
    if (isCurrent(job)) error.value = normalizeApiError(cause).message;
  }
}

function detach() {
  const job = active.value;
  active.value = null;
  keyDraft.value = "";
  if (job?.operationId) void aiService.cancel(job.workspaceId, job.operationId).catch(() => {});
}

function resetSearch() {
  coverage.value = "";
  turnId.value = null;
  submitted.value = "";
  searchState.value = null;
  evidence.value = [];
  answer.value = "";
  truncated.value = false;
  history.value = null;
}

watch(
  [() => workspace.currentWorkspaceId, () => workspace.root],
  ([id]) => {
    detach();
    current.value = id;
    status.value = null;
    selected.value = "";
    question.value = "";
    semantic.value = false;
    error.value = "";
    notice.value = "";
    clear.value = { index: false, conversations: false, organizeHistory: false };
    confirmation.value = null;
    indexPlan.value = null;
    review.value = null;
    organizeHistory.value = null;
    resetSearch();
    tab.value = "ask";
    if (id)
      void run(
        "读取 AI 设置",
        ({ workspaceId }) => aiService.status(workspaceId),
        (next) => {
          acceptStatus(next);
          const visit = evidenceVisit.value;
          evidenceVisit.value = null;
          if (
            !visit ||
            visit.workspaceId !== id ||
            visit.root !== workspace.root ||
            visit.settingsRevision !== next.settingsRevision
          )
            return;
          question.value = visit.question;
          void nextTick(() => {
            if (current.value !== id || workspace.root !== visit.root) return;
            const turn = visit.turnId;
            if (!turn) {
              search(visit.mode, false);
              return;
            }
            void run(
              "重新核对问答来源",
              () => aiService.history(id),
              (items) => {
                const saved = items.find((i) => i.id === turn);
                if (saved) chooseConversation(saved);
                else notice.value = "原回答的来源已变化，请重新检索。";
              },
            );
          });
        },
      );
  },
  { immediate: true },
);

watch(allowedNotes, (items) => {
  if (!items.some((item) => item.relativePath === selected.value)) {
    selected.value =
      items.find((item) => item.relativePath === workspace.selectedPath)?.relativePath ??
      items[0]?.relativePath ??
      "";
  }
});
onBeforeRouteLeave(() => {
  if (briefing.value) {
    error.value = "请先等待汇总操作完成，或取消任务。";
    return false;
  }
  detach();
  return true;
});
onBeforeUnmount(detach);

function selectTab(next: Tab) {
  if (tab.value === next || busy.value) return;
  keyDraft.value = "";
  error.value = "";
  notice.value = "";
  tab.value = next;
}

watch(
  question,
  (value) => {
    if (submitted.value && value.trim() !== submitted.value) resetSearch();
  },
  { flush: "sync" },
);
function search(mode: SearchMode, remote: boolean) {
  const text = question.value.trim();
  if (invalidQuestion.value || busy.value || (remote && !canSend("ask"))) return;
  resetSearch();
  submitted.value = text;
  resultMode.value = mode;
  const useSemantic = remote && semantic.value && canSend("index");
  void run(
    remote ? "OpenAI 正在生成答案" : "在本机检索",
    async ({ workspaceId, operationId }) => {
      if (remote && operationId) {
        const result = await aiService.answer(workspaceId, operationId, text, mode, useSemantic);
        return {
          state: result.state,
          evidence: result.turn?.evidence ?? [],
          answer: result.turn?.answer ?? "",
          truncated: result.truncated,
          fragments: result.fragments,
          semanticFragments: result.semanticFragments,
          turnId: result.turn?.id ?? null,
        };
      }
      const result = await aiService.search(workspaceId, text, mode);
      return { ...result, answer: "", turnId: null };
    },
    (result) => {
      if (question.value.trim() !== text) return;
      turnId.value = result.turnId;
      searchState.value = result.state;
      const info =
        result.state === "noWiki"
          ? "尚未检索原稿"
          : result.semanticFragments > 0
            ? "语义与关键词 · " + result.semanticFragments + " 个可用向量片段"
            : useSemantic
              ? "没有可用向量，已改用关键词"
              : "关键词检索";
      coverage.value = info + " · 本次范围 " + result.fragments + " 段";
      if (useSemantic && !result.semanticFragments && result.state !== "noWiki") {
        semantic.value = false;
        indexPlan.value = null;
      }
      evidence.value = result.evidence;
      answer.value = result.answer;
      truncated.value = result.truncated;
      history.value = null;
    },
    remote,
  );
}

function loadHistory() {
  void run(
    "读取本机问答历史",
    ({ workspaceId }) => aiService.history(workspaceId),
    (items) => {
      history.value = items;
    },
  );
}

function chooseConversation(turn: AiConversation) {
  resetSearch();
  question.value = turn.question;
  turnId.value = turn.id;
  submitted.value = turn.question.trim();
  answer.value = turn.answer;
  evidence.value = turn.evidence;
  searchState.value = turn.evidence.some((item) => item.kind === "wiki") ? "wiki" : "raw";
  truncated.value = false;
}

async function openEvidence(item: AiEvidence) {
  await run(
    "复核证据",
    async (job) => {
      await aiService.validateEvidence(job.workspaceId, item);
      if (!isCurrent(job)) return;
      const remember = () => {
        if (!workspace.root || !status.value) return;
        const { relativePath, wikiRoot, wikiDocument, lineStart, lineEnd, kind, revision } = item;
        evidenceVisit.value = {
          workspaceId: job.workspaceId,
          root: workspace.root,
          settingsRevision: status.value.settingsRevision,
          question: submitted.value,
          mode: resultMode.value,
          turnId: turnId.value,
          source: { relativePath, wikiRoot, wikiDocument, lineStart, lineEnd, kind, revision },
        };
      };
      if (item.kind === "wiki" && item.wikiRoot !== null && item.wikiDocument !== null) {
        remember();
        await router.push({
          name: "wiki",
          query: {
            workspaceId: job.workspaceId,
            sourceRoot: item.wikiRoot,
            document: item.wikiDocument,
          },
        });
        return;
      }
      if (
        !(await notes.open(item.relativePath, job.workspaceId, {
          viaWiki: true,
          activateWorkspace: true,
        }))
      ) {
        throw new Error(notes.saveError?.message ?? "来源文件无法打开。");
      }
      if (!isCurrent(job)) return;
      if (
        notes.dirty ||
        notes.baseRevision !== item.revision ||
        notes.workspaceId !== job.workspaceId ||
        notes.path !== item.relativePath
      )
        throw new Error("来源已变化或有未保存编辑，请先核对原稿后再检索。");
      remember();
      workspace.selectNote(item.relativePath);
      await router.push("/");
    },
    () => {},
  );
}

function saveSettings() {
  void run(
    "保存工作区 AI 设置",
    ({ workspaceId }) => {
      const next: AiSettings = {
        enabled: enabled.value,
        folders: [...scope.value.allow],
        exclusions: [...scope.value.exclude],
        tasks: [...tasks.value],
        budget: {
          singleMicros: micros(budget.value.single.trim()),
          dailyMicros: micros(budget.value.daily.trim()),
          monthlyMicros: micros(budget.value.monthly.trim()),
        },
      };
      return aiService.saveSettings(workspaceId, next);
    },
    (next) => {
      acceptStatus(next);
      if (!canSend("index")) semantic.value = false;
      resetSearch();
      indexPlan.value = null;
      notice.value = "已保存当前工作区的 AI 设置。";
    },
  );
}

function saveKey() {
  const key = keyDraft.value.trim();
  keyDraft.value = "";
  if (!key) return;
  void run(
    "保存全局 API Key",
    async ({ workspaceId }) => {
      await aiService.setKey(key);
      return aiService.status(workspaceId);
    },
    (next) => {
      refreshMeters(next);
      notice.value = "全局 API Key 已保存。";
    },
  );
}

function showIndexPlan() {
  void run(
    "核对索引范围",
    ({ workspaceId }) => aiService.indexPlan(workspaceId),
    (plan) => {
      indexPlan.value = plan;
    },
  );
}

function confirmAction() {
  if (busy.value) return;
  const action = confirmation.value;
  confirmation.value = null;
  if (action === "delete-key") {
    void run(
      "清除全局 API Key",
      async ({ workspaceId }) => {
        await aiService.deleteKey();
        return aiService.status(workspaceId);
      },
      (next) => {
        refreshMeters(next);
        notice.value = "全局 API Key 已清除。";
      },
    );
  } else if (action === "clear-local") {
    const selection = { ...clear.value };
    void run(
      "清理本机 AI 数据",
      ({ workspaceId }) => aiService.clearLocal(workspaceId, selection),
      () => {
        if (selection.index) indexPlan.value = null;
        if (selection.conversations) resetSearch();
        if (selection.organizeHistory) organizeHistory.value = null;
        notice.value = "已完成所选本机数据的清理。";
      },
    );
  } else if (action === "rebuild-index") {
    const plan = indexPlan.value;
    if (!plan || !canSend("index")) return;
    void run(
      "正在向量化所列片段",
      async ({ workspaceId, operationId }) => {
        await aiService.rebuildIndex(workspaceId, operationId!, plan.revision);
        return aiService.indexPlan(workspaceId);
      },
      (next) => {
        indexPlan.value = next;
        notice.value = "索引已更新，当前可用 " + next.indexed + " 个片段。";
      },
      true,
    );
  }
}

function generateOrganize() {
  const path = selected.value;
  if (!path || review.value || !canSend("organize")) return;
  void run(
    "OpenAI 正在生成整理候选",
    async (job) => {
      if (!(await notes.flushUntilClean())) throw new Error("请先保存打开的笔记。");
      if (!isCurrent(job)) return null;
      return aiService.organize(job.workspaceId, path, job.operationId!);
    },
    (draft) => {
      if (draft) review.value = { draft, undo: false };
    },
    true,
  );
}

function loadOrganizeHistory() {
  void run(
    "读取整理记录",
    ({ workspaceId }) => aiService.organizeHistory(workspaceId),
    (items) => {
      organizeHistory.value = items;
    },
  );
}

function loadDraft(item: OrganizeRecord, undo: boolean) {
  void run(
    "读取审阅差异",
    ({ workspaceId }) =>
      undo
        ? aiService.previewUndo(workspaceId, item.id)
        : aiService.resumeOrganize(workspaceId, item.id),
    (draft) => {
      review.value = { draft, undo };
    },
  );
}

function closeReview() {
  const item = review.value;
  if (!item || busy.value) return;
  if (item.undo) {
    review.value = null;
    return;
  }
  void run(
    "放弃整理候选",
    ({ workspaceId }) => aiService.discardOrganize(workspaceId, item.draft),
    () => {
      review.value = null;
      organizeHistory.value = null;
      notice.value = "候选已放弃。";
    },
  );
}

function applyReview() {
  const item = review.value;
  if (!item) return;
  void run(
    item.undo ? "撤销整理" : "写入确认后的稿件",
    async (job) => {
      if (!(await notes.flushUntilClean())) throw new Error("请先保存打开的笔记。");
      if (!isCurrent(job)) return null;
      return item.undo
        ? aiService.undoOrganize(job.workspaceId, item.draft)
        : aiService.applyOrganize(job.workspaceId, item.draft);
    },
    (record) => {
      if (!record) return;
      review.value = null;
      organizeHistory.value = null;
      notice.value = item.undo ? "已恢复原稿。" : "已按审阅内容写入笔记。";
    },
  );
}
</script>

<template>
  <main class="ai-page">
    <header class="row wrap ai-header">
      <RouterLink class="btn" to="/">笔记</RouterLink>
      <RouterLink class="btn" to="/wiki">Wiki</RouterLink>
      <h1>AI</h1>
      <span v-if="current" class="muted">{{ workspace.currentWorkspaceName }}</span>
    </header>

    <nav v-if="current" class="row wrap ai-tabs" aria-label="AI 功能">
      <button
        v-for="item in tabs"
        :key="item.id"
        type="button"
        class="btn"
        :class="{ 'btn-primary': tab === item.id }"
        :aria-pressed="tab === item.id"
        :disabled="busy"
        @click="selectTab(item.id)"
      >
        {{ item.label }}
      </button>
    </nav>
    <div v-if="pendingSettings && tab !== 'settings'" class="row wrap" role="status">
      工作区设置尚未保存。当前只使用已保存的本机检索范围，已暂停发送给模型。
      <button class="btn" type="button" :disabled="busy" @click="selectTab('settings')">
        核对设置
      </button>
    </div>
    <div v-if="active" class="row wrap" role="status">
      {{ active.label }}…
      <button v-if="active.operationId" class="btn" type="button" @click="cancel">取消任务</button>
    </div>
    <p v-if="error && !review" class="ai-error" role="alert">{{ error }}</p>
    <p v-if="notice" class="muted" role="status">{{ notice }}</p>

    <section v-if="!current" class="panel ai-section">
      <p>选择笔记工作区后可使用 AI 功能。</p>
      <RouterLink class="btn" to="/workspaces">选择工作区</RouterLink>
    </section>

    <section v-else-if="tab === 'ask'" class="panel ai-section">
      <h2>证据问答</h2>
      <div v-if="missingScope" class="row wrap">
        <span>还没有授权检索的目录。仅本地检索不需要启用 AI 或配置 Key。</span>
        <button class="btn" type="button" @click="selectTab('settings')">选择检索范围</button>
      </div>
      <form class="ai-stack" @submit.prevent="search('auto', false)">
        <label>
          问题或关键词
          <textarea v-model="question" rows="3" :maxlength="questionByteLimit" :disabled="busy" />
        </label>
        <span v-if="bytes > questionByteLimit" role="alert" class="ai-error"
          >已输入 {{ bytes }} 字节，请缩短到 {{ questionByteLimit }} 字节以内。</span
        >
        <label v-if="canSend('ask') && canSend('index')" class="row">
          <input v-model="semantic" type="checkbox" :disabled="busy" />
          语义检索（仅提问时使用，有可用索引才发送问题生成向量）
        </label>
        <div class="row wrap">
          <button class="btn" type="submit" :disabled="busy || invalidQuestion">本地检索</button>
          <button
            class="btn btn-primary"
            type="button"
            :disabled="busy || invalidQuestion || !canSend('ask')"
            @click="search('auto', true)"
          >
            向 OpenAI 提问
          </button>
          <button class="btn btn-ghost" :disabled="busy" type="button" @click="loadHistory">
            本机问答历史
          </button>
        </div>
      </form>
      <p v-if="!pendingSettings && !canSend('ask') && !missingScope" class="muted">
        可继续本地检索。向 OpenAI 提问需要启用问答并配置全局 API Key。
      </p>
      <div v-if="searchState === 'noWiki'" class="ai-stack">
        <p>授权范围内暂无可用 Wiki。可以先生成 Wiki，或直接检索原始笔记。</p>
        <div class="row wrap">
          <RouterLink class="btn" to="/wiki">前往 Wiki</RouterLink>
          <button class="btn" type="button" :disabled="busy" @click="search('raw', false)">
            检索原始笔记
          </button>
          <button
            v-if="canSend('ask')"
            class="btn"
            type="button"
            :disabled="busy"
            @click="search('raw', true)"
          >
            用原始笔记问答
          </button>
        </div>
      </div>
      <p v-else-if="searchState === 'noEvidence'">当前授权范围内没有足够证据。</p>
      <p v-else-if="searchState === 'raw'" class="muted">结果来自原始笔记。</p>
      <p v-else-if="searchState === 'wiki'" class="muted">结果来自已发布 Wiki。</p>
      <p v-if="coverage" class="muted">{{ coverage }}</p>
      <p v-if="truncated" class="muted">本次已达到检索上限，可缩小范围或细化问题。</p>
      <p v-if="answer" class="ai-answer">{{ answer }}</p>
      <ul v-if="evidence.length" class="ai-list" aria-label="已核对的证据">
        <li v-for="item in evidence" :key="item.id">
          <button class="btn btn-ghost" type="button" :disabled="busy" @click="openEvidence(item)">
            {{ item.title }} · {{ item.lineStart }}–{{ item.lineEnd }} 行
          </button>
          <p class="muted ai-path">
            {{ item.relativePath }} · 版本 {{ item.revision.slice(0, 12) }}
          </p>
          <p class="ai-excerpt">{{ item.excerpt }}</p>
        </li>
      </ul>
      <section v-if="history" class="ai-history" aria-label="本机问答历史">
        <h3>本机问答历史</h3>
        <p v-if="!history.length" class="muted">没有仍可核对的问答记录。</p>
        <ul v-else class="ai-list">
          <li v-for="turn in history" :key="turn.id">
            <button
              class="btn btn-ghost"
              type="button"
              :disabled="busy"
              @click="chooseConversation(turn)"
            >
              {{ turn.question }}
            </button>
          </li>
        </ul>
      </section>
    </section>

    <BriefReview
      v-else-if="tab === 'brief' && current && status"
      :key="current"
      :workspace-id="current"
      :sources="allowedNotes"
      :can-ask="canSend('ask')"
      @usage="updateUsage"
      @lock="briefing = $event"
    />
    <section v-else-if="tab === 'organize'" class="panel ai-section">
      <h2>笔记整理</h2>
      <p class="muted">仅发送选中笔记正文，确认后才修改原稿。</p>
      <div class="ai-stack">
        <label>
          目标笔记
          <select v-model="selected" :disabled="busy">
            <option v-if="!allowedNotes.length" value="">授权范围内没有笔记</option>
            <option
              v-for="note in allowedNotes"
              :key="note.relativePath"
              :value="note.relativePath"
            >
              {{ note.relativePath }}
            </option>
          </select>
        </label>
        <div class="row wrap">
          <button
            class="btn btn-primary"
            type="button"
            :disabled="busy || !selected || !canSend('organize')"
            @click="generateOrganize"
          >
            生成整理候选
          </button>
          <button class="btn" type="button" :disabled="busy" @click="loadOrganizeHistory">
            整理历史
          </button>
        </div>
      </div>
      <p v-if="!pendingSettings && !canSend('organize')" class="muted">
        启用笔记整理并配置全局 API Key 后可生成候选。
      </p>
      <ul v-if="organizeHistory?.length" class="ai-list" aria-label="整理历史">
        <li v-for="item in organizeHistory" :key="item.id" class="row wrap ai-record">
          <div class="ai-path">
            <strong>{{ item.relativePath }}</strong>
            <p class="muted">
              {{ operationLabels[item.state] ?? item.state }} · {{ item.summary }}
            </p>
          </div>
          <button
            v-if="item.state === 'applied' || item.state === 'undo_interrupted'"
            type="button"
            class="btn"
            :disabled="busy"
            @click="loadDraft(item, true)"
          >
            预览撤销
          </button>
          <button
            v-if="item.state === 'review' || item.state === 'apply_interrupted'"
            type="button"
            class="btn"
            :disabled="busy"
            @click="loadDraft(item, false)"
          >
            查看候选
          </button>
        </li>
      </ul>
      <p v-else-if="organizeHistory" class="muted">暂无整理历史。</p>
    </section>

    <div v-else-if="status" class="ai-stack">
      <section class="panel ai-section">
        <h2>工作区授权与预算</h2>
        <form class="ai-stack" @submit.prevent="saveSettings">
          <label class="row"
            ><input v-model="enabled" type="checkbox" :disabled="busy" /> 启用此工作区的 AI</label
          >
          <fieldset class="row wrap">
            <legend>允许的任务</legend>
            <label v-for="item in taskOptions" :key="item.id" class="row">
              <input v-model="tasks" type="checkbox" :disabled="busy" :value="item.id" />
              {{ item.label }}
            </label>
          </fieldset>
          <div class="ai-columns">
            <section
              v-for="item in scopeOptions"
              :key="item.id"
              class="ai-scope"
              :aria-labelledby="`ai-scope-${item.id}`"
            >
              <div class="ai-settings-heading">
                <h3 :id="`ai-scope-${item.id}`">{{ item.label }}</h3>
                <button
                  class="btn ai-scope-pick"
                  type="button"
                  :aria-label="`选择${item.label}`"
                  :disabled="busy"
                  @click="pickScopeFolder(item.id)"
                >
                  选择文件夹
                </button>
              </div>
              <div class="ai-scope-box">
                <p v-if="!scope[item.id].length" class="muted ai-scope-empty">{{ item.empty }}</p>
                <ul v-else class="ai-list">
                  <li v-for="(path, index) in scope[item.id]" :key="path" class="ai-scope-row">
                    <span class="ai-path" :title="path || '工作区根目录'">
                      {{ path || "工作区根目录" }}
                    </span>
                    <button
                      class="btn ai-scope-remove"
                      type="button"
                      :aria-label="`移除${item.label}${path || '工作区根目录'}`"
                      :disabled="busy"
                      @click="scope[item.id].splice(index, 1)"
                    >
                      移除
                    </button>
                  </li>
                </ul>
              </div>
            </section>
          </div>
          <div class="ai-columns ai-budget">
            <div v-for="item in budgetSliders" :key="item.id" class="ai-budget-control">
              <div class="ai-settings-heading">
                <label :for="`ai-budget-${item.id}`">{{ item.label }}</label>
                <div class="ai-budget-amount">
                  <span aria-hidden="true">$</span>
                  <input
                    v-model="budget[item.id]"
                    :aria-label="`${item.label}精确金额（USD）`"
                    inputmode="decimal"
                    :disabled="busy"
                  />
                </div>
              </div>
              <input
                :id="`ai-budget-${item.id}`"
                type="range"
                class="ai-budget-slider"
                min="0"
                :max="item.max"
                :step="BUDGET_STEP_MICROS"
                :value="item.value"
                :aria-valuetext="`${money(item.value)} 美元`"
                :style="{ '--budget-progress': item.progress }"
                :disabled="busy"
                @input="setBudgetFromSlider(item.id, $event)"
              />
              <div class="ai-budget-scale muted" aria-hidden="true">
                <span>$0</span><span>${{ money(item.max) }}</span>
              </div>
            </div>
          </div>
          <div v-if="pendingSettings" class="row wrap" role="status">
            有未保存的工作区设置，模型请求已暂停。保存全局 Key 不会提交这些修改。
            <button class="btn" type="button" :disabled="busy" @click="acceptStatus(status)">
              恢复已保存设置
            </button>
          </div>
          <p class="muted ai-meters">
            今日 USD {{ money(status.usage.todayMicros) }} · 本月 USD
            {{ money(status.usage.monthMicros) }} · 已预留 USD
            {{ money(status.usage.reservedMicros) }} · 待核实 USD
            {{ money(status.usage.unknownMicros) }}
          </p>
          <button class="btn btn-primary" type="submit" :disabled="busy">保存工作区 AI 设置</button>
        </form>
      </section>

      <section class="panel ai-section">
        <h2>全局 OpenAI API Key</h2>
        <p class="muted">
          {{ status.credentialConfigured ? "已保存到 Windows 凭据管理器。" : "尚未配置。" }}
        </p>
        <form class="ai-stack" @submit.prevent="saveKey">
          <label>
            OpenAI API Key
            <input
              v-model="keyDraft"
              type="password"
              autocomplete="off"
              :disabled="busy"
              placeholder="输入新 Key"
            />
          </label>
          <div class="row wrap">
            <button class="btn" type="submit" :disabled="busy || !keyDraft.trim()">
              保存全局 Key
            </button>
            <button
              class="btn btn-danger"
              type="button"
              :disabled="busy || !status.credentialConfigured"
              @click="confirmation = 'delete-key'"
            >
              清除全局 Key
            </button>
          </div>
        </form>
      </section>

      <section class="panel ai-section">
        <h2>本机索引与记录</h2>
        <div class="row wrap">
          <button class="btn" type="button" :disabled="busy" @click="showIndexPlan">
            查看索引范围
          </button>
          <button
            class="btn"
            type="button"
            :disabled="busy || !indexPlan?.pending || !canSend('index')"
            @click="confirmation = 'rebuild-index'"
          >
            更新语义索引
          </button>
        </div>
        <div v-if="indexPlan" class="ai-stack">
          <p>
            已采集 {{ indexPlan.fragments }} 个片段 · 可用向量 {{ indexPlan.indexed }} 个 ·
            本批待处理 {{ indexPlan.pending }} 个
          </p>
          <p v-if="indexPlan.truncated">已达到采集上限，请缩小授权范围后复核。</p>
          <p v-if="indexPlan.pending + indexPlan.indexed < indexPlan.fragments">
            每批最多 128 段，后续批次仍需你确认。
          </p>
          <details v-if="indexPlan.paths.length">
            <summary>来源文件（{{ indexPlan.paths.length }}）</summary>
            <ul class="ai-path">
              <li v-for="path in indexPlan.paths" :key="path">{{ path }}</li>
            </ul>
          </details>
        </div>
        <fieldset class="row wrap">
          <legend>清理此工作区的本机数据</legend>
          <label class="row"
            ><input v-model="clear.index" type="checkbox" :disabled="busy" /> 索引</label
          >
          <label class="row"
            ><input v-model="clear.conversations" type="checkbox" :disabled="busy" />
            问答记录</label
          >
          <label class="row"
            ><input v-model="clear.organizeHistory" type="checkbox" :disabled="busy" />
            已完成的整理历史</label
          >
          <button
            class="btn btn-danger"
            type="button"
            :disabled="busy || !Object.values(clear).some(Boolean)"
            @click="confirmation = 'clear-local'"
          >
            清理所选数据
          </button>
        </fieldset>
      </section>
    </div>

    <BaseDialog
      :open="confirmation !== null"
      :title="
        confirmation === 'rebuild-index'
          ? '确认更新语义索引'
          : confirmation === 'delete-key'
            ? '确认清除全局 Key'
            : '确认清理'
      "
      @close="confirmation = null"
    >
      <p v-if="confirmation === 'rebuild-index'">
        本次将发送 {{ indexPlan?.pending }} 个片段到 OpenAI，已匹配的片段不会重复发送。
      </p>
      <p v-else-if="confirmation === 'delete-key'">
        所有工作区会停止使用此 Key，仍保留各自的授权与预算设置。
      </p>
      <p v-else>清理所选本机数据。清理已完成的整理历史也会移除对应的撤销记录。</p>
      <template #footer>
        <button class="btn" type="button" @click="confirmation = null">取消</button>
        <button class="btn btn-primary" type="button" :disabled="busy" @click="confirmAction">
          确认
        </button>
      </template>
    </BaseDialog>

    <BaseDialog
      :open="review !== null"
      :title="review?.undo ? '审阅撤销差异' : '审阅笔记整理差异'"
      width="960px"
      @close="closeReview"
    >
      <template v-if="review">
        <p class="ai-path">
          <strong>{{ review.draft.relativePath }}</strong> · {{ review.draft.summary }}
        </p>
        <p v-if="error" class="ai-error" role="alert">{{ error }}</p>
        <WikiDiff :before="review.draft.before" :after="review.draft.after" />
      </template>
      <template #footer>
        <button class="btn" type="button" :disabled="busy" @click="closeReview">
          {{ review?.undo ? "取消" : "放弃候选" }}
        </button>
        <button class="btn btn-primary" :disabled="busy" type="button" @click="applyReview">
          {{ review?.undo ? "确认撤销" : "确认写入" }}
        </button>
      </template>
    </BaseDialog>
  </main>
</template>

<style scoped>
.ai-page {
  display: grid;
  align-content: start;
  gap: var(--space-3);
  width: min(100%, 940px);
  height: 100%;
  min-height: 0;
  margin: 0 auto;
  padding: var(--space-4);
  overflow-y: auto;
}

.ai-header h1,
.ai-section h2,
.ai-history h3,
.ai-section p,
.ai-page > p {
  margin: 0;
}

.ai-section,
.ai-stack {
  display: grid;
  align-content: start;
  gap: var(--space-2);
}
.ai-section {
  padding: var(--space-3);
}
.ai-stack > .btn {
  justify-self: start;
}
.ai-columns {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-2);
}
.ai-budget {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}
.ai-scope,
.ai-budget-control {
  display: grid;
  min-width: 0;
  gap: var(--space-1);
}
.ai-settings-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-1) var(--space-2);
}
.ai-settings-heading h3 {
  margin: 0;
  font-size: inherit;
  font-weight: 600;
}
.ai-scope-box {
  height: 6rem;
  overflow: auto;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface);
}
.ai-scope-empty,
.ai-scope-box .ai-scope-row {
  padding: var(--space-1) var(--space-2);
}
.ai-scope-box .ai-scope-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}
.ai-scope-pick,
.ai-scope-remove {
  flex: none;
  padding: var(--space-1) var(--space-2);
}
.ai-scope-remove {
  border-color: transparent;
  color: var(--color-text-muted);
}
.ai-scope-row:first-child {
  border-top: 0;
}
.ai-budget-control {
  align-content: start;
  padding: var(--space-2);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
}
.ai-budget-amount {
  display: flex;
  align-items: center;
  min-width: 0;
  padding-left: var(--space-2);
  border-radius: var(--radius-sm);
  background: var(--color-accent-soft);
  color: var(--color-accent);
  font-variant-numeric: tabular-nums;
}
.ai-budget-amount input {
  width: 8ch;
  padding: var(--space-1);
  border: 0;
  background: transparent;
  color: inherit;
}
.ai-budget-control .ai-budget-slider {
  appearance: none;
  height: 22px;
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
  accent-color: var(--color-accent);
  cursor: pointer;
}
.ai-budget-slider::-webkit-slider-runnable-track {
  height: 5px;
  border-radius: 99px;
  background: linear-gradient(
    to right,
    var(--color-accent) var(--budget-progress),
    var(--color-border) var(--budget-progress)
  );
}
.ai-budget-slider::-webkit-slider-thumb {
  appearance: none;
  width: 15px;
  height: 15px;
  margin-top: -5px;
  border: 2px solid var(--color-surface);
  border-radius: 50%;
  background: var(--color-accent);
  box-shadow: 0 0 0 1px var(--color-accent);
}
.ai-budget-slider:disabled {
  opacity: 0.55;
  cursor: default;
}
.ai-budget-scale {
  display: flex;
  justify-content: space-between;
  font-size: 0.75rem;
  font-variant-numeric: tabular-nums;
}
.ai-error {
  color: var(--color-danger);
  white-space: pre-wrap;
}
.ai-list {
  list-style: none;
  padding: 0;
  margin: 0;
}
.ai-list > li,
.ai-history {
  padding: var(--space-2) 0;
  border-top: 1px solid var(--color-border);
}
.ai-excerpt,
.ai-answer {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.ai-path,
.ai-meters {
  overflow-wrap: anywhere;
}
.ai-record {
  justify-content: space-between;
}

label:has(input:not([type="checkbox"])),
label:has(textarea),
label:has(select) {
  display: grid;
  gap: var(--space-1);
  min-width: 0;
}

input:not([type="checkbox"]),
select,
textarea {
  width: 100%;
  min-width: 0;
  padding: var(--space-1) var(--space-2);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface);
  color: var(--color-text);
  font: inherit;
}

fieldset {
  min-width: 0;
  margin: 0;
  padding: var(--space-2);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
}

@media (max-width: 630px) {
  .ai-columns,
  .ai-budget {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, nextTick, ref, watch } from "vue";
import { evidenceVisit, evidenceRange } from "@/features/ai/evidence-visit";
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter } from "vue-router";
import AppIcon from "@/components/ui/AppIcon.vue";
import BaseDialog from "@/components/ui/BaseDialog.vue";
import MarkdownEditor from "@/features/editor/MarkdownEditor.vue";
import { flushActiveTableEdit } from "@/features/editor/markdown/table-widget";
import { normalizeApiError } from "@/services/ipc";
import { aiService } from "@/services/ai.service";
import {
  wikiService,
  type WikiDocument,
  type WikiDocumentSummary,
  type WikiKey,
  type WikiRelease,
  type WikiReviewBatch,
  type WikiReviewDecision,
  type WikiSource,
  type WikiStatus,
  type WikiSummary,
} from "@/services/wiki.service";
import { useNoteSessionStore } from "@/stores/note-session";
import { useToastStore } from "@/stores/toast";
import { useWorkspaceStore } from "@/stores/workspace";
import WikiReview from "./WikiReview.vue";
import { registerWikiWorkGuard, wikiBusyMessage, wikiUnsavedMessage } from "./wiki-editor-guard";
import { parseWikiDocumentPath, resolveWikiLink, wikiDocumentPath } from "./wiki-links";

const route = useRoute();
const router = useRouter();
const wikiEditor = ref<InstanceType<typeof MarkdownEditor>>();
const workspace = useWorkspaceStore();
const noteSession = useNoteSessionStore();
const toast = useToastStore();

const context = ref<{ id: string; root: string; name: string } | null>(null);
const wikis = ref<WikiSummary[]>([]);
const folders = ref<string[]>([]);
const sourceRoot = ref<string | null>(null);
const documents = ref<WikiDocumentSummary[]>([]);
const document = ref<WikiDocument | null>(null);
const search = ref("");
const activeSearch = ref("");
const editing = ref(false);
const draft = ref("");
const busy = ref(false);
const error = ref<string | null>(null);
const historyOpen = ref(false);
const history = ref<WikiRelease[]>([]);
const batch = ref<WikiReviewBatch | null>(null);
const reviewError = ref<string | null>(null);
const aiAllowed = ref(false);
const aiOperation = ref<{ workspaceId: string; id: string } | null>(null);

const scopeDialog = ref<"new" | "edit" | null>(null);
const scopeFolder = ref("");
const scopeRecursive = ref(true);
const scopeExclusions = ref("");
let mounted = false;

const currentWiki = computed(() =>
  wikis.value.find((item) => item.sourceRootRelative === sourceRoot.value),
);
const key = computed<WikiKey | null>(() =>
  context.value && sourceRoot.value !== null
    ? {
        workspaceId: context.value.id,
        sourceRoot: sourceRoot.value,
      }
    : null,
);
const dirty = computed(() => editing.value && draft.value !== document.value?.content);
const renderedPath = computed(() =>
  document.value && sourceRoot.value !== null
    ? wikiDocumentPath(sourceRoot.value, document.value.relativePath)
    : "",
);
const unusedFolders = computed(() => {
  const configured = new Set(wikis.value.map((item) => item.sourceRootRelative));
  return folders.value.filter((folder) => !configured.has(folder));
});

const statusLabels: Record<WikiStatus, string> = {
  unpublished: "未发布",
  fresh: "已更新",
  stale: "待更新",
  source_missing: "来源缺失",
  conflict: "需检查冲突",
  unknown: "待核对",
};

function sourceLabel(path: string): string {
  return path || "工作区根目录";
}

function titleDate(value: string): string {
  const time = new Date(value);
  return Number.isNaN(time.getTime()) ? value : time.toLocaleString("zh-CN");
}

function workBlockReason(): string | undefined {
  if (busy.value) return wikiBusyMessage;
  if (dirty.value) return wikiUnsavedMessage;
  return undefined;
}

function canReplaceView(): boolean {
  const reason = workBlockReason();
  if (!reason) return true;
  toast.error(reason);
  return false;
}

const unregisterGuard = registerWikiWorkGuard(workBlockReason);

async function run(
  task: () => Promise<void>,
  failed = (message: string) => {
    error.value = message;
  },
) {
  if (busy.value) return false;
  busy.value = true;
  error.value = null;
  try {
    await task();
    return true;
  } catch (cause) {
    if (mounted) failed(normalizeApiError(cause).message);
    return false;
  } finally {
    busy.value = false;
  }
}

function presentDocument(next: WikiDocument | null) {
  document.value = next;
  draft.value = next?.content ?? "";
  editing.value = false;
  const visit = evidenceVisit.value;
  if (
    next &&
    visit &&
    visit.workspaceId === context.value?.id &&
    visit.root === context.value.root &&
    visit.source.kind === "wiki" &&
    visit.source.wikiRoot === sourceRoot.value &&
    visit.source.wikiDocument === next.relativePath
  ) {
    void nextTick(() => {
      if (
        document.value?.revision !== next.revision ||
        visit !== evidenceVisit.value ||
        editing.value
      )
        return;
      const match = evidenceRange(
        next.content,
        visit.source.lineStart,
        visit.source.lineEnd,
        visit.question,
      );
      if (
        next.revision !== visit.source.revision ||
        !match ||
        !wikiEditor.value?.revealSearchMatch(match)
      )
        toast.info("未能定位原证据，请返回问答重新核对。");
    });
  }
}

async function refreshWikiList(includeFolders = false) {
  const current = context.value;
  if (!current) return;
  if (includeFolders) {
    wikis.value = await wikiService.list(current.id);
    folders.value = await wikiService.folders(current.id);
    try {
      const { settings } = await aiService.status(current.id);
      aiAllowed.value = settings.enabled && settings.tasks.includes("wiki");
    } catch {
      aiAllowed.value = false;
    }
  } else {
    wikis.value = await wikiService.list(current.id);
  }
}

async function discardBatch() {
  const active = batch.value;
  const workspaceId = context.value?.id;
  if (!active || !workspaceId) return;
  await wikiService.discard(workspaceId, active.batchId);
  batch.value = null;
  reviewError.value = null;
}

async function loadSelection(requestedRoot: string | undefined, requestedDocument?: string) {
  const wiki =
    requestedRoot === undefined
      ? (currentWiki.value ?? wikis.value[0])
      : wikis.value.find((item) => item.sourceRootRelative === requestedRoot);
  const workspaceId = context.value?.id;
  if (!wiki || !workspaceId) {
    sourceRoot.value = null;
    documents.value = [];
    history.value = [];
    presentDocument(null);
    if (requestedRoot !== undefined) error.value = "该目录尚无可打开的 Wiki";
    return;
  }
  if (sourceRoot.value !== wiki.sourceRootRelative) {
    sourceRoot.value = wiki.sourceRootRelative;
    search.value = "";
    activeSearch.value = "";
    historyOpen.value = false;
    history.value = [];
    presentDocument(null);
  }
  const target = { workspaceId, sourceRoot: wiki.sourceRootRelative };
  const listed = await wikiService.documents(target, activeSearch.value);
  documents.value = listed;
  const relativePath = requestedDocument ?? document.value?.relativePath ?? listed[0]?.relativePath;
  if (!relativePath) {
    presentDocument(null);
    return;
  }
  presentDocument(await wikiService.read(target, relativePath));
}

function routeSelection() {
  return {
    workspaceId: typeof route.query.workspaceId === "string" ? route.query.workspaceId : undefined,
    root: typeof route.query.sourceRoot === "string" ? route.query.sourceRoot : undefined,
    document: typeof route.query.document === "string" ? route.query.document : undefined,
  };
}

async function loadRequestedSelection() {
  const requested = routeSelection();
  await discardBatch();
  if (!context.value || (requested.workspaceId && requested.workspaceId !== context.value.id)) {
    await connectWorkspace(requested.workspaceId);
  }
  await loadSelection(requested.root, requested.document);
}

async function connectWorkspace(requestedId?: string) {
  await workspace.refreshStatus();
  if (!mounted) return;
  let next = null;
  if (requestedId && requestedId !== workspace.currentWorkspaceId) {
    await workspace.refreshWorkspaces();
    const record = workspace.workspaces.find(
      (item) => item.id === requestedId && item.state === "active",
    );
    if (record) next = { id: record.id, root: record.root, name: record.name };
  } else if (workspace.currentWorkspaceId && workspace.root && workspace.configured) {
    next = {
      id: workspace.currentWorkspaceId,
      root: workspace.root,
      name: workspace.currentWorkspaceName ?? workspace.root,
    };
  }
  if (context.value?.id !== next?.id) {
    wikis.value = [];
    folders.value = [];
    sourceRoot.value = null;
    search.value = "";
    activeSearch.value = "";
    historyOpen.value = false;
    history.value = [];
    documents.value = [];
    presentDocument(null);
  }
  context.value = next;
  if (requestedId && !next) {
    throw new Error("无法连接该 Wiki 所属的工作区");
  }
  await refreshWikiList(true);
}

async function refresh() {
  if (!canReplaceView()) return;
  await run(async () => {
    if (!context.value) {
      await loadRequestedSelection();
      return;
    }
    await refreshWikiList(true);
    if (sourceRoot.value === null || !currentWiki.value) {
      await loadSelection(undefined);
      return;
    }
    const current = document.value?.relativePath;
    const target = key.value;
    if (!target) return;
    const available = await wikiService.documents(target, activeSearch.value);
    const next = available.find((item) => item.relativePath === current) ?? available[0];
    documents.value = available;
    presentDocument(next ? await wikiService.read(target, next.relativePath) : null);
    if (historyOpen.value) history.value = await wikiService.history(target);
  });
}

async function openWiki(nextRoot: string, relativePath?: string) {
  if (!canReplaceView()) return;
  const requested = routeSelection();
  if (requested.root === nextRoot && requested.document === relativePath) {
    await run(() => loadSelection(nextRoot, relativePath));
    return;
  }
  await router.push({
    name: "wiki",
    query: { workspaceId: context.value?.id, sourceRoot: nextRoot, document: relativePath },
  });
}

async function searchDocuments() {
  if (!canReplaceView()) return;
  const target = key.value;
  if (!target) return;
  const query = search.value.trim();
  await run(async () => {
    documents.value = await wikiService.documents(target, query);
    activeSearch.value = query;
  });
}

function showScope(kind: "new" | "edit") {
  if (!canReplaceView()) return;
  const configured = currentWiki.value;
  if (kind === "new" && !unusedFolders.value.length) return;
  scopeFolder.value =
    kind === "edit" ? (configured?.sourceRootRelative ?? "") : (unusedFolders.value[0] ?? "");
  scopeRecursive.value = kind === "edit" ? (configured?.scopeRules.recursive ?? true) : true;
  scopeExclusions.value =
    kind === "edit" ? (configured?.scopeRules.exclusions.join("\n") ?? "") : "";
  scopeDialog.value = kind;
}

async function saveScope() {
  const workspaceId = context.value?.id;
  if (!workspaceId) return;
  const nextRoot = scopeFolder.value;
  const scope = {
    recursive: scopeRecursive.value,
    exclusions: [
      ...new Set(
        scopeExclusions.value
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean),
      ),
    ],
  };
  const saved = await run(async () => {
    await wikiService.configure({ workspaceId, sourceRoot: nextRoot }, scope);
    await refreshWikiList(true);
    scopeDialog.value = null;
  });
  if (saved) await openWiki(nextRoot);
}

async function saveDocument() {
  const current = document.value;
  const target = key.value;
  const workspaceRoot = context.value?.root;
  if (!current || !target || !workspaceRoot) return;
  if (!flushActiveTableEdit()) {
    toast.error("请完成表格单元格编辑后再保存");
    return;
  }
  const content = draft.value;
  if (!dirty.value) return;
  await run(async () => {
    const saved = await wikiService.save(
      target,
      current.relativePath,
      content,
      current.revision,
      workspaceRoot,
    );
    presentDocument(saved);
    toast.success("Wiki 文档已保存");
    documents.value = await wikiService.documents(target, activeSearch.value);
  });
}

function cancelEdit() {
  draft.value = document.value?.content ?? "";
  editing.value = false;
}

async function startAiReview() {
  const target = key.value;
  if (!target || !canReplaceView()) return;
  const operation = { workspaceId: target.workspaceId, id: crypto.randomUUID() };
  await run(async () => {
    await discardBatch();
    aiOperation.value = operation;
    reviewError.value = null;
    try {
      batch.value = await aiService.wikiPreview(
        target.workspaceId,
        target.sourceRoot,
        operation.id,
      );
    } finally {
      aiOperation.value = null;
    }
  });
}

function cancelAiReview() {
  const operation = aiOperation.value;
  if (operation) {
    void aiService.cancel(operation.workspaceId, operation.id).catch((error: unknown) => {
      toast.error(normalizeApiError(error).message);
    });
  }
}

async function openNote(relativePath: string) {
  const workspaceId = context.value?.id;
  if (!workspaceId || !canReplaceView()) return;
  const opened = await run(
    async () => {
      if (
        !(await noteSession.open(relativePath, workspaceId, {
          viaWiki: true,
          activateWorkspace: true,
        }))
      ) {
        throw noteSession.saveError ?? new Error("来源不可访问");
      }
    },
    (message) => toast.error(message),
  );
  if (!opened) return;
  workspace.selectNote(relativePath);
  await router.push("/");
}

async function openSource(source: WikiSource) {
  if (!source.available) return;
  if (source.kind === "note") {
    await openNote(source.relativePath);
    return;
  }
  const target = parseWikiDocumentPath(source.relativePath);
  if (target) await openWiki(target.sourceRoot, target.document);
  else toast.error("子 Wiki 摘要目前无法定位");
}

async function openReference(href: string) {
  const link = resolveWikiLink(renderedPath.value, href);
  if (!link) toast.info("此处只能打开工作区内可访问的 Markdown 文档");
  else if (link.kind === "wiki") await openWiki(link.sourceRoot, link.document);
  else await openNote(link.relativePath);
}

async function startReview(restoreReleaseId?: string) {
  const target = key.value;
  if (!target || !canReplaceView()) return;
  await run(async () => {
    await discardBatch();
    reviewError.value = null;
    batch.value = restoreReleaseId
      ? await wikiService.previewRestore(target, restoreReleaseId)
      : await wikiService.preview(target);
  });
}

async function publish(decisions: WikiReviewDecision[]) {
  const target = key.value;
  const active = batch.value;
  if (!target || !active) return;
  reviewError.value = null;
  await run(
    async () => {
      await wikiService.publish(target, active, decisions);
      batch.value = null;
      toast.success("Wiki 发布已完成");
      await refreshWikiList();
      const listed = await wikiService.documents(target);
      documents.value = listed;
      search.value = "";
      activeSearch.value = "";
      const selection =
        listed.find((item) => item.relativePath === document.value?.relativePath) ?? listed[0];
      presentDocument(selection ? await wikiService.read(target, selection.relativePath) : null);
      if (historyOpen.value) history.value = await wikiService.history(target);
    },
    (message) => {
      if (batch.value) reviewError.value = message;
      else error.value = message;
    },
  );
}

async function cancelReview() {
  await run(discardBatch, (message) => {
    reviewError.value = message;
  });
}

async function toggleHistory() {
  const target = key.value;
  if (!target || busy.value) return;
  if (historyOpen.value) {
    historyOpen.value = false;
    return;
  }
  await run(async () => {
    history.value = await wikiService.history(target);
    historyOpen.value = true;
  });
}

async function recover() {
  const target = key.value;
  if (!target || !canReplaceView()) return;
  await run(async () => {
    const completed = await wikiService.recover(target);
    if (!completed) {
      toast.info("没有需要继续的发布事务");
      return;
    }
    toast.success("发布事务已恢复");
    await refreshWikiList();
    await loadSelection(target.sourceRoot);
    if (historyOpen.value) history.value = await wikiService.history(target);
  });
}

onBeforeRouteLeave(canReplaceView);
onBeforeRouteUpdate(canReplaceView);
watch(router.currentRoute, () => {
  if (mounted && route.name === "wiki") void run(loadRequestedSelection);
});
onMounted(() => {
  mounted = true;
  void run(loadRequestedSelection);
});
onBeforeUnmount(() => {
  mounted = false;
  unregisterGuard();
  cancelAiReview();
  if (context.value && batch.value) {
    void wikiService.discard(context.value.id, batch.value.batchId).catch(() => undefined);
  }
});
</script>

<template>
  <main class="wiki-shell">
    <header class="wiki-header">
      <RouterLink to="/" class="btn" aria-label="返回笔记"><AppIcon name="back" />笔记</RouterLink>
      <RouterLink
        v-if="
          evidenceVisit &&
          evidenceVisit.workspaceId === context?.id &&
          evidenceVisit.root === context?.root
        "
        class="btn"
        to="/ai"
        >返回问答</RouterLink
      >
      <h1>Wiki</h1>
      <span v-if="context" class="workspace-name">{{ context.name }}</span>
      <button type="button" class="btn wiki-refresh" :disabled="busy" @click="refresh">
        <AppIcon name="refresh" />刷新
      </button>
    </header>

    <p v-if="error && !scopeDialog" class="wiki-error" role="alert">{{ error }}</p>
    <p v-if="!context" class="wiki-onboarding panel" role="status">
      {{ busy ? "正在读取工作区…" : "选择工作区后即可配置 Wiki。" }}
      <RouterLink v-if="!busy" class="btn" to="/workspaces">选择工作区</RouterLink>
    </p>

    <div v-else class="wiki-layout">
      <aside class="wiki-browser" aria-label="浏览 Wiki">
        <section class="wiki-sidebar-section">
          <div class="wiki-section-head">
            <h2>目录 Wiki</h2>
            <button
              class="btn btn-ghost"
              type="button"
              :disabled="busy || !unusedFolders.length"
              @click="showScope('new')"
            >
              <AppIcon name="plus" />新建 Wiki
            </button>
          </div>
          <p v-if="!wikis.length" class="muted">该工作区还没有配置 Wiki。</p>
          <button
            v-for="wiki in wikis"
            :key="wiki.wikiId"
            class="wiki-list-item"
            type="button"
            :aria-pressed="sourceRoot === wiki.sourceRootRelative"
            :disabled="busy"
            @click="openWiki(wiki.sourceRootRelative)"
          >
            <strong>{{ sourceLabel(wiki.sourceRootRelative) }}</strong>
            <span class="muted">{{ statusLabels[wiki.status] }}</span>
          </button>
        </section>

        <section v-if="currentWiki" class="wiki-sidebar-section">
          <h2>发布文档</h2>
          <form class="row wiki-search" @submit.prevent="searchDocuments">
            <input
              v-model="search"
              type="search"
              aria-label="搜索已发布 Wiki"
              placeholder="搜索 Wiki"
              :disabled="busy"
            />
            <button class="btn" type="submit" :disabled="busy">搜索</button>
          </form>
          <p v-if="!documents.length" class="muted">
            {{ activeSearch ? "没有搜索结果。" : "没有已发布的文档。" }}
          </p>
          <button
            v-for="item in documents"
            :key="item.relativePath"
            class="wiki-list-item"
            type="button"
            :aria-pressed="document?.relativePath === item.relativePath"
            :disabled="busy"
            @click="openWiki(currentWiki.sourceRootRelative, item.relativePath)"
          >
            <strong>{{ item.title }}</strong>
            <code>{{ item.relativePath }}</code>
            <span v-if="item.status !== 'fresh'" class="muted">{{
              statusLabels[item.status]
            }}</span>
          </button>
        </section>
      </aside>

      <section v-if="currentWiki" class="wiki-content">
        <header class="wiki-actions">
          <div class="wiki-header-text">
            <h2>{{ sourceLabel(currentWiki.sourceRootRelative) }}</h2>
            <span class="wiki-status" :data-status="currentWiki.status">{{
              statusLabels[currentWiki.status]
            }}</span>
          </div>
          <div class="row wrap">
            <button class="btn" type="button" :disabled="busy" @click="showScope('edit')">
              范围设置
            </button>
            <button class="btn" type="button" :disabled="busy" @click="toggleHistory">
              {{ historyOpen ? "隐藏历史" : "发布历史" }}
            </button>
            <button class="btn" type="button" :disabled="busy" @click="recover">
              恢复中断发布
            </button>
            <button class="btn btn-primary" type="button" :disabled="busy" @click="startReview()">
              生成审阅候选
            </button>
            <button
              v-if="aiAllowed && currentWiki.published"
              class="btn"
              type="button"
              :disabled="busy"
              title="向 OpenAI 发送工作区范围内的来源片段"
              @click="startAiReview"
            >
              生成 AI 增强候选
            </button>
            <button v-if="aiOperation" class="btn" type="button" @click="cancelAiReview">
              取消 AI 请求
            </button>
          </div>
        </header>

        <section v-if="historyOpen" class="wiki-history" aria-label="发布历史">
          <h3>发布历史</h3>
          <p v-if="!history.length" class="muted">暂无发布记录。</p>
          <ul v-else>
            <li v-for="release in history" :key="release.releaseId">
              <span>{{ titleDate(release.publishedAt) }}</span>
              <code :title="release.releaseId">{{ release.releaseId.slice(0, 12) }}</code>
              <span class="muted">{{ Object.keys(release.targetRevisions).length }} 篇</span>
              <button
                class="btn"
                type="button"
                :disabled="busy"
                @click="startReview(release.releaseId)"
              >
                预览恢复
              </button>
            </li>
          </ul>
        </section>

        <article v-if="document" class="wiki-document" aria-label="Wiki 文档">
          <header class="document-header">
            <div class="wiki-header-text">
              <h3>{{ document.title }}</h3>
              <code>{{ document.relativePath }}</code>
              <span class="wiki-status" :data-status="document.status">{{
                statusLabels[document.status]
              }}</span>
            </div>
            <div v-if="editing" class="row wrap">
              <span v-if="dirty" class="muted" role="status">未保存</span>
              <button class="btn" type="button" :disabled="busy" @click="cancelEdit">
                {{ dirty ? "放弃修改" : "结束编辑" }}
              </button>
              <button
                class="btn btn-primary"
                type="button"
                :disabled="busy || !dirty"
                @click="saveDocument"
              >
                保存
              </button>
            </div>
            <button v-else class="btn" type="button" :disabled="busy" @click="editing = true">
              <AppIcon name="edit" />编辑 Markdown
            </button>
          </header>

          <MarkdownEditor
            ref="wikiEditor"
            :key="`${renderedPath}-${editing ? 'edit' : 'view'}`"
            v-model="draft"
            :read-only="!editing || busy"
            :mode="editing ? 'source' : 'inline'"
            :note-path="renderedPath"
            :workspace-id="context.id"
            :height="'100%'"
            @open-link="openReference"
          />

          <section v-if="document.sources.length" class="source-list" aria-label="原始来源">
            <h4>来源</h4>
            <ul>
              <li
                v-for="(source, index) in document.sources"
                :key="`${source.relativePath}-${index}`"
              >
                <button
                  class="btn btn-ghost"
                  type="button"
                  :disabled="busy || !source.available"
                  @click="openSource(source)"
                >
                  {{ source.relativePath }}
                </button>
                <span v-if="!source.available" class="muted">缺失</span>
                <span v-else-if="source.kind === 'child_summary'" class="muted">子 Wiki 摘要</span>
                <span v-if="source.anchor" class="muted">{{ source.anchor }}</span>
              </li>
            </ul>
          </section>
        </article>
        <div v-else class="wiki-empty muted">
          <AppIcon name="file" :size="26" />
          <p>
            {{
              currentWiki.published ? "没有可打开的文档。" : "生成候选并确认发布后，即可浏览 Wiki。"
            }}
          </p>
        </div>
      </section>
      <div v-else class="wiki-empty muted">
        <AppIcon name="folder" :size="26" />
        <p>选择一个目录 Wiki。</p>
      </div>
    </div>

    <BaseDialog
      :open="scopeDialog !== null"
      :title="scopeDialog === 'edit' ? 'Wiki 范围设置' : '新建目录 Wiki'"
      width="520px"
      @close="!busy && (scopeDialog = null)"
    >
      <p v-if="error" class="wiki-inline-error" role="alert">{{ error }}</p>
      <form class="scope-form" @submit.prevent="saveScope">
        <label
          >源目录
          <select v-model="scopeFolder" :disabled="busy || scopeDialog === 'edit'">
            <option v-if="scopeDialog === 'edit'" :value="scopeFolder">
              {{ sourceLabel(scopeFolder) }}
            </option>
            <option v-for="folder in unusedFolders" v-else :key="folder" :value="folder">
              {{ sourceLabel(folder) }}
            </option>
          </select>
        </label>
        <label class="row"
          ><input v-model="scopeRecursive" type="checkbox" :disabled="busy" />包含子目录</label
        >
        <label
          >排除相对路径，每行一个
          <textarea v-model="scopeExclusions" rows="4" placeholder="归档/旧版本" :disabled="busy" />
        </label>
      </form>
      <template #footer>
        <button class="btn" type="button" :disabled="busy" @click="scopeDialog = null">取消</button>
        <button class="btn btn-primary" type="button" :disabled="busy" @click="saveScope">
          保存范围
        </button>
      </template>
    </BaseDialog>

    <WikiReview
      v-if="batch"
      :key="batch.batchId"
      :batch="batch"
      :busy="busy"
      :error="reviewError"
      @cancel="cancelReview"
      @publish="publish"
    />
  </main>
</template>

<style scoped>
.wiki-shell {
  min-height: 0;
  height: 100vh;
  display: flex;
  flex-direction: column;
}

.wiki-header {
  min-height: 58px;
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-2) var(--space-5);
  border-bottom: 1px solid var(--color-border);
  background: var(--color-surface);
}

.wiki-header h1 {
  margin: 0;
  font-size: 20px;
}

.workspace-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--color-text-muted);
}

.wiki-refresh {
  margin-left: auto;
}

.wiki-layout {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(180px, 245px) minmax(0, 1fr);
}

.wiki-browser {
  overflow: auto;
  background: var(--color-surface-muted);
  border-right: 1px solid var(--color-border);
  padding: var(--space-3);
}

.wiki-sidebar-section + .wiki-sidebar-section {
  margin-top: var(--space-4);
  padding-top: var(--space-3);
  border-top: 1px solid var(--color-border);
}

.wiki-section-head,
.wiki-actions,
.document-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.wiki-sidebar-section h2,
.wiki-history h3,
.source-list h4 {
  margin: var(--space-1) 0;
  font-size: 13px;
}

.wiki-list-item {
  width: 100%;
  display: grid;
  gap: 2px;
  text-align: left;
  overflow-wrap: anywhere;
  margin-top: var(--space-1);
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  padding: var(--space-2);
  background: transparent;
  cursor: pointer;
}

.wiki-list-item:is(:hover, [aria-pressed="true"]) {
  border-color: var(--color-border);
  background: var(--color-surface);
}

.wiki-list-item[aria-pressed="true"] {
  color: var(--color-accent);
}

.wiki-list-item code {
  font-size: 12px;
}

.wiki-search {
  margin-top: var(--space-2);
}

.wiki-search input,
.scope-form select,
.scope-form textarea {
  min-width: 0;
  padding: 5px var(--space-2);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface);
}

.wiki-search input {
  width: 100%;
}

.wiki-content {
  min-height: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  background: var(--color-surface);
}

.wiki-actions,
.document-header,
.wiki-history,
.source-list {
  padding: var(--space-3) var(--space-4);
  border-bottom: 1px solid var(--color-border);
}

.wiki-header-text {
  min-width: 0;
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: var(--space-2);
  overflow-wrap: anywhere;
}

.wiki-header-text h2,
.wiki-header-text h3 {
  margin: 0;
}

.wiki-header-text h2 {
  font-size: 17px;
}

.wiki-header-text h3 {
  font-size: 15px;
}

.wiki-header-text code {
  color: var(--color-text-muted);
  font-size: 12px;
}

.wiki-status {
  font-size: 12px;
  color: var(--color-text-muted);
}
.wiki-status[data-status="fresh"] {
  color: var(--color-success);
}
.wiki-status[data-status="stale"],
.wiki-status[data-status="source_missing"],
.wiki-status[data-status="conflict"] {
  color: var(--color-warning);
}

.wiki-document {
  min-height: 0;
  display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto;
  flex: 1;
}

.wiki-history {
  max-height: 160px;
  overflow: auto;
  background: var(--color-surface-muted);
}

.source-list {
  max-height: 140px;
  overflow: auto;
  border-block: 1px solid var(--color-border);
}

.wiki-history ul,
.source-list ul {
  margin: 0;
  padding: 0;
  list-style: none;
}

.wiki-history li,
.source-list li {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
  overflow-wrap: anywhere;
}

.wiki-history li + li {
  margin-top: var(--space-1);
}

.wiki-empty {
  display: grid;
  min-height: 0;
  place-content: center;
  justify-items: center;
  padding: var(--space-4);
}

.wiki-onboarding {
  margin: var(--space-4);
  padding: var(--space-4);
}

.wiki-error,
.wiki-inline-error {
  color: var(--color-danger);
  padding: var(--space-2) var(--space-4);
  margin: 0;
  background: var(--color-danger-soft);
}

.scope-form {
  display: grid;
  gap: var(--space-3);
}
.scope-form label:not(.row) {
  display: grid;
  gap: var(--space-1);
}
</style>

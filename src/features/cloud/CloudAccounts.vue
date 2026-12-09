<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, shallowRef, watch } from "vue";
import AppIcon from "@/components/ui/AppIcon.vue";
import { cloudService } from "@/services/cloud.service";
import { normalizeApiError } from "@/services/ipc";
import { syncService } from "@/services/sync.service";
import { systemService } from "@/services/system.service";
import { useToastStore } from "@/stores/toast";
import { useWorkspaceStore } from "@/stores/workspace";
import type {
  CloudAccount,
  CloudBinding,
  CloudLoginStart,
  CloudOrganization,
  CloudProviderInfo,
  CloudRepository,
  SyncMode,
} from "@/types/api";

type RemoteSelection = { accountId: string; workspaceId: string };

const props = withDefaults(
  defineProps<{ embedded?: boolean; legacyControls?: boolean; pickExisting?: boolean }>(),
  {
    embedded: false,
    legacyControls: true,
  },
);
const emit = defineEmits<{ choose: [repository: CloudRepository, accountId: string] }>();
const toast = useToastStore();
const workspace = useWorkspaceStore();

const providers = ref<CloudProviderInfo[]>([]);
const provider = computed(() => providers.value.find((item) => item.id === "github"));
const giteeProviderReady = computed(() =>
  providers.value.some((item) => item.id === "gitee" && item.configured),
);
const accounts = ref<CloudAccount[]>([]);
const selectedAccountId = ref<string | null>(null);
const organizations = ref<CloudOrganization[]>([]);
const repositories = ref<CloudRepository[]>([]);
const repoWarnings = ref<string[]>([]);
const repoSearch = ref("");
const loadingRepos = ref(false);
const nextPage = ref<number | null>(null);
let lastSearch = "";
const binding = ref<CloudBinding | null>(null);
const workspaceSyncMode = ref<SyncMode>("disabled");
const changingMode = ref(false);
const bindingBusy = ref(false);
const bindTarget = ref<{ repo: CloudRepository; selection: RemoteSelection } | null>(null);
const bindBranch = ref("main");
const bindWarnings = ref<string[]>([]);
let repositoryRequest = 0;

const giteeLoginOpen = ref(false);
const giteeToken = ref("");
const giteeLoginBusy = ref(false);

const login = ref<CloudLoginStart | null>(null);
const loginStatus = ref("正在启动 GitHub 授权…");
const loginRemaining = ref(0);
const loginBusy = ref(false);
const loginError = ref<string | null>(null);
let loginTimer: number | null = null;
let pollTimer: number | null = null;
let pollInFlight = false;

const createSelection = shallowRef<RemoteSelection | null>(null);
const createBusy = ref(false);
const createForm = reactive({
  ownerType: "user" as "user" | "organization",
  organization: "",
  name: "quicknote-notes",
  description: "",
  branch: "main",
});

const selectedAccount = computed(
  () => accounts.value.find((account) => account.id === selectedAccountId.value) ?? null,
);
const providerReady = computed(() => provider.value?.configured === true);
const canRequestRepositories = computed(
  () =>
    props.legacyControls &&
    workspaceSyncMode.value === "enabled" &&
    selectedAccount.value?.status === "active",
);
const canCreateOrg = computed(
  () =>
    providers.value.some(
      (item) => item.id === selectedAccount.value?.provider && item.createOrgRepo,
    ) && organizations.value.length > 0,
);

function accountPlatform(id: string): string {
  return providers.value.find((item) => item.id === id)?.name ?? id;
}

function remoteSelection(): RemoteSelection | null {
  const workspaceId = workspace.currentWorkspaceId;
  const accountId = selectedAccountId.value;
  return canRequestRepositories.value && workspaceId && accountId
    ? { workspaceId, accountId }
    : null;
}

function isSelected(selection: RemoteSelection): boolean {
  return (
    canRequestRepositories.value &&
    workspace.currentWorkspaceId === selection.workspaceId &&
    selectedAccountId.value === selection.accountId
  );
}

function clearRepositories() {
  repositoryRequest += 1;
  repositories.value = [];
  nextPage.value = null;
  organizations.value = [];
  loadingRepos.value = false;
  repoWarnings.value = [];
  bindTarget.value = null;
  bindWarnings.value = [];
  createSelection.value = null;
}

function fail(prefix: string, error: unknown) {
  toast.error(`${prefix}：${normalizeApiError(error).message}`);
}

function formatTime(value: string | null): string {
  if (!value) return "未知";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString("zh-CN");
}

function accountStatusLabel(account: CloudAccount): string {
  if (account.status === "active") return "已连接";
  if (account.status === "needs_reauth") return "需要重新授权";
  return "已撤销";
}

function repoReadOnly(repo: CloudRepository): boolean {
  return repo.permissions?.push === false;
}

function openInstall() {
  const url = provider.value?.installUrl;
  if (url) void systemService.openUrl(url);
}

async function loadProvider() {
  try {
    providers.value = await cloudService.providers();
  } catch (error) {
    fail("读取云端 Provider 失败", error);
  }
}

async function loadAccounts() {
  try {
    accounts.value = await cloudService.accounts();
    if (!selectedAccount.value) {
      selectedAccountId.value =
        accounts.value.find((account) => account.id === binding.value?.accountId)?.id ??
        accounts.value[0]?.id ??
        null;
    }
  } catch (error) {
    fail("读取云端账号失败", error);
  }
}

async function loadWorkspace() {
  const workspaceId = workspace.currentWorkspaceId;
  clearRepositories();
  binding.value = null;
  workspaceSyncMode.value = "disabled";
  if (!workspaceId || !props.legacyControls) return;
  try {
    const [status, currentBinding] = await Promise.all([
      syncService.getStatus(workspaceId),
      cloudService.binding(workspaceId),
    ]);
    if (workspace.currentWorkspaceId !== workspaceId || !props.legacyControls) return;
    binding.value = currentBinding;
    workspaceSyncMode.value = status.syncMode;
    if (currentBinding?.accountId) selectedAccountId.value = currentBinding.accountId;
  } catch (error) {
    if (workspace.currentWorkspaceId === workspaceId && props.legacyControls) {
      fail("读取工作区绑定失败", error);
    }
  }
}

async function changeSyncMode(mode: SyncMode) {
  const workspaceId = workspace.currentWorkspaceId;
  if (!workspaceId) return;
  changingMode.value = true;
  try {
    await syncService.setMode(mode, workspaceId);
    if (workspace.currentWorkspaceId === workspaceId) await loadWorkspace();
  } catch (error) {
    fail("更新同步状态失败", error);
  } finally {
    changingMode.value = false;
  }
}

async function loadRepositories(append = false) {
  const selection = remoteSelection();
  if (!selection) return;
  const { accountId, workspaceId } = selection;
  const search = repoSearch.value.trim();
  append = append && lastSearch === search;
  const pageNumber = append ? nextPage.value : 1;
  if (!pageNumber) return;
  const request = ++repositoryRequest;
  loadingRepos.value = true;
  try {
    const page = await cloudService.repositories(accountId, {
      workspaceId,
      ...(pageNumber > 1 ? { page: pageNumber } : {}),
      search: search || undefined,
    });
    if (!isSelected(selection) || request !== repositoryRequest) return;
    const previous = append ? repositories.value : [];
    repositories.value = [
      ...previous,
      ...page.items.filter(
        (item) => !previous.some((old) => old.providerRepoId === item.providerRepoId),
      ),
    ];
    nextPage.value = page.hasMore ? pageNumber + 1 : null;
    lastSearch = search;
    repoWarnings.value = page.warnings;
  } catch (error) {
    if (isSelected(selection) && request === repositoryRequest) {
      fail("读取仓库失败", error);
      if (!append) {
        repositories.value = [];
        nextPage.value = null;
      }
      await loadAccounts();
    }
  } finally {
    if (request === repositoryRequest) loadingRepos.value = false;
  }
}

function selectAccount(accountId: string) {
  clearRepositories();
  selectedAccountId.value = accountId;
  void loadRepositories();
}

function stopLoginTimers() {
  if (loginTimer !== null) {
    window.clearInterval(loginTimer);
    loginTimer = null;
  }
  if (pollTimer !== null) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
}

async function pollLogin() {
  if (!login.value || pollInFlight) return;
  const sessionId = login.value.sessionId;
  pollInFlight = true;
  try {
    const result = await cloudService.pollGithubLogin(sessionId);
    if (login.value?.sessionId !== sessionId) return;
    if (result.interval) login.value.interval = result.interval;
    if (result.message) loginStatus.value = result.message;
    if (result.status === "success") {
      stopLoginTimers();
      loginStatus.value = `已连接 GitHub：${result.account?.login ?? ""}`;
      toast.success(`GitHub 登录成功：${result.account?.login ?? ""}`);
      login.value = null;
      await loadAccounts();
      if (result.account) selectAccount(result.account.id);
    } else if (result.status !== "pending") {
      stopLoginTimers();
      loginError.value = result.message ?? "GitHub 授权失败";
      login.value = null;
    }
  } catch (error) {
    if (login.value?.sessionId !== sessionId) return;
    stopLoginTimers();
    loginError.value = normalizeApiError(error).message;
    login.value = null;
  } finally {
    pollInFlight = false;
  }
}

async function beginLogin() {
  if (!providerReady.value) {
    toast.error(provider.value?.message ?? "GitHub Provider 未配置");
    return;
  }
  loginError.value = null;
  loginBusy.value = true;
  try {
    const start = await cloudService.beginGithubLogin();
    login.value = start;
    loginRemaining.value = start.expiresIn;
    loginStatus.value = "等待用户在 GitHub 输入授权码";
    stopLoginTimers();
    loginTimer = window.setInterval(() => {
      loginRemaining.value = Math.max(0, loginRemaining.value - 1);
      if (loginRemaining.value === 0) {
        stopLoginTimers();
        loginStatus.value = "授权码已过期，请重新开始";
        login.value = null;
      }
    }, 1000);
    pollTimer = window.setInterval(
      () => {
        void pollLogin();
      },
      Math.max(5, start.interval) * 1000,
    );
  } catch (error) {
    fail("启动 GitHub 登录失败", error);
  } finally {
    loginBusy.value = false;
  }
}

async function copyUserCode() {
  if (!login.value) return;
  try {
    await navigator.clipboard.writeText(login.value.userCode);
    toast.success("授权码已复制");
  } catch {
    toast.error("复制失败，请手动选择授权码");
  }
}

async function cancelLogin() {
  const sessionId = login.value?.sessionId;
  stopLoginTimers();
  login.value = null;
  loginError.value = null;
  loginStatus.value = "已取消授权";
  if (sessionId) {
    try {
      await cloudService.cancelGithubLogin(sessionId);
    } catch {
      // 会话可能已过期，忽略。
    }
  }
}

function closeGiteeLogin() {
  if (giteeLoginBusy.value) return;
  giteeToken.value = "";
  giteeLoginOpen.value = false;
}

async function addGiteeAccount() {
  const token = giteeToken.value.trim();
  if (!token || giteeLoginBusy.value) return;
  giteeToken.value = "";
  giteeLoginBusy.value = true;
  try {
    const account = await cloudService.addGiteeAccount(token);
    giteeLoginOpen.value = false;
    await loadAccounts();
    selectAccount(account.id);
    toast.success(`已连接 Gitee 账号 ${account.login}`);
  } catch (error) {
    fail("连接 Gitee 账号失败", error);
  } finally {
    giteeLoginBusy.value = false;
  }
}

async function logout(account: CloudAccount) {
  try {
    await cloudService.logoutAccount(account.id);
    if (selectedAccountId.value === account.id) {
      selectedAccountId.value = null;
      clearRepositories();
    }
    await loadAccounts();
    toast.success(`已退出 ${accountPlatform(account.provider)} 账号 ${account.login}`);
  } catch (error) {
    fail("退出账号失败", error);
  }
}

function startBind(repo: CloudRepository) {
  const selection = remoteSelection();
  if (!selection || repo.provider !== selectedAccount.value?.provider) return;
  if (repoReadOnly(repo)) {
    toast.error("该仓库为只读，不能绑定为双向同步仓库");
    return;
  }
  if (props.pickExisting) {
    emit("choose", repo, selection.accountId);
    return;
  }
  bindTarget.value = { repo, selection };
  bindBranch.value = repo.defaultBranch || "main";
  bindWarnings.value = [];
}

async function bindWorkspace() {
  const target = bindTarget.value;
  if (!target || !isSelected(target.selection) || bindingBusy.value) return;
  const { repo, selection } = target;
  bindingBusy.value = true;
  bindWarnings.value = [];
  try {
    const result = await cloudService.bindWorkspace({
      ...selection,
      owner: repo.owner,
      repo: repo.name,
      branch: bindBranch.value.trim() || repo.defaultBranch || "main",
      overwrite: binding.value !== null,
    });
    if (workspace.currentWorkspaceId === selection.workspaceId) {
      binding.value = result.binding;
      bindWarnings.value = result.warnings;
      bindTarget.value = null;
    }
    toast.success(`已绑定 ${result.binding.repository?.fullName ?? result.binding.remoteUrl}`);
  } catch (error) {
    fail("绑定仓库失败", error);
  } finally {
    bindingBusy.value = false;
  }
}

async function unbind() {
  const workspaceId = workspace.currentWorkspaceId;
  if (!workspaceId || bindingBusy.value) return;
  if (!window.confirm("解绑后不会删除本地笔记与 .git；确定解绑当前工作区？")) return;
  bindingBusy.value = true;
  try {
    await cloudService.unbind(workspaceId);
    if (workspace.currentWorkspaceId === workspaceId) await loadWorkspace();
    toast.success("已解绑当前工作区");
  } catch (error) {
    fail("解绑失败", error);
  } finally {
    bindingBusy.value = false;
  }
}

async function openCreateDialog() {
  const selection = remoteSelection();
  if (!selection) return;
  createForm.ownerType = "user";
  createForm.organization = "";
  createForm.name = "quicknote-notes";
  createForm.description = "";
  createForm.branch = "main";
  organizations.value = [];
  createSelection.value = selection;
  if (
    !providers.value.some(
      (item) => item.id === selectedAccount.value?.provider && item.createOrgRepo,
    )
  )
    return;
  try {
    const items = await cloudService.organizations(selection.accountId, selection.workspaceId);
    if (createSelection.value === selection) organizations.value = items;
  } catch {
    if (createSelection.value === selection) organizations.value = [];
  }
}

async function createRepository() {
  const selection = createSelection.value;
  if (!selection || !isSelected(selection) || createBusy.value) return;
  const name = createForm.name.trim();
  if (!name) {
    toast.error("请填写仓库名称");
    return;
  }
  createBusy.value = true;
  try {
    const repo = await cloudService.createRepository(selection.accountId, selection.workspaceId, {
      ownerType: createForm.ownerType,
      organization: createForm.ownerType === "organization" ? createForm.organization : undefined,
      name,
      description: createForm.description.trim() || undefined,
      private: true,
      defaultBranch: createForm.branch.trim() || "main",
    });
    if (createSelection.value === selection) createSelection.value = null;
    toast.success(`已创建私有仓库 ${repo.fullName}`);
    if (isSelected(selection)) {
      await loadRepositories();
      if (isSelected(selection)) startBind(repo);
    }
  } catch (error) {
    fail("创建私有仓库失败", error);
  } finally {
    createBusy.value = false;
  }
}

onMounted(async () => {
  await workspace.refreshStatus();
  await loadProvider();
  await loadWorkspace();
  await loadAccounts();
  if (props.pickExisting) await loadRepositories();
});

watch([() => workspace.currentWorkspaceId, () => props.legacyControls], loadWorkspace);
onUnmounted(() => {
  clearRepositories();
  giteeToken.value = "";
  void cancelLogin();
});
</script>

<template>
  <div class="cloud-page" :class="{ embedded: props.embedded }">
    <header v-if="!props.embedded" class="cloud-header">
      <h1>云端账户</h1>
      <div class="row">
        <RouterLink class="btn" to="/">返回笔记</RouterLink>
        <RouterLink class="btn" to="/sync">同步中心</RouterLink>
      </div>
    </header>

    <div v-if="provider && !provider.configured" class="panel notice">
      <AppIcon name="alert" />
      <div>
        <strong>GitHub Provider 未配置</strong>
        <p class="muted small">
          {{ provider.message ?? "请设置 GITHUB_APP_CLIENT_ID 后重启 QuickNote。" }}
        </p>
      </div>
    </div>

    <div class="cloud-grid" :class="{ 'accounts-only': !props.legacyControls || pickExisting }">
      <section class="panel">
        <div class="panel-title-row">
          <h2>账号</h2>
          <div class="row">
            <button class="btn" :disabled="loginBusy || !providerReady" @click="beginLogin">
              添加 GitHub 账号
            </button>
            <button
              class="btn"
              :disabled="!giteeProviderReady || giteeLoginBusy"
              @click="giteeLoginOpen = true"
            >
              添加 Gitee 账号
            </button>
          </div>
        </div>
        <div v-if="!accounts.length" class="empty-box">
          <p class="muted">选择要添加的账号。</p>
        </div>
        <div v-else class="account-list">
          <div
            v-for="account in accounts"
            :key="account.id"
            class="account-item"
            :class="{ active: account.id === selectedAccountId }"
            role="button"
            tabindex="0"
            @click="selectAccount(account.id)"
            @keyup.enter="selectAccount(account.id)"
          >
            <span class="avatar placeholder" aria-hidden="true">{{
              account.provider === "gitee" ? "GT" : "GH"
            }}</span>
            <span class="account-main">
              <strong>{{ account.login }}</strong>
              <span class="muted small"
                >{{ accountPlatform(account.provider)
                }}<template v-if="account.displayName && account.displayName !== account.login">
                  · {{ account.displayName }}</template
                ></span
              >
            </span>
            <span
              class="pill"
              :class="{ ok: account.status === 'active', danger: account.status !== 'active' }"
            >
              {{ accountStatusLabel(account) }}
            </span>
            <span class="muted small">{{ account.bindingCount }} 个绑定</span>
            <button
              class="btn btn-ghost small"
              type="button"
              title="移除本机凭据，保留工作区绑定"
              @click.stop="logout(account)"
            >
              退出
            </button>
          </div>
        </div>
      </section>

      <section v-if="props.legacyControls && !pickExisting" class="panel">
        <h2>当前笔记库绑定</h2>
        <div v-if="workspace.configured" class="row">
          <span class="pill" :class="{ ok: workspaceSyncMode === 'enabled' }">
            {{
              workspaceSyncMode === "enabled"
                ? "同步已启用"
                : workspaceSyncMode === "paused"
                  ? "同步已暂停"
                  : "同步未启用"
            }}
          </span>
          <button
            v-if="workspaceSyncMode !== 'enabled'"
            class="btn"
            :disabled="changingMode"
            @click="changeSyncMode('enabled')"
          >
            {{ workspaceSyncMode === "paused" ? "恢复当前工作区同步" : "启用当前工作区同步" }}
          </button>
        </div>
        <div v-if="!workspace.configured" class="empty-box">
          <p class="muted">请先选择本地笔记目录。</p>
        </div>
        <template v-else-if="binding">
          <dl class="kv">
            <dt>平台</dt>
            <dd>{{ accountPlatform(binding.provider) }}</dd>
            <dt>账号</dt>
            <dd>{{ binding.accountLogin ?? binding.accountId ?? "PAT" }}</dd>
            <dt>仓库</dt>
            <dd class="mono wrap">{{ binding.repository?.fullName ?? binding.remoteUrl }}</dd>
            <dt>分支</dt>
            <dd>{{ binding.branch }}</dd>
            <dt>模式</dt>
            <dd>{{ binding.mode === "oauth" ? "GitHub 设备授权" : "私人令牌" }}</dd>
            <dt>最近同步</dt>
            <dd>{{ formatTime(binding.lastSyncAt) }}</dd>
          </dl>
          <div class="row">
            <RouterLink class="btn btn-primary" to="/sync">前往同步</RouterLink>
            <button class="btn" :disabled="bindingBusy" @click="unbind">解绑当前工作区</button>
          </div>
        </template>
        <div v-else class="empty-box">
          <p class="muted">当前笔记库没有云端账号绑定。</p>
        </div>
      </section>
    </div>

    <section v-if="props.legacyControls" class="panel">
      <div class="panel-title-row">
        <h2>{{ selectedAccount ? accountPlatform(selectedAccount.provider) : "云端" }}仓库</h2>
        <div class="row">
          <input
            v-model="repoSearch"
            class="search-input"
            type="search"
            placeholder="搜索仓库名称或描述"
            :disabled="!canRequestRepositories"
            @keyup.enter="loadRepositories()"
          />
          <button
            class="btn"
            :disabled="!canRequestRepositories || loadingRepos"
            @click="loadRepositories()"
          >
            {{ loadingRepos ? "加载中…" : "刷新" }}
          </button>
          <button
            v-if="!pickExisting"
            class="btn btn-primary"
            :disabled="!canRequestRepositories || createBusy"
            @click="openCreateDialog"
          >
            创建私有仓库
          </button>
        </div>
      </div>
      <p v-if="workspaceSyncMode !== 'enabled'" class="muted small">
        启用当前工作区同步后可查询或创建仓库。
      </p>
      <p v-else-if="!selectedAccount" class="muted small">请先选择一个账号。</p>
      <p v-else-if="selectedAccount.status !== 'active'" class="muted small">
        请重新授权所选账号。
      </p>
      <ul v-if="repoWarnings.length" class="warnings">
        <li v-for="warning in repoWarnings" :key="warning">{{ warning }}</li>
      </ul>
      <div v-if="canRequestRepositories && !repositories.length && !loadingRepos" class="empty-box">
        <p class="muted">
          点击「刷新」查询该账号的仓库。
          <button
            v-if="selectedAccount?.provider === 'github' && provider?.installUrl"
            class="btn btn-ghost small"
            type="button"
            @click="openInstall"
          >
            安装并授权仓库
          </button>
        </p>
      </div>
      <div v-else class="repo-list">
        <div v-for="repo in repositories" :key="repo.providerRepoId" class="repo-item">
          <div class="repo-main">
            <div class="row wrap">
              <strong class="mono">{{ repo.fullName }}</strong>
              <span class="pill" :class="{ ok: repo.private }">
                {{ repo.private ? "私有" : "公开" }}
              </span>
              <span v-if="repoReadOnly(repo)" class="pill danger">只读</span>
            </div>
            <p v-if="repo.description" class="muted small">{{ repo.description }}</p>
            <p class="muted small">
              默认分支 {{ repo.defaultBranch }} · 更新于 {{ formatTime(repo.updatedAt) }}
            </p>
          </div>
          <button
            class="btn"
            :disabled="!canRequestRepositories || repoReadOnly(repo) || bindingBusy"
            @click="startBind(repo)"
          >
            {{ pickExisting ? "选择此仓库" : "选择绑定" }}
          </button>
        </div>
      </div>

      <button
        v-if="nextPage"
        class="btn"
        :disabled="loadingRepos || !canRequestRepositories"
        @click="loadRepositories(true)"
      >
        更多仓库
      </button>
      <div v-if="bindTarget" class="bind-box">
        <h3>绑定到当前笔记库</h3>
        <p class="mono">{{ bindTarget.repo.fullName }}</p>
        <p v-if="binding" class="muted small">确认后将替换当前工作区的绑定。</p>
        <label class="field">
          <span>分支</span>
          <input v-model="bindBranch" type="text" spellcheck="false" placeholder="main" />
        </label>
        <p class="muted small">当前工作区：{{ workspace.root ?? "未选择" }}</p>
        <ul v-if="bindWarnings.length" class="warnings">
          <li v-for="warning in bindWarnings" :key="warning">{{ warning }}</li>
        </ul>
        <div class="row">
          <button class="btn btn-primary" :disabled="bindingBusy" @click="bindWorkspace">
            {{ bindingBusy ? "绑定中…" : "确认绑定" }}
          </button>
          <button class="btn" :disabled="bindingBusy" @click="bindTarget = null">取消</button>
        </div>
      </div>
    </section>

    <div v-if="login || loginError" class="modal-overlay">
      <div class="modal-card" role="dialog" aria-modal="true">
        <header>
          <h2>使用 GitHub 登录</h2>
          <button class="icon-btn" title="关闭" @click="cancelLogin">×</button>
        </header>
        <div v-if="login" class="device-code-box">
          <p>在 GitHub 页面输入以下授权码：</p>
          <div class="device-code mono">{{ login.userCode }}</div>
          <p class="muted small">{{ loginStatus }} · 剩余 {{ loginRemaining }} 秒</p>
          <div class="row">
            <button class="btn" @click="copyUserCode">复制授权码</button>
            <button class="btn" @click="systemService.openUrl(login.verificationUri)">
              打开 GitHub
            </button>
            <button class="btn" @click="cancelLogin">取消授权</button>
          </div>
        </div>
        <div v-else class="empty-box">
          <p class="muted">{{ loginError }}</p>
          <button
            class="btn"
            @click="
              loginError = null;
              beginLogin();
            "
          >
            重试
          </button>
        </div>
      </div>
    </div>

    <div v-if="giteeLoginOpen" class="modal-overlay">
      <form
        class="modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="gitee-login-title"
        @submit.prevent="addGiteeAccount"
      >
        <header>
          <h2 id="gitee-login-title">添加 Gitee 账号</h2>
          <button
            class="icon-btn"
            type="button"
            title="关闭"
            :disabled="giteeLoginBusy"
            @click="closeGiteeLogin"
          >
            ×
          </button>
        </header>
        <label class="field">
          <span>Gitee 私人令牌</span>
          <input
            v-model="giteeToken"
            type="password"
            autocomplete="off"
            spellcheck="false"
            :disabled="giteeLoginBusy"
          />
        </label>
        <div class="row">
          <button
            class="btn btn-primary"
            type="submit"
            :disabled="giteeLoginBusy || !giteeToken.trim()"
          >
            {{ giteeLoginBusy ? "校验中…" : "验证并保存" }}
          </button>
          <button
            class="btn"
            type="button"
            @click="systemService.openUrl('https://gitee.com/profile/personal_access_tokens')"
          >
            打开 Gitee 令牌管理
          </button>
        </div>
      </form>
    </div>

    <div v-if="createSelection" class="modal-overlay">
      <div class="modal-card" role="dialog" aria-modal="true">
        <header>
          <h2>创建 {{ accountPlatform(selectedAccount?.provider ?? "") }} 私有仓库</h2>
          <button
            class="icon-btn"
            title="关闭"
            :disabled="createBusy"
            @click="createSelection = null"
          >
            ×
          </button>
        </header>
        <div class="form-grid">
          <label>
            <span>归属</span>
            <select v-model="createForm.ownerType">
              <option value="user">个人账号</option>
              <option value="organization" :disabled="!canCreateOrg">组织</option>
            </select>
          </label>
          <label v-if="createForm.ownerType === 'organization'">
            <span>组织</span>
            <select v-model="createForm.organization">
              <option value="" disabled>请选择组织</option>
              <option v-for="org in organizations" :key="org.login" :value="org.login">
                {{ org.login }}
              </option>
            </select>
          </label>
          <label>
            <span>仓库名称</span>
            <input v-model="createForm.name" type="text" spellcheck="false" maxlength="100" />
          </label>
          <label v-if="selectedAccount?.provider !== 'gitee'">
            <span>默认分支</span>
            <input v-model="createForm.branch" type="text" spellcheck="false" placeholder="main" />
          </label>

          <label class="span-2">
            <span>描述（可选）</span>
            <input v-model="createForm.description" type="text" maxlength="200" />
          </label>
        </div>
        <p v-if="createForm.ownerType === 'organization' && !canCreateOrg" class="warnings">
          当前账号没有可用的组织，或 App 未安装到组织。
        </p>
        <div class="row">
          <button class="btn btn-primary" :disabled="createBusy" @click="createRepository">
            {{ createBusy ? "创建中…" : "创建私有仓库" }}
          </button>
          <button class="btn" :disabled="createBusy" @click="createSelection = null">取消</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.cloud-page {
  display: flex;
  min-height: 100vh;
  flex-direction: column;
  gap: var(--space-4);
  padding: var(--space-5);
  background: var(--color-bg);
  overflow-y: auto;
}

/* 嵌入「云同步」统一入口时，页面外壳与滚动交给父级。 */
.cloud-page.embedded {
  min-height: 0;
  flex: 1;
  padding: 0;
  background: transparent;
  overflow: visible;
}

.cloud-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-4);
}

.cloud-header h1 {
  margin: 0 0 4px;
  font-size: 22px;
}

.cloud-header p {
  margin: 0;
}

.cloud-grid {
  display: grid;
  gap: var(--space-4);
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.cloud-grid.accounts-only {
  grid-template-columns: minmax(0, 1fr);
}

.panel {
  padding: var(--space-4) var(--space-5);
}

.panel h2 {
  margin: 0 0 var(--space-3);
  font-size: 15px;
}

.panel-title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  margin-bottom: var(--space-3);
}

.panel-title-row h2 {
  margin: 0;
}

.notice {
  display: flex;
  gap: var(--space-3);
  align-items: flex-start;
  border: 1px solid var(--color-warning);
  background: color-mix(in srgb, var(--color-warning) 8%, var(--color-surface));
}

.account-list,
.repo-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.account-item {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  width: 100%;
  padding: 8px 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface);
  color: var(--color-text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.account-item.active {
  border-color: var(--color-accent);
  background: var(--color-accent-soft);
}

.avatar {
  width: 30px;
  height: 30px;
  border-radius: 50%;
  object-fit: cover;
}

.avatar.placeholder {
  display: grid;
  place-items: center;
  background: var(--color-surface-muted);
  color: var(--color-text-muted);
  font-size: 12px;
  font-weight: 700;
}

.account-main {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
}

.repo-item {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: 10px 12px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface);
}

.repo-main {
  min-width: 0;
  flex: 1;
}

.repo-main p {
  margin: 3px 0 0;
}

.bind-box {
  margin-top: var(--space-4);
  padding-top: var(--space-3);
  border-top: 1px dashed var(--color-border);
}

.bind-box h3 {
  margin: 0 0 4px;
  font-size: 12px;
}

.field {
  display: flex;
  max-width: 240px;
  flex-direction: column;
  gap: 4px;
  margin: var(--space-2) 0;
  font-size: 12px;
  color: var(--color-text-muted);
}

.field input,
.search-input {
  padding: 7px 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface);
  color: var(--color-text);
  font: inherit;
  font-size: 12px;
}

.search-input {
  min-width: 220px;
}

.form-grid {
  display: grid;
  gap: var(--space-3);
  grid-template-columns: repeat(2, minmax(0, 1fr));
  margin: var(--space-3) 0;
}

.form-grid label {
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: 12px;
  color: var(--color-text-muted);
}

.form-grid input,
.form-grid select {
  padding: 7px 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface);
  color: var(--color-text);
  font: inherit;
  font-size: 12px;
}

.form-grid .span-2 {
  grid-column: 1 / -1;
}

.kv {
  display: grid;
  grid-template-columns: 96px 1fr;
  gap: 8px var(--space-3);
  margin: 0 0 var(--space-3);
  font-size: 12px;
}

.kv dt {
  color: var(--color-text-muted);
}

.kv dd {
  margin: 0;
  overflow-wrap: anywhere;
}

.pill {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border: 1px solid var(--color-border);
  border-radius: 999px;
  color: var(--color-text-muted);
  font-size: 12px;
  white-space: nowrap;
}

.pill.ok {
  border-color: color-mix(in srgb, var(--color-success) 40%, transparent);
  color: var(--color-success);
}

.pill.danger {
  border-color: var(--color-danger-border);
  color: var(--color-danger);
}

.warnings {
  margin: var(--space-2) 0;
  padding-left: 18px;
  color: var(--color-warning);
  font-size: 12px;
}

.empty-box {
  padding: var(--space-4);
  border: 1px dashed var(--color-border);
  border-radius: var(--radius-sm);
  text-align: center;
}

.modal-overlay {
  position: fixed;
  z-index: 80;
  inset: 0;
  display: grid;
  place-items: center;
  padding: var(--space-4);
  background: rgb(0 0 0 / 40%);
}

.modal-card {
  display: flex;
  width: min(560px, 94vw);
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-4);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  background: var(--color-surface);
  box-shadow: var(--shadow-md);
}

.modal-card header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
}

.modal-card h2 {
  margin: 0;
  font-size: 16px;
}

.modal-card header p {
  margin: 3px 0 0;
}

.device-code-box {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  text-align: center;
}

.device-code {
  padding: var(--space-3);
  border: 1px dashed var(--color-accent);
  border-radius: var(--radius-sm);
  background: var(--color-accent-soft);
  font-size: 28px;
  font-weight: 700;
  letter-spacing: 0.18em;
}

.icon-btn {
  border: 0;
  background: transparent;
  color: var(--color-text-muted);
  font-size: 20px;
  cursor: pointer;
}

.row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.wrap {
  flex-wrap: wrap;
}

.small {
  font-size: 12px;
}

.muted {
  color: var(--color-text-muted);
}

.mono {
  font-family: var(--font-mono);
}

@media (max-width: 980px) {
  .cloud-grid,
  .form-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>

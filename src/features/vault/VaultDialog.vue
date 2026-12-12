<script setup lang="ts">
import { listen } from "@tauri-apps/api/event";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import BaseDialog from "@/components/ui/BaseDialog.vue";
import { normalizeApiError } from "@/services/ipc";
import { vaultService, type VaultEntry, type VaultSession } from "@/services/vault.service";
import { windowQuitGeneration } from "@/services/window-quit";

const props = defineProps<{ workspaceId: string; root: string }>();
const emit = defineEmits<{ close: [] }>();
const scope = { workspaceId: props.workspaceId, expectedWorkspaceRoot: props.root };
const status = shallowRef<{ exists: boolean; selective: boolean } | null>(null);
const session = shallowRef<VaultSession | null>(null);
const screen = ref<"list" | "edit" | "delete">("list");
const selected = shallowRef<VaultEntry | null>(null);
const query = ref("");
const error = ref("");
const notice = ref("");
const busy = ref(false);
const creating = computed(() => !session.value && busy.value && status.value?.exists === false);
const revealed = shallowRef<{ id: string; secret: string } | null>(null);
const shell = ref<HTMLElement>();
const masterInput = ref<HTMLInputElement>();
const repeatInput = ref<HTMLInputElement>();
const searchInput = ref<HTMLInputElement>();
const titleInput = ref<HTMLInputElement>();
const usernameInput = ref<HTMLInputElement>();
const secretInput = ref<HTMLTextAreaElement>();
const notesInput = ref<HTMLTextAreaElement>();
const cancelDelete = ref<HTMLButtonElement>();
const previousFocus = document.activeElement;
const entries = computed(() => {
  const filter = query.value.trim().toLowerCase();
  const all = session.value?.entries ?? [];
  return filter
    ? all.filter(
        (entry) =>
          entry.title.toLowerCase().includes(filter) ||
          entry.username.toLowerCase().includes(filter),
      )
    : all;
});

const idleMs = 5 * 60 * 1000;
let deadline = 0;
let idleTimer: number | undefined;
let revealTimer: number | undefined;
let lastTouch = 0;
let pendingTouch: Promise<void> | undefined;
let revealGeneration = 0;
let generation = 0;
let closed = false;
let unlisten: (() => void) | undefined;

function conceal() {
  revealGeneration += 1;
  clearTimeout(revealTimer);
  revealed.value = null;
}

function clearFields() {
  for (const field of [
    masterInput,
    repeatInput,
    titleInput,
    usernameInput,
    secretInput,
    notesInput,
  ]) {
    if (field.value) field.value.value = "";
  }
}

function release(sessionId: string) {
  // The backend also expires sessions if the window disappears or IPC is interrupted.
  void vaultService.lock(sessionId).catch(() => undefined);
}

function lock(message = "") {
  generation += 1;
  clearTimeout(idleTimer);
  deadline = 0;
  conceal();
  clearFields();
  if (searchInput.value) searchInput.value.value = "";
  const id = session.value?.sessionId;
  session.value = null;
  selected.value = null;
  screen.value = "list";
  query.value = "";
  notice.value = message;
  error.value = "";
  busy.value = false;
  if (id) release(id);
  if (!closed && !document.hidden) void nextTick(() => masterInput.value?.focus());
}

function close() {
  if (closed) return;
  closed = true;
  lock();
  emit("close");
}

function fail(reason: unknown, fallback: string) {
  const code: string = normalizeApiError(reason).code;
  if (code === "VAULT_CHANGED" || code === "VAULT_LOCKED" || code.startsWith("WORKSPACE_")) {
    lock(
      code === "VAULT_CHANGED"
        ? "保险库文件已变更，请重新打开保险库。"
        : "保险库已锁定，请重新解锁。",
    );
    if (code === "VAULT_CHANGED" && status.value) {
      void checkStatus();
      notice.value = "保险库文件已变更，本次操作已停止。请核对后重新解锁。";
    }
    return;
  }
  // Never echo IPC validation details or values supplied by a file.
  error.value = code === "GIT_REPOSITORY_BUSY" ? "此文件夹正在同步，请稍后重试。" : fallback;
}

function resetIdle() {
  clearTimeout(idleTimer);
  deadline = Date.now() + idleMs;
  idleTimer = window.setTimeout(() => lock("闲置 5 分钟，保险库已锁定。"), idleMs);
}

function expired() {
  if (!deadline || Date.now() < deadline) return false;
  lock("闲置 5 分钟，保险库已锁定。");
  return true;
}

function onActivity(event: Event) {
  if (closed || !event.isTrusted || expired()) return;
  resetIdle();
  const id = session.value?.sessionId;
  if (!id || busy.value || pendingTouch || Date.now() - lastTouch < 15_000) return;
  const request = generation;
  lastTouch = Date.now();
  pendingTouch = vaultService
    .touch({ ...scope, sessionId: id })
    .catch((reason) => {
      if (request !== generation) return;
      if (normalizeApiError(reason).code !== "GIT_REPOSITORY_BUSY") {
        lock("无法确认解锁状态，请重新解锁。");
      }
    })
    .finally(() => {
      pendingTouch = undefined;
    });
}

async function perform<T>(
  operation: () => Promise<T>,
  apply: (result: T) => void,
  fallback: string,
  discard?: (result: T) => void,
) {
  if (closed || busy.value || document.hidden || expired()) return;
  const request = generation;
  busy.value = true;
  error.value = "";
  notice.value = "";
  try {
    // The pointer-down that precedes a click may still own the repository lock.
    if (pendingTouch) {
      await pendingTouch;
      if (request !== generation || expired()) return;
    }
    const result = await operation();
    if (request !== generation || expired()) discard?.(result);
    else apply(result);
  } catch (reason) {
    if (request === generation) fail(reason, fallback);
  } finally {
    if (request === generation) busy.value = false;
  }
}

function checkStatus() {
  if (!unlisten || closed || busy.value) return;
  status.value = null;
  return perform(
    () => vaultService.status(scope),
    (result) => {
      status.value = result;
      void nextTick(() => masterInput.value?.focus());
    },
    "无法读取保险库状态，请检查文件夹后重试。",
  );
}

function showList() {
  clearFields();
  conceal();
  selected.value = null;
  screen.value = "list";
  error.value = "";
  notice.value = "";
  void nextTick(() => searchInput.value?.focus());
}

function authenticate() {
  if (busy.value || !status.value || !masterInput.value || session.value) return;
  const create = !status.value.exists;
  if (create && status.value.selective) return;
  const password = masterInput.value.value;
  if (
    !password.trim() ||
    Array.from(password).length > 256 ||
    (create && Array.from(password).length < 12)
  ) {
    error.value = create ? "请输入 12 到 256 个字符的主密码。" : "请输入主密码。";
    return;
  }
  if (create && password !== repeatInput.value?.value) {
    error.value = "两次输入的主密码不一致。";
    return;
  }
  clearFields();
  const action = create ? vaultService.create : vaultService.unlock;
  void perform(
    () => action({ ...scope, password }),
    (result) => {
      status.value = { exists: true, selective: !!status.value?.selective };
      session.value = result;
      lastTouch = Date.now();
      resetIdle();
      showList();
    },
    create
      ? "创建失败，请检查目录权限或重新打开已有保险库。"
      : "解锁失败，请检查主密码和保险库文件。",
    (result) => {
      release(result.sessionId);
      // Creating a file can finish just after the window was hidden.
      if (create && !closed && status.value) status.value = { ...status.value, exists: true };
    },
  );
}

function beginEdit(entry: VaultEntry | null) {
  const id = session.value?.sessionId;
  if (!id || busy.value) return;
  conceal();
  const start = (notes: string) => {
    selected.value = entry;
    screen.value = "edit";
    error.value = "";
    notice.value = "";
    const request = generation;
    void nextTick(() => {
      if (request !== generation || screen.value !== "edit") return;
      if (titleInput.value) titleInput.value.value = entry?.title ?? "";
      if (usernameInput.value) usernameInput.value.value = entry?.username ?? "";
      if (notesInput.value) notesInput.value.value = notes;
      titleInput.value?.focus();
    });
  };
  if (entry)
    void perform(
      () => vaultService.read({ ...scope, sessionId: id, id: entry.id }),
      (result) => start(result.notes),
      "无法读取条目，请重新解锁。",
    );
  else start("");
}

function saveEntry() {
  const id = session.value?.sessionId;
  if (!id || busy.value || screen.value !== "edit") return;
  const title = titleInput.value?.value.trim() ?? "";
  const username = usernameInput.value?.value ?? "";
  const secret = secretInput.value?.value ?? "";
  const notes = notesInput.value?.value ?? "";
  if (!title || Array.from(title).length > 120 || Array.from(username).length > 256) {
    error.value = "名称应为 1 到 120 个字符，账号最多 256 个字符。";
    return;
  }
  if (!secret && !selected.value) {
    error.value = "请输入密码或 API Key。";
    return;
  }
  if (Array.from(secret).length > 16_384 || Array.from(notes).length > 16_384) {
    error.value = "密码和备注各自不能超过 16,384 个字符。";
    return;
  }
  void perform(
    () =>
      vaultService.upsert({
        ...scope,
        sessionId: id,
        id: selected.value?.id ?? null,
        title,
        username,
        secret: secret || null,
        notes,
      }),
    (result) => {
      session.value = result;
      query.value = "";
      showList();
      notice.value = "条目已加密保存。";
    },
    "保存失败，请检查内容、保险库容量和文件夹权限。",
    (result) => release(result.sessionId),
  );
}

function confirmDeletion(entry: VaultEntry) {
  conceal();
  selected.value = entry;
  screen.value = "delete";
  error.value = "";
  notice.value = "";
  void nextTick(() => cancelDelete.value?.focus());
}

function removeEntry() {
  const id = session.value?.sessionId;
  const entry = selected.value;
  if (!id || !entry || screen.value !== "delete") return;
  void perform(
    () => vaultService.remove({ ...scope, sessionId: id, id: entry.id }),
    (result) => {
      session.value = result;
      showList();
      notice.value = "条目已删除。";
    },
    "无法确认删除结果，请重新打开保险库核对。",
    (result) => release(result.sessionId),
  );
}

function toggleSecret(entry: VaultEntry) {
  const id = session.value?.sessionId;
  if (!id || busy.value) return;
  const visible = revealed.value?.id === entry.id;
  conceal();
  if (visible) return;
  const request = revealGeneration;
  void perform(
    () => vaultService.reveal({ ...scope, sessionId: id, id: entry.id }),
    (result) => {
      if (request !== revealGeneration) return;
      revealed.value = { id: entry.id, secret: result.secret };
      revealTimer = window.setTimeout(conceal, 15_000);
    },
    "无法显示密码，请重试。",
  );
}

function copyEntry(entry: VaultEntry) {
  const id = session.value?.sessionId;
  if (!id || busy.value) return;
  conceal();
  void perform(
    () => vaultService.copy({ ...scope, sessionId: id, id: entry.id }),
    () => {
      notice.value = "已复制。若剪贴板内容未改变，30 秒后将自动清除。";
    },
    "无法复制密码，请稍后重试。",
  );
}

function visibilityChanged() {
  if (document.hidden) lock();
  else if (!status.value) void checkStatus();
  else expired();
}

function isVaultField(target: EventTarget | null) {
  return (
    (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) &&
    shell.value?.contains(target)
  );
}

function guardPaste(event: ClipboardEvent) {
  // Keep native text insertion inside vault inputs only. The editor and other
  // window handlers must never receive these clipboard contents.
  event.stopImmediatePropagation();
  if (!isVaultField(event.target) || busy.value || expired()) event.preventDefault();
}

function guardSecretSelection(event: Event) {
  // Select-all and cross-node selections can fire copy on an ancestor of the
  // revealed code. Never read the selected string into a separate JS buffer.
  const target = event.target;
  const code = shell.value?.querySelector(".reveal code");
  const selection = document.getSelection();
  const isProtectedInput =
    target instanceof Element && target.matches('.vault .masked,.vault input[type="password"]');
  let touchesSecret = !!(code && target instanceof Node && code.contains(target));
  if (code && selection && !selection.isCollapsed) {
    for (let i = 0; i < selection.rangeCount && !touchesSecret; i++) {
      touchesSecret = selection.getRangeAt(i).intersectsNode(code);
    }
  }
  if (!isProtectedInput && !touchesSecret) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (code) notice.value = "请使用条目旁的「复制」按钮，便于按时清除剪贴板。";
}

function onVaultKeydown(event: KeyboardEvent) {
  if (!shell.value) return;
  const dialog = shell.value.closest('[role="dialog"]');
  if (!dialog) return;
  if ((event.ctrlKey || event.metaKey) && !event.altKey) {
    const key = event.key.toLowerCase();
    if (key === "s" || key === "f" || key === "v") {
      event.stopImmediatePropagation();
      if (key !== "v" || !isVaultField(event.target) || busy.value) event.preventDefault();
      if (event.repeat || event.shiftKey || event.isComposing || event.keyCode === 229 || expired())
        return;
      onActivity(event);
      if (key === "s" && screen.value === "edit") saveEntry();
      if (key === "f") {
        searchInput.value?.focus();
        searchInput.value?.select();
      }
      return;
    }
  }
  if (event.key !== "Tab") return;
  const controls = [...dialog.querySelectorAll<HTMLElement>("button,input,textarea")].filter(
    (control) => !control.hasAttribute("disabled"),
  );
  const first = controls[0];
  const last = controls.at(-1);
  if (!first || !last) {
    event.preventDefault();
    shell.value.focus();
    return;
  }
  if (
    !dialog.contains(document.activeElement) ||
    (event.shiftKey ? document.activeElement === first : document.activeElement === last)
  ) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  }
}

watch([() => props.workspaceId, () => props.root], close, { flush: "sync" });
watch(
  windowQuitGeneration,
  (value) => {
    if (value !== null) close();
  },
  { flush: "sync" },
);
onMounted(async () => {
  document.addEventListener("visibilitychange", visibilityChanged);
  window.addEventListener("blur", conceal);
  window.addEventListener("focus", expired);
  window.addEventListener("keydown", onVaultKeydown, true);
  window.addEventListener("paste", guardPaste, true);
  for (const name of ["copy", "cut", "dragstart"]) {
    document.addEventListener(name, guardSecretSelection, true);
  }
  shell.value?.focus();
  try {
    const stop = await listen("quicknote-vault-locked", () => lock());
    if (closed) {
      stop();
      return;
    }
    unlisten = stop;
    await checkStatus();
  } catch {
    if (!closed) error.value = "无法启用窗口锁定保护，请重新打开保险库。";
  }
});
onBeforeUnmount(() => {
  closed = true;
  lock();
  unlisten?.();
  document.removeEventListener("visibilitychange", visibilityChanged);
  window.removeEventListener("blur", conceal);
  window.removeEventListener("focus", expired);
  window.removeEventListener("keydown", onVaultKeydown, true);
  window.removeEventListener("paste", guardPaste, true);
  for (const name of ["copy", "cut", "dragstart"]) {
    document.removeEventListener(name, guardSecretSelection, true);
  }
  if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
});
</script>

<template>
  <BaseDialog :open="true" title="密码保险库" width="610px" :dismissible="!creating" @close="close">
    <div
      ref="shell"
      class="vault"
      tabindex="-1"
      translate="no"
      :spellcheck="false"
      @pointerdown.capture="onActivity"
      @keydown.capture="onActivity"
      @input.capture="onActivity"
    >
      <div class="vault-head">
        <div class="location">
          <span class="muted small">当前文件夹</span>
          <div class="path" :title="root">{{ root }}</div>
        </div>
        <button v-if="session" class="btn" type="button" @click="lock('保险库已锁定。')">
          锁定
        </button>
      </div>

      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <p v-else-if="notice" class="notice" role="status">{{ notice }}</p>

      <template v-if="!status">
        <p v-if="busy" class="muted" role="status">正在检查保险库…</p>
        <button v-else-if="unlisten" class="btn" type="button" @click="checkStatus">
          重新检查
        </button>
      </template>
      <template v-else-if="!session">
        <div v-if="status.selective && !status.exists" class="explanation">
          <strong>当前只同步部分目录</strong>
          <p>
            保险库保存在根目录，未包含在选择性同步中。请先在云同步里切换到全部目录，再创建保险库。
          </p>
        </div>
        <template v-else>
          <div class="explanation">
            <strong>{{ status.exists ? "使用主密码解锁" : "为这个文件夹创建保险库" }}</strong>
            <p v-if="status.exists">密码、API Key 和备注保存在加密文件 QuickNote-Vault.kdbx 中。</p>
            <p v-else>
              密码、API Key 和备注只写入加密文件
              QuickNote-Vault.kdbx。手动同步后，在另一台电脑上用同一个主密码解锁。
            </p>
          </div>
          <label>
            主密码
            <input
              ref="masterInput"
              type="password"
              autocomplete="off"
              autocapitalize="off"
              :disabled="busy"
              :placeholder="status.exists ? '输入主密码' : '至少 12 个字符，建议使用长且独特的口令'"
              @keydown.enter.prevent="
                !$event.isComposing && (status.exists ? authenticate() : repeatInput?.focus())
              "
            />
          </label>
          <label v-if="!status.exists">
            确认主密码
            <input
              ref="repeatInput"
              type="password"
              autocomplete="off"
              autocapitalize="off"
              :disabled="busy"
              placeholder="再次输入主密码"
              @keydown.enter.prevent="!$event.isComposing && authenticate()"
            />
          </label>
          <p v-if="!status.exists" class="caution small">
            忘记主密码后无法找回。请在保险库以外妥善保管主密码，不要写进普通笔记。
          </p>
          <div class="actions">
            <button class="btn btn-primary" type="button" :disabled="busy" @click="authenticate">
              {{
                status.exists ? (busy ? "正在解锁…" : "解锁") : busy ? "正在创建…" : "创建保险库"
              }}
            </button>
          </div>
        </template>
      </template>

      <template v-else-if="screen === 'edit'">
        <h3>{{ selected ? "编辑条目" : "新建条目" }}</h3>
        <div class="fields">
          <label>
            名称
            <input
              ref="titleInput"
              autocomplete="off"
              :disabled="busy"
              placeholder="例如，开发环境"
            />
          </label>
          <label>
            账号（可选）
            <input ref="usernameInput" autocomplete="off" autocapitalize="off" :disabled="busy" />
          </label>
        </div>
        <label>
          密码或 API Key
          <textarea
            ref="secretInput"
            rows="2"
            class="masked mono"
            autocomplete="off"
            autocapitalize="off"
            :disabled="busy"
            :placeholder="
              selected ? '留空保留原值，输入新值即可替换' : '输入或粘贴密码、令牌或多行密钥'
            "
          ></textarea>
        </label>
        <label>
          备注（可选）
          <textarea ref="notesInput" rows="2" autocomplete="off" :disabled="busy"></textarea>
        </label>
        <p class="muted small">关闭或锁定时，未保存的输入会被清除。</p>
        <div class="actions">
          <button class="btn" type="button" :disabled="busy" @click="showList">取消</button>
          <button class="btn btn-primary" type="button" :disabled="busy" @click="saveEntry">
            {{ busy ? "正在保存…" : "保存" }}
          </button>
        </div>
      </template>
      <template v-else-if="screen === 'delete' && selected">
        <h3>删除条目「{{ selected.title }}」？</h3>
        <p class="muted">
          删除后无法从笔记回收站恢复。下一次同步会更新远端保险库，历史副本可能仍保留该条目。
        </p>
        <div class="actions">
          <button ref="cancelDelete" class="btn" type="button" :disabled="busy" @click="showList">
            取消
          </button>
          <button class="btn btn-danger" type="button" :disabled="busy" @click="removeEntry">
            {{ busy ? "正在删除…" : "确认删除" }}
          </button>
        </div>
      </template>
      <template v-else>
        <div class="tools">
          <input
            ref="searchInput"
            v-model="query"
            type="search"
            autocomplete="off"
            aria-label="搜索保险库"
            placeholder="搜索名称或账号"
            :disabled="busy"
            @input="conceal"
          />
          <button class="btn btn-primary" type="button" :disabled="busy" @click="beginEdit(null)">
            新建条目
          </button>
        </div>
        <ul v-if="entries.length" class="entries" aria-label="保险库条目">
          <li v-for="entry in entries" :key="entry.id">
            <div class="entry-row">
              <div class="entry-name">
                <strong>{{ entry.title }}</strong>
                <p class="small muted">{{ entry.username || "未填写账号" }}</p>
              </div>
              <div class="actions">
                <button class="btn" type="button" :disabled="busy" @click="copyEntry(entry)">
                  复制
                </button>
                <button
                  class="btn"
                  type="button"
                  :disabled="busy"
                  :aria-expanded="revealed?.id === entry.id"
                  @click="toggleSecret(entry)"
                >
                  {{ revealed?.id === entry.id ? "隐藏" : "显示" }}
                </button>
                <button
                  class="btn btn-ghost"
                  type="button"
                  :disabled="busy"
                  @click="beginEdit(entry)"
                >
                  编辑
                </button>
                <button
                  class="btn btn-ghost remove"
                  type="button"
                  :disabled="busy"
                  @click="confirmDeletion(entry)"
                >
                  删除
                </button>
              </div>
            </div>
            <div v-if="revealed?.id === entry.id" class="reveal">
              <code>{{ revealed.secret }}</code>
              <span class="small muted">15 秒后隐藏</span>
            </div>
          </li>
        </ul>
        <div v-else class="empty muted">
          {{
            session.entries.length
              ? "没有匹配的名称或账号"
              : "保险库为空。点击「新建条目」保存第一条密码或 API Key。"
          }}
        </div>
        <p class="small muted">
          闲置 5 分钟后自动锁定。{{
            status.selective
              ? "当前选择性同步不包含根目录中的保险库。"
              : "请在「云同步」里手动同步加密文件。"
          }}
        </p>
      </template>
    </div>
  </BaseDialog>
</template>

<style scoped>
.vault {
  display: grid;
  gap: var(--space-3);
  grid-template-columns: minmax(0, 1fr);
  font-size: 13px;
  overflow-wrap: anywhere;
}
.vault h3,
.vault p {
  margin: 0;
}
.vault h3,
.explanation strong {
  font-size: 15px;
}
.vault-head,
.tools,
.actions,
.entry-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}
.actions {
  justify-content: flex-end;
  flex-wrap: wrap;
}
.vault-head {
  padding-bottom: var(--space-3);
  border-bottom: 1px solid var(--color-border);
}
.location,
.entry-name {
  min-width: 0;
  flex: 1;
}
.path {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.explanation p {
  margin-top: 4px;
  color: var(--color-text-muted);
}
.fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 205px), 1fr));
  gap: var(--space-3);
}
.vault label {
  display: grid;
  min-width: 0;
  gap: 5px;
}
.vault input,
.vault textarea {
  width: 100%;
  min-width: 0;
  padding: 8px 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface);
  resize: vertical;
}
.vault textarea:focus-visible {
  outline: 2px solid var(--color-accent);
}
.masked {
  -webkit-text-security: disc;
}
.masked::placeholder {
  -webkit-text-security: none;
}
.entries {
  list-style: none;
  padding: 0;
  margin: 0;
  max-height: min(42vh, 370px);
  overflow-y: auto;
}
.entries li {
  padding: var(--space-3) 2px;
}
.entries li + li {
  border-top: 1px solid var(--color-border);
}
.entry-name strong {
  font-size: 14px;
}
.entry-row .actions {
  gap: 2px;
}
.entry-row button {
  padding: 5px 9px;
}
.reveal,
.empty,
.notice,
.error {
  padding: var(--space-3);
  background: var(--color-surface-muted);
  border-radius: var(--radius-sm);
}
.empty {
  padding: 36px 16px;
  text-align: center;
}
.reveal {
  margin-top: 8px;
}
.reveal code {
  display: block;
  white-space: pre-wrap;
  max-height: 100px;
  overflow: auto;
  margin-bottom: 4px;
}
.error,
.remove {
  color: var(--color-danger);
}
.error {
  background: var(--color-danger-soft);
}
.caution {
  color: var(--color-warning);
}
@media (max-height: 650px) {
  .vault,
  .fields {
    gap: var(--space-2);
  }
  .vault label {
    gap: 3px;
  }
  .vault input,
  .vault textarea {
    padding-block: 5px;
  }
  .vault-head {
    padding-bottom: var(--space-2);
  }
}
@media (min-width: 541px) and (max-height: 560px) {
  .vault > label {
    grid-template-columns: 108px minmax(0, 1fr);
    align-items: center;
  }
  .vault,
  .fields {
    gap: 6px;
  }
}
@media (max-width: 540px) {
  .entry-row {
    flex-direction: column;
    align-items: stretch;
  }
  .entry-row .actions {
    justify-content: flex-start;
  }
}
</style>

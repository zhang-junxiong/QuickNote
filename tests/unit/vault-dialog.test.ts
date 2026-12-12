import { createApp, h, nextTick, reactive, type App } from "vue";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import VaultDialog from "@/features/vault/VaultDialog.vue";
import type { VaultSession } from "@/services/vault.service";

const events = vi.hoisted(() => ({
  lock: () => {},
  stop: vi.fn(),
  listen: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: events.listen }));

const scope = { workspaceId: "test-a", expectedWorkspaceRoot: "D:/隔离笔记" };
const entry = { id: "item-a", title: "内部服务器", username: "测试账号" };
const session = { sessionId: "test-session", entries: [entry] };
const itemInput = { ...scope, sessionId: session.sessionId, id: entry.id };
const master = "仅合成数据-主密码-12345";
const secret = "合成令牌\n有第二行";
let app: App | undefined;
let props: { workspaceId: string; root: string };
const close = vi.fn();

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

async function settle() {
  for (let i = 0; i < 8; i++) await nextTick();
}

function button(label: string) {
  const found = [...document.querySelectorAll<HTMLButtonElement>(".vault button")].find(
    (node) => node.textContent?.trim() === label,
  );
  expect(found, label).toBeDefined();
  return found!;
}

function fields() {
  return [
    ...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      ".vault input, .vault textarea",
    ),
  ];
}

async function click(label: string) {
  button(label).click();
  await settle();
}

async function mount(status = { exists: true, selective: false }) {
  props = reactive({ workspaceId: scope.workspaceId, root: scope.expectedWorkspaceRoot });
  vi.mocked(invoke).mockImplementation(async (command) => {
    switch (command) {
      case "vault_status":
        return status;
      case "vault_create":
      case "vault_unlock":
      case "vault_upsert":
        return session;
      case "vault_read":
        return { notes: "合成备注" };
      case "vault_reveal":
        return { secret };
      case "vault_delete":
        return { ...session, entries: [] };
      case "vault_lock":
      case "vault_copy":
        return;
      default:
        throw new Error("意外命令");
    }
  });
  app = createApp({ render: () => h(VaultDialog, { ...props, onClose: close }) });
  app.mount(document.body.appendChild(document.createElement("div")));
  await settle();
}

async function unlock() {
  await mount();
  fields()[0]!.value = master;
  await click("解锁");
  expect(document.body.textContent).toContain(entry.title);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(invoke).mockReset();
  events.listen.mockReset().mockImplementation(async (name, callback) => {
    expect(name).toBe("quicknote-vault-locked");
    events.lock = callback;
    return events.stop;
  });
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  vi.useRealTimers();
  document.body.replaceChildren();
});

it("只在确认主密码后创建，解锁后不保留主密码，不显示明文", async () => {
  await mount({ exists: false, selective: false });
  const [password, repeat] = fields();
  expect(password?.type).toBe("password");
  expect(repeat?.autocomplete).toBe("off");
  password!.value = repeat!.value = "短密码";
  await click("创建保险库");
  expect(document.querySelector('[role="alert"]')!.textContent).toContain("12");
  password!.value = master;
  await click("创建保险库");
  expect(vi.mocked(invoke).mock.calls.map(([cmd]) => cmd)).toEqual(["vault_status"]);
  repeat!.value = master;
  await click("创建保险库");
  expect(invoke).toHaveBeenCalledWith("vault_create", { input: { ...scope, password: master } });
  expect(password!.value).toBe("");
  expect(repeat!.value).toBe("");
  expect(document.body.textContent).not.toContain(secret);
  expect(document.body.textContent).toContain(entry.title);
  await click("锁定");
  expect(invoke).toHaveBeenCalledWith("vault_lock", { input: { sessionId: session.sessionId } });
  expect(document.body.textContent).not.toContain(entry.title);
  expect(button("解锁")).toBeDefined();
});

it("正在创建时拒绝 Escape、遮罩和关闭按钮，完成后可以正常退出", async () => {
  await mount({ exists: false, selective: false });
  const creation = deferred<VaultSession>();
  vi.mocked(invoke).mockReturnValueOnce(creation.promise);
  for (const input of fields()) input.value = master;
  await click("创建保险库");
  const closeButton = document.querySelector<HTMLButtonElement>(".dialog-header button")!;
  expect(closeButton.disabled).toBe(true);
  closeButton.click();
  document
    .querySelector(".dialog-overlay")!
    .dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  expect(close).not.toHaveBeenCalled();
  creation.resolve(session);
  await settle();
  expect(closeButton.disabled).toBe(false);
  closeButton.click();
  expect(close).toHaveBeenCalledOnce();
});

it("保险库内快捷键不会传给底层编辑器，粘贴仅允许输入框，Ctrl+S 只保存当前条目", async () => {
  await unlock();
  const underlying = vi.fn();
  const key = (target: HTMLElement, key: string, extra: KeyboardEventInit = { ctrlKey: true }) => {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...extra });
    target.dispatchEvent(event);
    return event;
  };
  const paste = (target: HTMLElement) => {
    const event = new Event("paste", { bubbles: true, cancelable: true });
    target.dispatchEvent(event);
    return event;
  };
  window.addEventListener("keydown", underlying);
  window.addEventListener("paste", underlying);
  try {
    const closeButton = document.querySelector<HTMLButtonElement>(".dialog-header button")!;
    closeButton.focus();
    expect(key(closeButton, "s").defaultPrevented).toBe(true);
    expect(invoke).not.toHaveBeenCalledWith("vault_upsert", expect.anything());
    expect(key(closeButton, "f").defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(fields()[0]);
    expect(paste(closeButton).defaultPrevented).toBe(true);
    await click("编辑");
    const token = fields()[2]!;
    token.focus();
    expect(key(token, "f").defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(token);
    expect(key(token, "v").defaultPrevented).toBe(false);
    expect(paste(token).defaultPrevented).toBe(false);
    token.value = secret;
    expect(key(token, "s").defaultPrevented).toBe(true);
    await settle();
    expect(invoke).toHaveBeenLastCalledWith("vault_upsert", {
      input: expect.objectContaining({ secret }),
    });
    expect(underlying).not.toHaveBeenCalled();
    closeButton.focus();
    expect(key(closeButton, "Tab", { shiftKey: true }).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(button("删除"));
    expect(key(button("删除"), "Tab", {}).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(closeButton);
  } finally {
    window.removeEventListener("keydown", underlying);
    window.removeEventListener("paste", underlying);
  }
});

it("跨节点选区含明文时拦截复制、剪切和拖动，保留其他文字的正常复制", async () => {
  await unlock();
  await click("显示");
  const vault = document.querySelector(".vault")!;
  const selection = document.getSelection()!;
  const send = (name: string) =>
    vault.dispatchEvent(new Event(name, { bubbles: true, cancelable: true }));
  selection.selectAllChildren(vault);
  for (const name of ["copy", "cut", "dragstart"]) expect(send(name)).toBe(false);
  await settle();
  expect(vault.querySelector('[role="status"]')!.textContent).toContain("复制");
  selection.selectAllChildren(vault.querySelector(".entry-name")!);
  expect(send("copy")).toBe(true);
  selection.removeAllRanges();
  expect(invoke).not.toHaveBeenCalledWith("vault_copy", expect.anything());
});

it("选择性同步排除根目录时阻止创建，不接收密码", async () => {
  await mount({ exists: false, selective: true });
  expect(document.body.textContent).toContain("全部目录");
  expect(fields()).toHaveLength(0);
  expect(invoke).toHaveBeenCalledExactlyOnceWith("vault_status", { input: scope });
});

it("按账号搜索，只有明确点击才显示明文，失焦和到期自动隐藏，复制只调用后端", async () => {
  await unlock();
  const search = fields()[0]!;
  search.value = "其他";
  search.dispatchEvent(new Event("input", { bubbles: true }));
  await settle();
  expect(document.body.textContent).not.toContain(entry.title);
  search.value = "测试";
  search.dispatchEvent(new Event("input", { bubbles: true }));
  await settle();
  await click("复制");
  expect(invoke).toHaveBeenCalledWith("vault_copy", { input: itemInput });
  expect(vi.mocked(invoke).mock.calls.map(([cmd]) => cmd)).toEqual([
    "vault_status",
    "vault_unlock",
    "vault_copy",
  ]);
  expect(document.body.textContent).not.toContain(secret);
  await click("显示");
  expect(document.body.textContent).toContain(secret);
  window.dispatchEvent(new Event("blur"));
  await settle();
  expect(document.body.textContent).not.toContain(secret);
  await click("显示");
  await vi.advanceTimersByTimeAsync(15_000);
  expect(document.body.textContent).not.toContain(secret);
  expect(document.body.textContent).toContain(entry.title);
  await vi.advanceTimersByTimeAsync(285_000);
  expect(document.body.textContent).not.toContain(entry.title);
  expect(search.value).toBe("");
  expect(button("解锁")).toBeDefined();
  expect(invoke).toHaveBeenCalledWith("vault_lock", { input: { sessionId: session.sessionId } });
});

it("多行密钥只提交给保险库，编辑未改密钥时保留原值，删除需要二次确认", async () => {
  await unlock();
  await click("新建条目");
  const [name, username, token, notes] = fields();
  name!.value = "新条目";
  username!.value = "合成账号";
  notes!.value = "说明";
  await click("保存");
  expect(document.querySelector('[role="alert"]')!.textContent).toContain("API Key");
  token!.value = secret;
  await click("保存");
  expect(invoke).toHaveBeenCalledWith("vault_upsert", {
    input: {
      ...scope,
      sessionId: session.sessionId,
      id: null,
      title: "新条目",
      username: "合成账号",
      secret,
      notes: "说明",
    },
  });
  expect(token!.value).toBe("");
  expect(notes!.value).toBe("");
  await click("编辑");
  expect(invoke).toHaveBeenCalledWith("vault_read", { input: itemInput });
  expect(fields().map((field) => field.value)).toEqual([
    entry.title,
    entry.username,
    "",
    "合成备注",
  ]);
  await click("保存");
  expect(invoke).toHaveBeenCalledWith("vault_upsert", {
    input: {
      ...itemInput,
      title: entry.title,
      username: entry.username,
      secret: null,
      notes: "合成备注",
    },
  });
  await click("删除");
  await click("取消");
  expect(invoke).not.toHaveBeenCalledWith("vault_delete", expect.anything());
  await click("删除");
  await click("确认删除");
  expect(invoke).toHaveBeenCalledWith("vault_delete", { input: itemInput });
  expect(document.body.textContent).toContain("保险库为空");
  expect(vi.mocked(invoke).mock.calls.every(([cmd]) => cmd.startsWith("vault_"))).toBe(true);
});

it("锁定期间返回的解锁会话被释放，不回显旧记录", async () => {
  await mount();
  const release = deferred<VaultSession>();
  vi.mocked(invoke).mockReturnValueOnce(release.promise);
  fields()[0]!.value = master;
  await click("解锁");
  events.lock();
  release.resolve(session);
  await settle();
  expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "vault_lock")).toHaveLength(1);
  expect(document.body.textContent).not.toContain(entry.title);
  expect(button("解锁")).toBeDefined();
});

it("重新定位工作区时关闭旧会话，迟到显示不返回明文", async () => {
  await unlock();
  const pending = deferred<{ secret: string }>();
  vi.mocked(invoke).mockReturnValueOnce(pending.promise);
  await click("显示");
  props.root = "D:/迁移的目录";
  await settle();
  pending.resolve({ secret });
  await settle();
  expect(close).toHaveBeenCalledOnce();
  expect(invoke).toHaveBeenCalledWith("vault_lock", { input: { sessionId: session.sessionId } });
  expect(document.body.textContent).not.toContain(secret);
  expect(document.body.textContent).not.toContain(entry.title);
});

it("托盘隐藏或窗口不可见时抹掉编辑区和搜索结果，解锁失败不会展示 IPC 明文", async () => {
  await unlock();
  await click("编辑");
  const edit = fields();
  edit[2]!.value = secret;
  events.lock();
  await settle();
  expect(edit.every((field) => field.value === "")).toBe(true);
  expect(document.body.textContent).not.toContain(entry.title);
  vi.mocked(invoke).mockRejectedValueOnce({
    code: "INVALID_ARGUMENT",
    message: secret,
    details: master,
  });
  fields()[0]!.value = master;
  await click("解锁");
  expect(document.body.textContent).not.toContain(master);
  expect(document.body.textContent).not.toContain(secret);
  expect(fields()[0]!.value).toBe("");
  fields()[0]!.value = master;
  await click("解锁");
  await click("显示");
  vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  document.dispatchEvent(new Event("visibilitychange"));
  await settle();
  expect(document.body.textContent).not.toContain(secret);
  expect(document.body.textContent).not.toContain(entry.title);
  expect(button("解锁")).toBeDefined();
});

it("保存时磁盘保险库变化立即锁定，不覆盖新版本，不泄漏表单", async () => {
  await unlock();
  await click("编辑");
  const edit = fields();
  edit[2]!.value = secret;
  vi.mocked(invoke).mockRejectedValueOnce({ code: "VAULT_CHANGED", message: secret });
  await click("保存");
  expect(edit.every((field) => field.value === "")).toBe(true);
  expect(document.body.textContent).not.toContain(secret);
  expect(button("解锁")).toBeDefined();
  expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "vault_upsert")).toHaveLength(1);
});

it("保存及删除后只使用后端轮换的新会话", async () => {
  await unlock();
  await click("编辑");
  vi.mocked(invoke).mockResolvedValueOnce({ ...session, sessionId: "after-save" });
  await click("保存");
  await click("复制");
  expect(invoke).toHaveBeenLastCalledWith("vault_copy", {
    input: { ...itemInput, sessionId: "after-save" },
  });
  await click("删除");
  vi.mocked(invoke).mockResolvedValueOnce({ entries: [], sessionId: "after-delete" });
  await click("确认删除");
  expect(invoke).toHaveBeenLastCalledWith("vault_delete", {
    input: { ...itemInput, sessionId: "after-save" },
  });
  await click("锁定");
  expect(invoke).toHaveBeenLastCalledWith("vault_lock", {
    input: { sessionId: "after-delete" },
  });
});

it.each(["保存", "确认删除"])(
  "%s 的新会话在窗口关闭后才返回时，同样立即释放",
  async (operation) => {
    await unlock();
    await click(operation === "保存" ? "编辑" : "删除");
    const response = deferred<VaultSession>();
    vi.mocked(invoke).mockReturnValueOnce(response.promise);
    await click(operation);
    app!.unmount();
    app = undefined;
    expect(invoke).toHaveBeenLastCalledWith("vault_lock", {
      input: { sessionId: session.sessionId },
    });
    response.resolve({ ...session, sessionId: "late-rotated-session" });
    await settle();
    expect(invoke).toHaveBeenLastCalledWith("vault_lock", {
      input: { sessionId: "late-rotated-session" },
    });
    expect(document.body.textContent).not.toContain(entry.title);
  },
);

it("锁定监听晚于对话框卸载完成时注销，不再读取任何状态", async () => {
  const late = deferred<() => void>();
  events.listen.mockReturnValueOnce(late.promise);
  await mount();
  app!.unmount();
  app = undefined;
  late.resolve(events.stop);
  await settle();
  expect(events.stop).toHaveBeenCalledOnce();
  expect(invoke).not.toHaveBeenCalled();
});

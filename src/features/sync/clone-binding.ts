export interface RemoteFormSnapshot {
  /** 发起克隆时所在的来源工作区；等待期间切换当前工作区不得改变它。 */
  workspaceId: string | null;
  remoteUrl: string;
  username: string;
  token: string;
  branch: string;
  deviceName: string;
}

/** 克隆等长操作必须在发起时冻结用户已确认的配置，不能等待期间再读可编辑表单。 */
export function snapshotRemoteForm(
  form: Omit<RemoteFormSnapshot, "workspaceId">,
  workspaceId: string | null,
): RemoteFormSnapshot {
  return {
    workspaceId,
    remoteUrl: form.remoteUrl.trim(),
    username: form.username.trim(),
    token: form.token.trim(),
    branch: form.branch.trim() || "main",
    deviceName: form.deviceName.trim(),
  };
}

export interface FrozenCloneInput {
  targetPath: string;
  branch: string;
  workspaceId: string;
  expectedRemoteUrl: string;
}

export interface FrozenCloneDeps {
  /** 保存配置可能包含状态刷新；期间用户可能切换工作区。 */
  saveConfig: (values: RemoteFormSnapshot) => Promise<boolean>;
  clone: (input: FrozenCloneInput) => Promise<{ path: string }>;
  register: (path: string) => Promise<{ id?: string | null }>;
  bind: (values: {
    remoteUrl: string;
    username?: string;
    branch: string;
    deviceName: string;
    workspaceId?: string;
  }) => Promise<unknown>;
}

/**
 * 从保存配置到克隆命令发出前都存在异步窗口。
 * 克隆入口必须使用发起时冻结的来源工作区、远端和分支，
 * 完成后按实际登记的新工作区 UUID 写入同一组绑定。
 */
export async function runFrozenClone(
  deps: FrozenCloneDeps,
  initiated: RemoteFormSnapshot,
  targetPath: string,
): Promise<boolean> {
  if (!initiated.workspaceId) {
    throw new Error("缺少发起克隆的来源工作区");
  }
  if (!(await deps.saveConfig(initiated))) return false;
  const inspection = await deps.clone({
    targetPath,
    branch: initiated.branch,
    workspaceId: initiated.workspaceId,
    expectedRemoteUrl: initiated.remoteUrl,
  });
  const registered = await deps.register(inspection.path);
  await deps.bind({
    remoteUrl: initiated.remoteUrl,
    username: initiated.username || undefined,
    branch: initiated.branch,
    deviceName: initiated.deviceName,
    workspaceId: registered.id ?? undefined,
  });
  return true;
}

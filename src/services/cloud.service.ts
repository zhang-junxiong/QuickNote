import { invokeCommand } from "./ipc";
import type {
  CloudAccount,
  CloudBinding,
  CloudBindingResult,
  CloudLoginPoll,
  CloudLoginStart,
  CloudOrganization,
  CloudProviderInfo,
  CloudRepository,
  CloudRepositoryPage,
  CloudSyncStatus,
  CreateCloudRepositoryRequest,
} from "@/types/api";

export const cloudService = {
  providers: () => invokeCommand<CloudProviderInfo[]>("cloud_list_providers"),
  addGiteeAccount: (token: string) =>
    invokeCommand<CloudAccount>("cloud_add_gitee_account", { token }),
  beginGithubLogin: () => invokeCommand<CloudLoginStart>("cloud_begin_github_login"),
  pollGithubLogin: (sessionId: string) =>
    invokeCommand<CloudLoginPoll>("cloud_poll_github_login", { sessionId }),
  cancelGithubLogin: (sessionId: string) =>
    invokeCommand<void>("cloud_cancel_github_login", { sessionId }),
  accounts: () => invokeCommand<CloudAccount[]>("cloud_list_accounts"),
  logoutAccount: (accountId: string) => invokeCommand<void>("cloud_logout_account", { accountId }),
  repositories: (
    accountId: string,
    options: { workspaceId: string; page?: number; perPage?: number; search?: string },
  ) =>
    invokeCommand<CloudRepositoryPage>("cloud_list_repositories", {
      accountId,
      workspaceId: options.workspaceId,
      page: options.page ?? 1,
      perPage: options.perPage ?? 50,
      search: options.search ?? null,
    }),
  organizations: (accountId: string, workspaceId: string) =>
    invokeCommand<CloudOrganization[]>("cloud_list_organizations", { accountId, workspaceId }),
  repositoryChoices: (input: {
    workspaceId: string;
    expectedWorkspaceRoot: string;
    accountId: string;
    owner: string;
    repo: string;
    repositoryId: string;
    branch?: string;
  }) => invokeCommand<string[]>("cloud_repository_choices", input),
  createRepository: (
    accountId: string,
    workspaceId: string,
    request: CreateCloudRepositoryRequest,
  ) =>
    invokeCommand<CloudRepository>("cloud_create_repository", { accountId, workspaceId, request }),
  bindWorkspace: (input: {
    workspaceId: string;
    accountId: string;
    owner: string;
    repo: string;
    branch: string;
    overwrite?: boolean;
    expectedWorkspaceRoot?: string;
    expectedRepositoryId?: string;
    initialFolder?: string;
  }) =>
    invokeCommand<CloudBindingResult>("cloud_bind_workspace", {
      workspaceId: input.workspaceId,
      accountId: input.accountId,
      owner: input.owner,
      repo: input.repo,
      branch: input.branch,
      overwrite: input.overwrite ?? false,
      ...(input.expectedWorkspaceRoot
        ? { expectedWorkspaceRoot: input.expectedWorkspaceRoot }
        : {}),
      ...(input.expectedRepositoryId ? { expectedRepositoryId: input.expectedRepositoryId } : {}),
      ...(input.initialFolder ? { initialFolder: input.initialFolder } : {}),
    }),
  binding: (workspaceId: string) =>
    invokeCommand<CloudBinding | null>("cloud_get_binding", { workspaceId }),
  bindingStatus: () => invokeCommand<CloudSyncStatus>("cloud_binding_status"),
  unbind: (workspaceId: string) =>
    invokeCommand<boolean>("cloud_unbind_workspace", { workspaceId }),
  copyClonedBinding: (input: {
    sourceWorkspaceId: string;
    targetWorkspaceId: string;
    expectedAccountId: string;
    expectedRemoteUrl: string;
    expectedBranch: string;
  }) => invokeCommand<CloudBinding>("cloud_copy_cloned_binding", input),
};

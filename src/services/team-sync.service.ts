import { invokeCommand } from "./ipc";
import type { TeamBinding, TeamPreview, TeamResult } from "@/types/api";

export interface TeamWorkspaceTarget {
  workspaceId: string;
  expectedWorkspaceRoot: string;
}

type BoundTeamWorkspace = TeamWorkspaceTarget & { bindingId: string };

export const teamSyncService = {
  binding: (workspaceId: string) =>
    invokeCommand<TeamBinding | null>("team_sync_binding", { workspaceId }),
  bind: (
    target: TeamWorkspaceTarget,
    selection: Pick<
      TeamBinding,
      "accountId" | "owner" | "repository" | "branch" | "remoteDirectory"
    >,
    expectedBindingId: string | null,
    expectedRepositoryId?: string,
  ) =>
    invokeCommand<TeamBinding>("team_sync_bind", {
      ...target,
      ...selection,
      expectedBindingId,
      ...(expectedRepositoryId ? { expectedRepositoryId } : {}),
    }),
  unbind: (target: BoundTeamWorkspace) => invokeCommand<void>("team_sync_unbind", { ...target }),
  preview: (target: BoundTeamWorkspace) =>
    invokeCommand<TeamPreview>("team_sync_preview", { ...target }),
  execute: (target: BoundTeamWorkspace, expectedRevision: string) =>
    invokeCommand<TeamResult>("team_sync_execute", { ...target, expectedRevision }),
};

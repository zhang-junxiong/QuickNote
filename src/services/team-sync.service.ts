import { invokeCommand } from "./ipc";
import type { TeamBinding, TeamPreview, TeamResult, TeamDecisions } from "@/types/api";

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
  preview: (target: BoundTeamWorkspace, decisions?: TeamDecisions) =>
    invokeCommand<TeamPreview>("team_sync_preview", {
      ...target,
      ...(decisions ? { decisions } : {}),
    }),
  execute: (target: BoundTeamWorkspace, expectedRevision: string, decisions?: TeamDecisions) =>
    invokeCommand<TeamResult>("team_sync_execute", {
      ...target,
      expectedRevision,
      ...(decisions ? { decisions } : {}),
    }),
};

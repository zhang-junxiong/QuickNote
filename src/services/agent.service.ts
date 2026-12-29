import { shallowRef } from "vue";
import { invokeCommand } from "./ipc";

export interface AgentAccess {
  session: string;
  workspaceId: string;
  folder: string;
  allowCreate: boolean;
}
// A display hint only. The native host owns authorization and request checks.
export const activeAgent = shallowRef<AgentAccess | null>(null);
export const agentService = {
  status: () => invokeCommand<AgentAccess | null>("agent_status"),
  enable: (
    workspaceId: string,
    expectedWorkspaceRoot: string,
    folder: string,
    allowCreate: boolean,
  ) =>
    invokeCommand<AgentAccess>("agent_enable", {
      workspaceId,
      expectedWorkspaceRoot,
      folder,
      allowCreate,
    }),
  revoke: () => invokeCommand<void>("agent_revoke"),
};

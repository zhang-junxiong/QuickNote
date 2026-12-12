import { invokeCommand } from "./ipc";

export interface VaultScope {
  workspaceId: string;
  expectedWorkspaceRoot: string;
}

export interface VaultEntry {
  id: string;
  title: string;
  username: string;
}

export interface VaultSession {
  sessionId: string;
  entries: VaultEntry[];
}

interface SessionScope extends VaultScope {
  sessionId: string;
}

interface EntryScope extends SessionScope {
  id: string;
}

interface VaultEdit extends SessionScope {
  id: string | null;
  title: string;
  username: string;
  secret: string | null;
  notes: string;
}

export const vaultService = {
  status: (input: VaultScope) =>
    invokeCommand<{ exists: boolean; selective: boolean }>("vault_status", { input }),
  create: (input: VaultScope & { password: string }) =>
    invokeCommand<VaultSession>("vault_create", { input }),
  unlock: (input: VaultScope & { password: string }) =>
    invokeCommand<VaultSession>("vault_unlock", { input }),
  lock: (sessionId: string) => invokeCommand<void>("vault_lock", { input: { sessionId } }),
  touch: (input: SessionScope) => invokeCommand<void>("vault_touch", { input }),
  read: (input: EntryScope) => invokeCommand<{ notes: string }>("vault_read", { input }),
  reveal: (input: EntryScope) => invokeCommand<{ secret: string }>("vault_reveal", { input }),
  copy: (input: EntryScope) => invokeCommand<void>("vault_copy", { input }),
  upsert: (input: VaultEdit) => invokeCommand<VaultSession>("vault_upsert", { input }),
  remove: (input: EntryScope) => invokeCommand<VaultSession>("vault_delete", { input }),
};

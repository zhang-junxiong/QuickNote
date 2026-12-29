import { invokeCommand } from "./ipc";

export interface VaultPreview {
  sourceRoot: string;
  suggestedName: string;
  revision: string;
  notes: string[];
  attachments: string[];
  skipped: string[];
  warnings: string[];
  examples: string[];
  checked: number;
  converted: number;
  bytes: number;
}
export interface VaultParent {
  path: string;
  identity: string;
}
export interface VaultReceipt {
  path: string;
  notes: number;
  attachments: number;
  converted: number;
}
export const obsidianService = {
  preview: () => invokeCommand<VaultPreview | null>("obsidian_preview"),
  destination: () => invokeCommand<VaultParent | null>("obsidian_destination"),
  copy: (plan: VaultPreview, parent: VaultParent, name: string) =>
    invokeCommand<VaultReceipt>("obsidian_import", {
      request: { sourceRoot: plan.sourceRoot, expectedRevision: plan.revision, parent, name },
    }),
};

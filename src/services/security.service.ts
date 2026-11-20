import { invokeCommand } from "./ipc";
import type { CredentialStatus } from "@/types/api";

export const securityService = {
  /** 只查询凭据是否存在，不读取明文。 */
  credentialStatus: (account: string) =>
    invokeCommand<CredentialStatus>("security_credential_status", { account }),
};

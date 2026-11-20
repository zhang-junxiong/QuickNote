import { invokeCommand } from "./ipc";
import type { CredentialStatus } from "@/types/api";

export const securityService = {
  /** 只查询凭据是否存在，不读取明文。 */
  credentialStatus: (account: string) =>
    invokeCommand<CredentialStatus>("security_credential_status", { account }),
  /** Token 写入 Windows 凭据管理器，前端不保留明文。 */
  setCredential: (account: string, secret: string) =>
    invokeCommand<CredentialStatus>("security_credential_set", { account, secret }),
  deleteCredential: (account: string) =>
    invokeCommand<CredentialStatus>("security_credential_delete", { account }),
};

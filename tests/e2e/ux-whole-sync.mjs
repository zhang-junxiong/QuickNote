import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { desktop } from "./ux-desktop.mjs";

// Use a local bare repository, a new test credential namespace and an
// isolated directory for the legacy flow's relative screenshot output.
const mock = process.argv.includes("--github-mock");
await desktop(
  mock ? "github-mock" : "whole-sync",
  () => {},
  async ({ data, temp, invoke, pass, vaultId, cdp, match, qa }) => {
    const shots = path.join(temp, ".screenshots");
    fs.mkdirSync(shots);
    try {
      const proc = spawn(
        process.execPath,
        [fileURLToPath(new URL(mock ? "m5_2b-flow.mjs" : "m5-flow.mjs", import.meta.url))],
        {
          cwd: temp,
          windowsHide: true,
          stdio: "inherit",
          env: {
            ...process.env,
            QUICKNOTE_CONFIG_DIR: data,
            QUICKNOTE_TEST_GITEE_VAULT_ID: vaultId,
            QUICKNOTE_CDP_URL: cdp,
            QUICKNOTE_PAGE_MATCH: match,
            TEMP: temp,
            TMP: temp,
          },
        },
      );
      const [code] = await once(proc, "exit");
      assert.equal(code, 0);
      pass(mock ? "GitHub 本机 Mock 账号、绑定与整库同步" : "整库本机 Git 和模拟凭据回归");
    } finally {
      for (const file of fs.readdirSync(shots))
        if (file.endsWith(".png")) fs.copyFileSync(path.join(shots, file), path.join(qa, file));
      if (mock) {
        const accounts = await invoke("cloud_list_accounts");
        for (const item of accounts)
          if (item.provider === "github" && item.login === "octocat" && item.status === "active")
            await invoke("cloud_logout_account", { accountId: item.id });
      }
      const isolated = await invoke("security_credential_status", { account: "gitee:default" });
      if (isolated.configured)
        await invoke("security_credential_delete", { account: "gitee:default" });
    }
  },
);

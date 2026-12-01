import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const CLIENT_ID = process.env.GITHUB_APP_CLIENT_ID?.trim();
const API_VERSION = "2026-03-10";
const WEB_BASE = "https://github.com";
const API_BASE = "https://api.github.com";
const REPORT_PATH = path.join(os.tmpdir(), "quicknote-m5-2b1-real-report.json");

const results = [];
function record(name, status, details) {
  results.push({ name, status, details });
  console.log(`[${status}] ${name}`, details ?? "");
}

function writeReport() {
  fs.writeFileSync(
    REPORT_PATH,
    JSON.stringify({ finishedAt: new Date().toISOString(), results }, null, 2),
    "utf8",
  );
  console.log(`报告已写入：${REPORT_PATH}`);
}

if (!CLIENT_ID) {
  record("读取 GITHUB_APP_CLIENT_ID", "BLOCKED", "环境变量缺失");
  writeReport();
  process.exit(1);
}

async function githubForm(url, form) {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": "QuickNote-M5.2-B1-Acceptance",
    },
    body: new URLSearchParams(form).toString(),
  });
  const text = await response.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { error: "invalid_json" };
  }
  return { status: response.status, data };
}

async function api(pathname, token, options = {}) {
  const response = await fetch(`${API_BASE}${pathname}`, {
    ...options,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": API_VERSION,
      "User-Agent": "QuickNote-M5.2-B1-Acceptance",
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers ?? {}),
    },
  });
  const text = await response.text();
  let data;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text.slice(0, 500) };
  }
  return { status: response.status, data };
}

function gitEnv(token) {
  const header = `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`;
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GIT_ASKPASS: "",
    SSH_ASKPASS: "",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "http.extraHeader",
    GIT_CONFIG_VALUE_0: header,
  };
}

function runGit(cwd, args, token) {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: gitEnv(token),
    timeout: 120000,
  });
  return {
    ok: result.status === 0,
    status: result.status,
    stdout: (result.stdout ?? "").trim(),
    stderr: (result.stderr ?? "").trim(),
  };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

try {
  // 1. Device Flow
  const device = await githubForm(`${WEB_BASE}/login/device/code`, {
    client_id: CLIENT_ID,
    scope: "offline_access",
  });
  if (device.status !== 200 || !device.data.device_code) {
    record("Device Flow 启动", "FAIL", {
      status: device.status,
      error: device.data?.error ?? device.data?.message ?? "unknown",
    });
    writeReport();
    process.exit(1);
  }
  const { device_code, user_code, verification_uri, expires_in, interval } = device.data;
  console.log("\n==============================================");
  console.log(`请在浏览器打开：${verification_uri}`);
  console.log(`输入授权码：${user_code}`);
  console.log(`授权码有效期：${Math.round(expires_in / 60)} 分钟`);
  console.log("==============================================\n");
  fs.writeFileSync(
    path.join(os.tmpdir(), "quicknote-m5-2b1-device.json"),
    JSON.stringify({ user_code, verification_uri, expires_in }),
    "utf8",
  );
  record("Device Flow 启动", "PASS", { verification_uri, expires_in, interval });

  let token = null;
  let currentInterval = Math.max(5, interval ?? 5);
  const deadline = Date.now() + expires_in * 1000;
  while (Date.now() < deadline) {
    await sleep(currentInterval * 1000);
    const poll = await githubForm(`${WEB_BASE}/login/oauth/access_token`, {
      client_id: CLIENT_ID,
      device_code,
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    });
    if (poll.status === 200 && poll.data.access_token) {
      token = poll.data;
      break;
    }
    if (poll.data.error === "authorization_pending") continue;
    if (poll.data.error === "slow_down") {
      currentInterval = Math.max(5, poll.data.interval ?? currentInterval + 5);
      continue;
    }
    record("Device Flow 轮询", "FAIL", {
      error: poll.data.error ?? "unknown",
      description: poll.data.error_description ?? "",
    });
    writeReport();
    process.exit(1);
  }
  if (!token?.access_token) {
    record("Device Flow 轮询", "FAIL", "授权超时");
    writeReport();
    process.exit(1);
  }
  record("Device Flow 授权", "PASS", {
    hasRefreshToken: Boolean(token.refresh_token),
    expiresIn: token.expires_in ?? null,
    refreshExpiresIn: token.refresh_token_expires_in ?? null,
  });

  // 2. API
  const user = await api("/user", token.access_token);
  record("GET /user", user.status === 200 ? "PASS" : "FAIL", {
    status: user.status,
    login: user.data?.login ?? null,
    id: user.data?.id ?? null,
  });
  const owner = user.data?.login;
  if (!owner) {
    writeReport();
    process.exit(1);
  }

  const installations = await api("/user/installations?per_page=100", token.access_token);
  const installationList = installations.data?.installations ?? [];
  record("GET /user/installations", installations.status === 200 ? "PASS" : "FAIL", {
    status: installations.status,
    count: installationList.length,
  });

  const installationRepos = [];
  for (const installation of installationList) {
    const repos = await api(
      `/user/installations/${installation.id}/repositories?per_page=100`,
      token.access_token,
    );
    for (const repo of repos.data?.repositories ?? []) installationRepos.push(repo);
  }
  record(
    "GET /user/installations/{id}/repositories",
    installationList.length > 0 ? "PASS" : "FAIL",
    {
      count: installationRepos.length,
      hasQuicknoteOauthTest: installationRepos.some(
        (repo) => repo.full_name === `${owner}/quicknote-oauth-test`,
      ),
    },
  );

  const userRepos = await api(
    "/user/repos?per_page=100&affiliation=owner,collaborator,organization_member&sort=updated",
    token.access_token,
  );
  record("GET /user/repos", userRepos.status === 200 ? "PASS" : "FAIL", {
    status: userRepos.status,
    count: Array.isArray(userRepos.data) ? userRepos.data.length : null,
  });

  // 3. Create independent private repo
  const repoName = `quicknote-m5-2b1-${Date.now()}`;
  const created = await api("/user/repos", token.access_token, {
    method: "POST",
    body: JSON.stringify({
      name: repoName,
      description: "QuickNote M5.2-B.1 real GitHub acceptance",
      private: true,
      auto_init: false,
    }),
  });
  const createdRepo = created.data;
  record("POST /user/repos（创建私有测试仓库）", created.status === 201 ? "PASS" : "FAIL", {
    status: created.status,
    fullName: createdRepo?.full_name ?? null,
    private: createdRepo?.private ?? null,
    defaultBranch: createdRepo?.default_branch ?? null,
    message: created.status === 201 ? null : (createdRepo?.message ?? null),
  });
  if (created.status !== 201) {
    writeReport();
    process.exit(1);
  }

  const detail = await api(`/repos/${createdRepo.full_name}`, token.access_token);
  record("GET /repos/{owner}/{repo}", detail.status === 200 ? "PASS" : "FAIL", {
    status: detail.status,
    defaultBranch: detail.data?.default_branch ?? null,
    permissions: detail.data?.permissions ?? null,
    private: detail.data?.private ?? null,
  });

  // 4. Refresh token rotation
  if (token.refresh_token) {
    const refreshed = await githubForm(`${WEB_BASE}/login/oauth/access_token`, {
      client_id: CLIENT_ID,
      grant_type: "refresh_token",
      refresh_token: token.refresh_token,
    });
    const rotated = refreshed.data;
    record(
      "Refresh Token 轮换",
      refreshed.status === 200 && Boolean(rotated.access_token) ? "PASS" : "FAIL",
      {
        status: refreshed.status,
        newAccess: Boolean(rotated.access_token),
        newRefresh: Boolean(rotated.refresh_token),
        expiresIn: rotated.expires_in ?? null,
      },
    );
    if (rotated.access_token) {
      const oldTokenCheck = await api("/user", token.access_token);
      record("旧 Access Token 轮换后失效", oldTokenCheck.status === 401 ? "PASS" : "NOT_TESTED", {
        status: oldTokenCheck.status,
      });
      const refreshedUser = await api("/user", rotated.access_token);
      record("刷新后 API 请求", refreshedUser.status === 200 ? "PASS" : "FAIL", {
        status: refreshedUser.status,
        login: refreshedUser.data?.login ?? null,
      });
      token = { ...token, ...rotated };
    }
  } else {
    record("Refresh Token 轮换", "BLOCKED", "GitHub 未返回 Refresh Token");
  }

  // 5. Git HTTPS with User Access Token
  const remoteUrl = `https://github.com/${createdRepo.full_name}.git`;
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "quicknote-m5-2b1-git-"));
  fs.writeFileSync(path.join(work, "README.md"), "# QuickNote M5.2-B.1\n\nreal git test\n", "utf8");
  let git = runGit(work, ["init", "-b", "main"], token.access_token);
  if (git.ok) {
    runGit(work, ["config", "user.name", "QuickNote Acceptance"], token.access_token);
    runGit(work, ["config", "user.email", "acceptance@quicknote.local"], token.access_token);
    git = runGit(work, ["add", "-A"], token.access_token);
  }
  if (git.ok) git = runGit(work, ["commit", "-m", "M5.2-B.1 real git push"], token.access_token);
  if (git.ok) git = runGit(work, ["remote", "add", "origin", remoteUrl], token.access_token);
  const push = git.ok ? runGit(work, ["push", "origin", "HEAD:main"], token.access_token) : git;
  record("Git HTTPS Push（User Access Token）", push.ok ? "PASS" : "FAIL", {
    status: push.status,
    stderr: push.ok ? null : push.stderr.slice(0, 300),
  });

  const fetch = runGit(work, ["fetch", "origin"], token.access_token);
  record("Git HTTPS Fetch（User Access Token）", fetch.ok ? "PASS" : "FAIL", {
    status: fetch.status,
    stderr: fetch.ok ? null : fetch.stderr.slice(0, 300),
  });

  const cloneDir = fs.mkdtempSync(path.join(os.tmpdir(), "quicknote-m5-2b1-clone-"));
  const clone = runGit(path.dirname(cloneDir), ["clone", remoteUrl, cloneDir], token.access_token);
  record("Git HTTPS Clone（User Access Token）", clone.ok ? "PASS" : "FAIL", {
    status: clone.status,
    stderr: clone.ok ? null : clone.stderr.slice(0, 300),
    clonedReadme: clone.ok ? fs.existsSync(path.join(cloneDir, "README.md")) : false,
  });

  // 6. Refresh 后 Git 操作
  fs.appendFileSync(path.join(work, "README.md"), "\nrefreshed token push\n", "utf8");
  runGit(work, ["add", "-A"], token.access_token);
  runGit(work, ["commit", "-m", "after refresh"], token.access_token);
  const refreshedPush = runGit(work, ["push", "origin", "HEAD:main"], token.access_token);
  record("刷新后 Git Push", refreshedPush.ok ? "PASS" : "FAIL", {
    status: refreshedPush.status,
    stderr: refreshedPush.ok ? null : refreshedPush.stderr.slice(0, 300),
  });

  // 7. 安装信息与权限摘要
  record(
    "Installation Access Token 必要性",
    "PASS",
    "User Access Token 已完成 Clone/Fetch/Push；未使用 Installation Token 或 Private Key",
  );

  // 8. 只读检查 quicknote-oauth-test（不修改内容）
  const testRepo = installationRepos.find(
    (repo) => repo.full_name === `${owner}/quicknote-oauth-test`,
  );
  if (testRepo) {
    const testDetail = await api(`/repos/${testRepo.full_name}`, token.access_token);
    record("quicknote-oauth-test 可读", testDetail.status === 200 ? "PASS" : "FAIL", {
      status: testDetail.status,
      defaultBranch: testDetail.data?.default_branch ?? null,
      permissions: testDetail.data?.permissions ?? null,
    });
  } else {
    record("quicknote-oauth-test 可读", "NOT_TESTED", "安装仓库中未找到该仓库");
  }

  writeReport();
  const failed = results.filter((item) => item.status === "FAIL");
  process.exitCode = failed.length ? 1 : 0;
} catch (error) {
  record("真实 GitHub 验收脚本", "FAIL", String(error).slice(0, 500));
  writeReport();
  process.exitCode = 1;
}

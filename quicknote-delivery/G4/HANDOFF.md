# QuickNote G4 Cloud 2.0 交接

| 项目 | 记录 |
| --- | --- |
| 基线 | `c1981ded168db5157ab8721bfeca60763c3751aa`，用户放行 G4 |
| 前序独立门禁 | [G1 Core 2.0](../G1/HANDOFF.md) · [G2 Wiki 1.0](../G2/STAGE_ACCEPTANCE_REPORT.md) · [G3 AI](../G3/FINAL_ACCEPTANCE_REPORT.md) |
| 受审版本 | 第二轮 UI 修复提交 `2de6ee7cbc37b8fec51d0ebc22738b47df7efd7f`，tree `708725cdb5508e968999f1c74323bcee06e6f609`，16 个产品/测试/安装脚本清单 `b5b031fb…`。历史独立受审源码 `e025abb…` 见 [冻结源码](EVIDENCE/s3-02-rework/source.json)。 [最终源码绑定](EVIDENCE/ux4-cn/source.json) · [逐文件摘要](EVIDENCE/ux4-cn/source.sha256) |
| 发布候选（唯一） | `QuickNote_0.1.0_x64_G4-UX4-setup.exe`，6,724,363 字节，SHA-256 `24E271BDBFFA83A4C90822A64905A32D2FE120640DF7D783907E1ACB67AC7091`。简体中文 NSIS 安装界面。构建原件与交付副本一致。 [构建记录](EVIDENCE/ux4-cn/candidate-nsis.json) · [SHA-256](EVIDENCE/ux4-cn/candidate-nsis.sha256) |
| 可选 Inno 构建 | `QuickNote_0.1.0_x64_G4-UX3-Inno-setup.exe` 为上一轮 UI 的可选构建，未随本轮字号修复重建，不纳入发布。 [历史构建记录](EVIDENCE/ux3-cn/candidate-inno.json) |
| 发布门禁 | `FUNCTIONAL PASS（缩减范围）`。S3-02 在同一安装候选的真实 GitHub／Gitee 复验并独立通过；S2-01、S2-02、S3-01、R1-01 按用户放行记 `SKIPPED`。 [范围放行](RELEASE_READINESS.md) · [实仓独立复审](S3_02_LIVE_RETEST_REVIEW.md) · [单账号与 Win11 独立复核](REMAINING_SCOPED_REVIEW.md) · [旧 Gitee HTTPS 与 GitHub 限权复核](LEGACY_HTTPS_AND_GITHUB_LIMIT_REVIEW.md) |
| 最终验证 | 本轮 UI 修复后复跑标准 Tauri E2E 136/136（M1/M2/M3/M5/M4 + M5.2-B Mock）；UX3 完整 322/322 记录保留。UX4 候选完成同版本覆盖安装、启动冒烟、滚轮滚动断言、卸载及关联清理复验。安装包保持未签名，用户已接受 SmartScreen 提示。独立 Reviewer 的 `PASS` 针对 UX3 候选；UX4 为纯 UI 变更，尚未重新独立复签。 [E2E 结果](EVIDENCE/ux4-cn/e2e-results.json) · [安装器复验](EVIDENCE/ux4-cn/installer-verification.json) · [UX3 独立复签](FINAL_INDEPENDENT_RESIGN.md) · [发布准备](RELEASE_READINESS.md) |

[独立验收](STAGE_ACCEPTANCE_REPORT.md) · [最终发布审计](FINAL_RELEASE_AUDIT.md) · [开发进度](PROGRESS.md) · [矩阵](MATRIX_RESULTS.md) · [Windows 验证](EVIDENCE/README.md) · [使用指南](USER_GUIDE.md) · [升级和回退](ROLLBACK.md) · [认证与数据边界](CLOUD_AUTH.md)

2026-11-23 补证在原候选上完成 GitHub／Gitee 单身份实仓与 Windows 11 验证，发现「保留双方」后的同步失败。本轮已返工并冻结新候选。 [原候选](EVIDENCE/candidate.json) · [补充实测](SUPPLEMENTAL_TEST_RESULTS.md) · [返工交接](S3_02_REWORK.md)

冻结候选 `e025abb` 已完成两平台各一个身份的隔离私仓复验。原失败现场保留。 [真实平台实测及清理](S3_02_LIVE_RETEST.md)

## Reviewer 复现范围

1. 比对源码摘要、构建原件和交付副本，按 G4 矩阵独立核验前序门禁承接。源码测试可执行 `npm.cmd run check`、`cargo fmt --all -- --check`、`cargo clippy --all-targets --locked -- -D warnings`、`cargo test --locked --lib`。Windows 运行 Git 测试时使用短隔离临时目录。
2. Windows 调试版使用独立 AppData / WebView。Gitee API 替身与实际 Git smart HTTP 共用 `QUICKNOTE_GITEE_API_BASE=http://127.0.0.1:18924/api/v5/`，脚本 `npm.cmd run test:e2e:g4` 仅使用合成凭据。GitHub 替身使用 `QUICKNOTE_GITHUB_WEB_BASE` 和 `QUICKNOTE_GITHUB_API_BASE` 指向 `http://127.0.0.1:18921`，配置合成的 `GITHUB_APP_CLIENT_ID` 后运行 `node tests/e2e/m5_2b-flow.mjs`。每个脚本使用与测试窗口相同的 `QUICKNOTE_CONFIG_DIR` 和专用 `QUICKNOTE_CDP_URL`。写旧 PAT 的回归另外设置同一个调试隔离凭据 UUID `QUICKNOTE_TEST_GITEE_VAULT_ID`。
3. 真机后续需要获授权的 GitHub App Client ID、可区分的两平台各两个身份、私有测试仓库、只读与撤权场景，以及单独确认的远端写入。双设备证据包括克隆后共享 lineage、独立本机 UUID、Wiki 刷新和双向回传。R1 还需要隔离的 Windows 10 x64 与允许测试默认应用选择的 Windows 环境。现有账号密钥仅由用户通过相应授权流程输入。

[最新范围放行与发布准备](RELEASE_READINESS.md)

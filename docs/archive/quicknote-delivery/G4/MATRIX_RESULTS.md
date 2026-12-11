# QuickNote G4 开发侧验收矩阵

对照 [G4 验收矩阵](../../QuickNote_Planning_Package/ACCEPTANCE_MATRIX.md) 记录实际覆盖。`BLOCKED` 表示最低证据尚缺；合成替身和本机 Git 使用单独证据级别。

下表为首次候选交接时点。原候选的真实平台和 Windows 补测见 [补充独立复审](SUPPLEMENTAL_INDEPENDENT_REVIEW.md)，S3-02 的当前 `PASS` 判定见 [实仓独立复审](S3_02_LIVE_RETEST_REVIEW.md)。S2-01、S2-02、S3-01 和 R1-01 的本轮单账号及 Win11 子项见 [剩余项目独立复核](REMAINING_SCOPED_REVIEW.md)。旧 Gitee PAT 单机 HTTPS 及 GitHub 私仓归档拒写、解除后重试子项通过，见 [后续独立复核](LEGACY_HTTPS_AND_GITHUB_LIMIT_REVIEW.md)。四项完整门禁经用户批准跳过，按 [范围放行](RELEASE_READINESS.md) 记为 `SKIPPED`，不再是发布阻断。

| 项目 | 开发侧结果 | 验证及证据边界 |
| --- | --- | --- |
| S1-01 | PASS | Rust 迁移与保护、旧路径哈希夹具、旧 Gitee PAT 和 GitHub 替身回归。工作区 UUID 保持，归属不明数据仍保留待处理。 |
| S1-02 | PASS | Windows 两库合成场景，验证关闭或暂停时零仓库请求，另一库可用；恢复只检查本机状态。退出和撤销只影响选定账号。 |
| S2-01 | SKIPPED | 用户批准跳过完整限权、凭据到期与服务端撤权。Gitee 官方合同、合成身份 Provider、GitHub Device Flow 替身与无凭据持久化检查保留。 [范围放行](RELEASE_READINESS.md) |
| S2-02 | SKIPPED | 用户批准跳过第二账号。Gitee 合成身份绑定不同工作区、401 隔离与 GitHub 替身回归保留。 [范围放行](RELEASE_READINESS.md) |
| S3-01 | SKIPPED | 用户批准跳过第二设备。Gitee 环回 Git smart HTTP、克隆共享 lineage、独立 UUID、Wiki/附件边界与旧 PAT 回归保留。 [范围放行](RELEASE_READINESS.md) |
| S3-02 | PASS | 本地冲突用例、真实 GitHub／Gitee 隔离私仓复验及「保留双方」返工后同步均通过。 [实仓独立复审](S3_02_LIVE_RETEST_REVIEW.md) |
| S3-03 | PASS | 本地对象、共享身份、Wiki 和凭据边界；精确核验暂存对象和合并树，拦截硬链接和 Windows 路径别名；ZIP Git v1 历史兼容和敏感历史截断。 [最终 Rust 检查](EVIDENCE/dev/rust-reviewed.log) |
| R1-01 | SKIPPED | 用户批准跳过 Windows 10 验证。Windows 11 干净安装、注册命令冷／热启动、G3 同版本覆盖升级、数据保留、卸载和默认选择保持已通过。 [安装抽测](EVIDENCE/windows-install.jsonl) · [范围放行](RELEASE_READINESS.md) |
| R1-02 | PASS | M1–M5、G1、G2、G3 选定及完整组合回归。包含 Git 历史 ZIP 恢复、工作区和权限隔离以及性能样本记录。 |
| R2-01 | PASS | 2026-11-23 发布候选为 NSIS `QuickNote_0.1.0_x64_G4-UX4-setup.exe`（`24E271BD…`，6,724,363 字节），源码绑定提交 `2de6ee7` / tree `708725cd` + 清单 `b5b031fb…`。本轮 UI 修复后复跑标准 Tauri E2E 136/136，候选完成覆盖安装、启动冒烟、滚轮断言与卸载复验。独立复签 `PASS` 针对 UX3；UX4 尚未重新复签。 [UX3 独立复签](FINAL_INDEPENDENT_RESIGN.md) · [UX4 候选](EVIDENCE/ux4-cn/candidate-nsis.json) · [E2E](EVIDENCE/ux4-cn/e2e-results.json) · [交接](HANDOFF.md) · [独立审计](FINAL_RELEASE_AUDIT.md)。 |

详细结果、凭据隔离说明和日志定位见 [证据索引](EVIDENCE/README.md)。

2026-11-23 发布候选：NSIS `QuickNote_0.1.0_x64_G4-UX4-setup.exe`（6,724,363 字节，SHA-256 `24E271BD…`），简体中文界面；源码绑定提交 `2de6ee7` / tree `708725cd` 与 16 文件清单 `b5b031fb…`。本轮复跑标准 Tauri E2E 136/136，候选完成覆盖安装、启动冒烟、滚轮断言和卸载复验。UX3 的 322/322 与 Inno 可选构建记录保留。 [UX4 NSIS](EVIDENCE/ux4-cn/candidate-nsis.json) · [UX4 源码摘要](EVIDENCE/ux4-cn/source.sha256) · [UX3 Inno](EVIDENCE/ux3-cn/candidate-inno.json)

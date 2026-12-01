# G4 发布准备与范围放行

2026-11-23 用户放行进入发布准备。规划以 G4 为最后一阶段。

| 验收项 | 用户批准跳过 |
| --- | --- |
| S2-01 | GitHub 与 Gitee 完整限权、凭据到期和服务端撤权 |
| S2-02 | 两平台的第二账号 |
| S3-01 | 第二设备 |
| R1-01 | Windows 10 验证 |

跳过项记为 SKIPPED。已有独立实测结果按原证据保留。用户另行批准跳过 Win11 持久默认应用指派、实际 Explorer 界面冷启动及安装中途失败恢复。这三项记为 SKIPPED，原独立报告保留实测状态。按用户裁定，G4 以缩减范围收尾，进入本地发布候选交付状态。正式发布仍需用户另行授权。规划无 G5。

历史发布候选为 e025abb 的 QuickNote_0.1.0_x64_G4-S3-02-setup.exe，SHA-256 `7ACC0B8C…`。该候选已被 2026-11-23 修复轮候选取代。

[Win11 独立复核](REMAINING_SCOPED_REVIEW.md) · [HTTPS 与限权复核](LEGACY_HTTPS_AND_GITHUB_LIMIT_REVIEW.md) · [历史候选记录](EVIDENCE/s3-02-rework/candidate.json)

## 2026-11-23 用户视角修复轮

按用户要求完成：960×640 主窗口布局、外部 Markdown 文档编辑体验、开发态入口与过时文案、快速记录标题重复、搜索刷新节流与小写缓存、设置页分区导航与可用的编辑器字号，「云端账户」与「同步中心」合并为单一「云同步」入口；并移除界面中的长说明性文字。发布格式按用户决定只保留简体中文 NSIS，Inno Setup 仅作可选本地构建。

第二轮反馈修复了设置页滚轮无法下滑，并按 GitHub 热榜桌面项目的常见排版基线统一提高字号、字重和对比度：14px 正文、1.55 行高、500 交互字重、32px 控件高度、Segoe UI Variable 字体栈。

**当前候选**

| 项目 | 结果 |
| --- | --- |
| 发布候选（唯一） | `QuickNote_0.1.0_x64_G4-UX4-setup.exe`，6,724,363 字节，`24E271BDBFFA83A4C90822A64905A32D2FE120640DF7D783907E1ACB67AC7091` |
| 可选 Inno 构建 | UX3 的 Inno 包保留为历史备选，未随本轮 UI 修复重建，不纳入发布 |
| 源码绑定 | 干净提交 `2de6ee7cbc37b8fec51d0ebc22738b47df7efd7f`，tree `708725cdb5508e968999f1c74323bcee06e6f609`，16 个产品/测试/安装脚本清单 `b5b031fb…` |
| 构建与交付 | 构建原件与交付副本哈希、字节数一致 |
| 安装界面 | 简体中文 NSIS |
| 签名 | `NotSigned`；用户已接受 SmartScreen 提示，[使用指南](USER_GUIDE.md) 已补充哈希校验与绕过步骤 |
| 验证 | typecheck、lint、Vitest 101/101；本轮复跑标准 Tauri E2E **136/136**（含 M5.2-B Mock、M4 200% 缩放）；UX4 通过同版本覆盖安装、启动冒烟、设置页滚轮断言、卸载与关联清理复验 |

独立 Reviewer 的 `PASS` 针对 UX3 候选，覆盖源码绑定、候选哈希、简体中文安装界面、质量门禁与安装/卸载复验。UX4 是纯 UI 变更（无 Rust、IPC 和业务逻辑改动），已复跑标准套件与安装复验，但尚未重新独立复签。 [UX3 独立复签报告](FINAL_INDEPENDENT_RESIGN.md) · [UX4 E2E 结果](EVIDENCE/ux4-cn/e2e-results.json) · [UX4 安装器复验](EVIDENCE/ux4-cn/installer-verification.json) · [UX4 源码绑定](EVIDENCE/ux4-cn/source.json)

**已知低风险（不阻断，可在下一构建清理）**

- 静默/普通卸载未勾选“删除应用数据”时会保留 `HKCU\Software\QuickNote\QuickNote`（安装路径与 `Installer Language=1033`）；应用代码不读取该键，可在 `NSIS_HOOK_POSTUNINSTALL` 中无条件清理。
- 卸载项 `InstallLocation` 带引号、语言缓存值为 1033，属 NSIS 模板行为，无用户可见功能影响。
- `/editor-lab` 路由仍随生产包发布，但无任何界面入口，仅手工 hash URL 可达。
- `GITHUB_APP_CLIENT_ID` 未配置时显示面向开发者的短提示，后续可改为通用错误文案。

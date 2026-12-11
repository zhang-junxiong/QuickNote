# QuickNote Cloud 2.0 最终发布审计

**本文件是 G4 冻结候选的历史审计记录。** 用户已在 [范围放行](RELEASE_READINESS.md) 中批准跳过双平台完整限权、第二账号、第二设备和 Windows 10 验证，四项不再作为功能阻断；S3-02 已通过真实平台复验。下表候选 `G4-setup.exe`（`33605D88…`）与源码 `d63af59` 随后被 S3-02 返工候选（`G4-S3-02-setup.exe` / `7ACC0B8C…` / `e025abb`）取代。

**2026-11-23 用户视角修复轮：** 在冻结候选基础上修复了最小窗口布局、外部文档编辑体验、开发态文案、搜索刷新节流、设置信息架构，并将「云端账户」与「同步中心」合并为单一「云同步」入口。第二轮反馈又修复了设置页滚轮无法下滑，并统一提升字号、字重与对比度。发布候选为简体中文 NSIS `QuickNote_0.1.0_x64_G4-UX4-setup.exe`（6,724,363 字节，SHA-256 `24E271BDBFFA83A4C90822A64905A32D2FE120640DF7D783907E1ACB67AC7091`）。源码绑定干净提交 `2de6ee7` / tree `708725cd` + 16 文件清单 `b5b031fb…`。本轮复跑标准 Tauri E2E 136/136，候选通过覆盖安装、启动冒烟、设置页滚轮断言与卸载复验。安装包仍未签名，用户已接受 SmartScreen 提示。独立 Reviewer 的 `PASS` 针对 UX3，UX4 尚未重新独立复签。 [最终候选](EVIDENCE/ux4-cn/candidate-nsis.json) · [源码绑定](EVIDENCE/ux4-cn/source.json) · [E2E](EVIDENCE/ux4-cn/e2e-results.json) · [安装复验](EVIDENCE/ux4-cn/installer-verification.json) · [UX3 独立复签](FINAL_INDEPENDENT_RESIGN.md)

## 候选（历史）

下表是历史候选记录，其中的哈希与源码均已被 2026-11-23 发布候选取代，不代表当前发布状态。当前候选见上方「2026-11-23 用户视角修复轮」段落。

| 项目 | 核验结果 |
| --- | --- |
| 版本、平台 | QuickNote `0.1.0`，Windows x64 NSIS |
| 用户批准基线 | `c1981ded168db5157ab8721bfeca60763c3751aa` |
| 候选源码、Git tree | `d63af59d7383156948d875d1a744e8367b9c0219`，`450e059b5fd00e1f4c8249423ca2ef800725fb09` |
| 源码清单 | 51/51，独立校验 SHA-256 `13EFF520728821614F21088FDBEB4203F0059B8524B9407ED22ABF0054868A4B`。 [源码校验](EVIDENCE/reviewer/manifest-verification.json) |
| 文件、字节和 SHA-256 | `QuickNote_0.1.0_x64_G4-setup.exe`，Windows x64 NSIS，6,726,731 字节，SHA-256 `33605D888F221F9D1D4F697F5182CA719FD1C7B0C547DB9898CC8A3825543651` |
| 构建与原件 | 固定源码下运行 `npm.cmd run tauri -- build --ci -- --locked`。NSIS 构建原件与本地交付副本哈希及字节数一致。 [构建元数据](EVIDENCE/candidate.json) · [独立校验](EVIDENCE/reviewer/candidate-verification.json) |

## 门禁承接

| 门禁 | 独立结论 | 承接与证据 |
| --- | --- | --- |
| G1 Core 2.0 | `PASS` | 原快照的工作区、数据恢复、两种扩展名和原生 Explorer 取证。已核对其记录经批准基线纳入 G4，Windows 迁移及 G1 关键路径有 G4 兼容性复跑。 [G1 最终验收](../G1/FINAL_ACCEPTANCE.md) |
| G2 Wiki 1.0 | `PASS` | 原独立证据覆盖离线 Wiki、人工编辑、确认和 ZIP。G4 的本地双副本复测同 lineage、异 UUID，Wiki 与共享元数据往返以及变更后标记陈旧。 [G2 独立验收](../G2/STAGE_ACCEPTANCE_REPORT.md) · [G4 独立复跑](EVIDENCE/reviewer/windows-g4.log) |
| G3 AI | `PASS` | 原独立证据覆盖真实 OpenAI、授权、预算及升级后的设置页。G4 最终版采用 Mock 和原生设置界面复测，分别为 11/11 与 9/9。既有真实 OpenAI 证据绑定 G3。 [G3 最终验收](../G3/FINAL_ACCEPTANCE_REPORT.md) · [G4 上的 G3 Mock](EVIDENCE/dev/g3-reviewed.log) |
| G4 Cloud 2.0 | `BLOCKED` | S1-01、S1-02、S3-03、R1-02、R2-01 有对应级别证据。S2-01、S2-02、S3-01、S3-02 和 R1-01 待补。 [G4 独立矩阵](STAGE_ACCEPTANCE_REPORT.md) |

## Windows 安装与回退

Windows 11 Pro x64 build 26200 使用冻结候选完成干净安装及两种扩展名的实际注册。直接执行已登记的 ProgID 命令运行 `.md` 冷启动，随后 `.markdown` 由同一进程接收，两个文档都正常显示。历史 G3 `0.1.0` 覆盖升级到 G4 `0.1.0` 保留两库 UUID、笔记、附件、Wiki 和离线搜索，同步保持关闭。测试正常退出并卸载，QuickNote 自有注册已移除，原系统默认选择保持，最终无 QuickNote 测试进程。该次取证覆盖实际安装和已登记命令，Windows 默认应用实际选择、Explorer 界面操作、失败回退、Windows 10 及不同版本号的升级未执行。 [Windows 11 安装记录](EVIDENCE/windows-install.jsonl)

本地组合验证用合成数据完成 Git／Wiki／可选 AI 本地检索及含 Git 历史的 ZIP 换库恢复。旧版工作区升级、Git v1 ZIP、混合草稿归属与退出恢复采用 G1 兼容流程和 G4 Rust 全量检查。回退前保留旧安装包、外部 ZIP 和私有 AppData。回退到早期版本后，先离线核对旧版同步配置。 [Windows 复跑](EVIDENCE/reviewer/windows-rerun.json) · [开发复跑与样本边界](EVIDENCE/README.md) · [升级与回退指南](ROLLBACK.md)

## 发布前剩余证据

1. **双平台与权限。** 用获授权的两平台各两个独立身份核验私仓列表、选择／创建、限权、过期与撤权、注销和凭据隔离。明确 GitHub App 公开 Client ID 的交付配置。本次使用 Gitee 桌面 PAT，Broker 专项记为 `N/A`。 [授权设计与配置](CLOUD_AUTH.md)
2. **真实双向及失败恢复。** 分别在 Gitee 和 GitHub 使用隔离私仓和第二设备复测首次配置、克隆、推送、对端修改拉回、旧 Gitee PAT HTTPS、远端变化、并发、取消和受限重试。各设备使用独立本机 UUID 和各自凭据，交换共享内容。真实平台的每一项写入均需相应授权。
3. **Windows 10/11 x64。** 补 Windows 10 的干净安装、历史包升级和卸载恢复；对两系统收齐默认应用选择、真实 Explorer 冷／热启动、数据与保存恢复证据。根据本次 Windows 11 实测范围补齐回退和中断场景。

Git 分歧合并的工具链实测版本为 Git for Windows `2.56.1.windows.1`。非强制推送的最后一次远端查询与提交之间若发生远端分支删除，仍可能恢复该分支，归入真实远端竞争复验。 [Git 同步实现](../../../../src-tauri/src/git/sync.rs#L1780)

完成剩余用例后，以同一候选 SHA-256 追加独立证据。候选或源码发生变化时重新绑定快照并复核受影响项。正式发布另由用户决定。

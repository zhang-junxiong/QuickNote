# QuickNote G4 开发进度

开发基线 `c1981de`。同步复用现有 Provider 注册表、GitHub 设备流、Gitee PAT、工作区 UUID、Git 引擎和 G1 至 G3 的本地流程。阶段按 S1、S2、S3、R1、R2 验证与交接。

| 小阶段 | 实施与验证 | 待补 |
| --- | --- | --- |
| S1 | 独立工作区启用、关闭、暂停持久化。旧来源配置和路径哈希迁移依赖原归属，首次新配置须单独启用。暂停访问拦截、非活动工作区隔离、受控取消与旧数据通过本地和替身流程。 | 真实身份和权限通过 S2 复核。 |
| S2 | GitHub Provider 保留，Gitee 用官方支持的账号级 PAT 新增资料、仓库查询和默认私有创建。两个 Gitee 合成账号、GitHub 替身、绑定和撤权隔离有本地证据。 | 两平台独立真实身份、私仓访问和写权限待授权。 |
| S3 | 手动同步绑定已确认的预览、工作区、账号、仓库和分支。用本机 Git 和环回 smart HTTP 覆盖同步、克隆、Wiki 和 lineage、过期与冲突。 | 两平台真实 HTTPS、远端变更及受限权限的跨设备复验待授权。 |
| R1 | Windows 本地套件覆盖旧数据、笔记与附件、快记、同步、基础 Wiki、AI 设置与脱网、ZIP。Windows 11 候选安静安装、命令激活、同版本覆盖升级和卸载通过。 | Windows 10、Explorer 界面、系统默认应用选择与失败回退。 |
| R2 | 本地冻结源码，重建候选，独立核对摘要、此前门禁、使用指南和回退方案，签发门禁与发布审计。 | G4 发布级证据待补，见独立报告。 |

组合测试首先发现已同步的工作区共享标识被旧 ZIP 历史扫描拦截。修正后，仅精确的根级 `.quicknote/workspace.json` 可进入可选 Git 历史，且所有历史版本通过结构及敏感内容检查。修复后的 ZIP 换库恢复保留了原 HEAD、已发布 Wiki 和笔记。G1 旧 Git v1 ZIP 用例继续保留。

独立预审在首个 G4 提交 `187b8a1` 上发现同路径暂存竞态、硬链接别名和 Windows Git 树路径别名问题。`d63af59` 用私有暂存区核对实际对象字节，并以已验证的单父或双父 Git 树提交。读取文件核对已打开的真实文件句柄及链接数，落盘前核对 Git 树中的路径别名。Windows Rust 全量 319/319 通过，首个候选编译已停止，最终构建绑定修复提交。 [最终源码](EVIDENCE/source.json) · [最终 Rust 检查](EVIDENCE/dev/rust-reviewed.log)

G4 本地小阶段完成。候选构建与独立验收已留档；按用户缩减范围功能判定 PASS，跳过项记 SKIPPED。 [构建证据](EVIDENCE/candidate.json) · [独立门禁](STAGE_ACCEPTANCE_REPORT.md) · [范围放行](RELEASE_READINESS.md)

2026-11-23 完成用户视角修复、说明文字精简与「云同步」单入口合并。第二轮反馈修复设置页滚轮无法下滑，并按现代桌面应用基线统一提升字号、字重与对比度。发布候选为简体中文 NSIS `QuickNote_0.1.0_x64_G4-UX4-setup.exe`（6,724,363 字节，SHA-256 `24E271BD…`），源码绑定提交 `2de6ee7` / tree `708725cd` + 清单 `b5b031fb…`。本轮复跑标准 Tauri E2E 136/136；UX4 候选完成覆盖安装、启动冒烟、设置页滚轮断言与卸载复验。独立 Reviewer 的 `PASS` 针对 UX3，UX4 尚未重新复签。安装包未签名，用户已接受 SmartScreen 提示。 [UX4 候选](EVIDENCE/ux4-cn/candidate-nsis.json) · [E2E](EVIDENCE/ux4-cn/e2e-results.json) · [UX3 独立复签](FINAL_INDEPENDENT_RESIGN.md) · [修复清单](RELEASE_READINESS.md)

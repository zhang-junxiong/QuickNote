# QuickNote G4 真实平台与 Windows 补充验收

日期 2026-11-23。产品冻结于 `d63af59d7383156948d875d1a744e8367b9c0219`，候选 `QuickNote_0.1.0_x64_G4-setup.exe` 的 SHA-256 为 `33605D888F221F9D1D4F697F5182CA719FD1C7B0C547DB9898CC8A3825543651`。用户确认每个平台现有一个账号，并授权各自用于本轮新建的私有合成仓。Windows 上使用已安装候选、隔离 AppData 和笔记；账号授权由用户完成。 [冻结候选](EVIDENCE/candidate.json) · [上一轮独立门禁](STAGE_ACCEPTANCE_REPORT.md)

两个平台分别使用本轮生成的同名私仓 `quicknote-g4-live-260e6088eb-a`。本轮的仓库写入均来自两平台各自的合成笔记库和同机克隆。同步执行提交对应的预览版本，脚本通过应用正常的 Tauri 命令层执行。账号与仓库 ID 使用摘要留档。 [真实应用操作](EVIDENCE/live-supplement/live-cloud.jsonl)

| 项目 | 结果 | 本轮新增证据与边界 |
| --- | --- | --- |
| S2-01 | `BLOCKED` | GitHub Device Flow 和 Gitee PAT 均成功，创建、列出并绑定同名私仓；分别核对平台、归属、HTTPS 地址和私有状态。Gitee 空仓返回空白默认分支，按产品界面规则选择 `main`。用户选择保留 Gitee PAT，跳过服务端撤销。发布级限权、过期与撤权证据尚未齐全。 |
| S2-02 | `BLOCKED` | 各平台注册一个身份。GitHub 在隔离应用中退出后要求重新授权，原绑定保留，Gitee 私仓仍可读取。每个平台的第二身份和同平台隔离待验。 [本机退出证据](EVIDENCE/live-supplement/auth-boundary.jsonl) |
| S3-01 | `BLOCKED` | 两平台真实 HTTPS 首推、同机新副本克隆、从副本再推和原库拉回均通过。两副本 UUID 独立、lineage 一致，笔记、附件、Wiki 清单摘要匹配，本地私有标记未进入远端克隆。第二台 Windows 和旧 Gitee 共享 PAT 槽发布级兼容待验。 |
| S3-02 | `FAIL` | 两平台远端变化均使旧确认失效，重新预览可拉回，Wiki 标记陈旧。文本、删除对修改、二进制三类冲突都拦截了未确认的执行。三项逐个选择「保留双方」并重新预览后，两平台实际同步均返回 `INTERNAL_ERROR`，停留在本机合并状态。 |
| R1-01 | `BLOCKED` | Windows 11 补 Explorer 两扩展名热激活、原生 Shell 冷启动、运行中取消覆盖安装、同版本 G4→G3→G4 回退与数据保留。系统默认应用选择、Explorer 界面冷启动、Windows 10 和中途故障回退待验。 [Windows 补证](EVIDENCE/windows-supplement/README.md) |

## S3-02 阻断现场

两平台的「保留双方」用例均保留本地已提交的版本和远端父提交。GitHub 的现场副本可用标准 Git 正常中止合并并保留两端提交，实际失败现场仍在原合成库。Gitee 本机合并状态与已拉取的副本也已留存。复验区分正常拦截与选择处理方式后的应用内合并失败。 [六项确认操作](EVIDENCE/live-supplement/resolution-actions.txt) · [GitHub 现场](EVIDENCE/live-supplement/github-save-both-failure.json) · [Gitee 现场](EVIDENCE/live-supplement/gitee-save-both-failure.json)

候选与产品源码保持冻结。隔离候选已卸载，原系统默认应用保持。私仓、合成测试库和失败现场留供复核。正式发布留在 G4 门禁。 [清理记录](EVIDENCE/windows-supplement/cleanup.json) · [补充独立复审](SUPPLEMENTAL_INDEPENDENT_REVIEW.md)

# QuickNote G4 补充独立验收

**G4 门禁结论 `FAIL`。** GitHub 和 Gitee 在逐项选择「保留双方」后，执行同步均失败，S3-02 判为 `FAIL`。S2-01、S2-02、S3-01、R1-01 仍缺必验证据。其余五项沿用原独立结论。 [原阶段报告](STAGE_ACCEPTANCE_REPORT.md) · [验收矩阵](../../QuickNote_Planning_Package/ACCEPTANCE_MATRIX.md)

## 快照与核验范围

- 2026-11-23，独立 Reviewer Agent 复核。受审源码 `d63af59d7383156948d875d1a744e8367b9c0219`。Windows x64 NSIS 候选 `QuickNote_0.1.0_x64_G4-setup.exe`，6,726,731 字节，独立复算 SHA-256 为 `33605D888F221F9D1D4F697F5182CA719FD1C7B0C547DB9898CC8A3825543651`。 [候选元数据](EVIDENCE/candidate.json)
- 实测使用用户授权的 GitHub 和 Gitee 各一个现有身份，以及单独生成的私有测试仓库、合成文件和隔离 AppData。Reviewer 对归档记录和四个合成本地 Git 库做只读复核，原测试工作树保持原状。 [双平台运行记录](EVIDENCE/live-supplement/live-cloud.jsonl)

## 本轮矩阵

| 用例 | 补充证据与结论 | 状态 |
| --- | --- | --- |
| S2-01 | 两平台实际授权后均能列出及绑定测试私仓，GitHub 记录了创建时的私有状态，Gitee 记录了已创建私仓的实际读回。Gitee 空仓未提供默认分支，初次测试脚本断言失败后采用与应用界面相同的分支兜底，后续绑定和同步通过。GitHub 提供到期元数据。用户选择保留 Gitee PAT，跳过服务端撤权。限权、实际到期及服务端撤权仍缺完整双平台证据。 [运行记录](EVIDENCE/live-supplement/live-cloud.jsonl) · [授权边界](EVIDENCE/live-supplement/auth-boundary.jsonl) | `BLOCKED` |
| S2-02 | 每个平台实测一个身份。QuickNote 本机退出 GitHub 后，绑定保留，访问返回 `CLOUD_AUTH_REQUIRED`。Gitee 状态不变，测试私仓仍可读取。每个平台内部的双身份切换、只读和撤权隔离仍待核验。 [本机退出证据](EVIDENCE/live-supplement/auth-boundary.jsonl) | `BLOCKED` |
| S3-01 | 两平台实际完成首次推送、克隆、对端提交和拉回。独立复算每个平台两个副本的初始正文、附件、共享身份及 Wiki 清单共四项 blob 摘要，均与记录一致。复核拉回正文、提交父链、共享 lineage 及不同本机 UUID。初始 Git 树的 `.quicknote/` 只含共享身份文件。副本均在同一 Windows 主机，历史 Gitee PAT 兼容入口尚无真实 HTTPS 证据。 [运行记录](EVIDENCE/live-supplement/live-cloud.jsonl) | `BLOCKED` |
| S3-02 | 两平台均拒绝旧确认，重新预览后拉回成功，Wiki 标记为陈旧。未解决的文本、删除对修改及二进制冲突均被正确阻止。逐项选择保留双方后，执行均返回 `INTERNAL_ERROR` 并停在待结束的 Git 合并状态。 [GitHub 失败记录](EVIDENCE/live-supplement/github-save-both-failure.json) · [Gitee 失败记录](EVIDENCE/live-supplement/gitee-save-both-failure.json) | `FAIL` |
| R1-01 | Windows 11 补充通过真实 Explorer 中的 `.md` 打开方式、`.markdown` 双击热激活，以及 Windows Shell 的 `.markdown` 冷启动。运行中取消覆盖安装退出码 2，登记、文件与原默认选择保持。G4→G3→G4 同版本手动回退保留合成数据、Wiki、离线搜索，回到 G4 后确认四个 UUID 集合摘要一致。仍缺 Windows 10、实际默认应用选择、Explorer 界面冷启动及安装中途故障验证。 [Windows 补证及范围](EVIDENCE/windows-supplement/README.md) | `BLOCKED` |

## S3-02 阻断缺陷

在合成私仓构造文本改动、删除对修改及二进制冲突。先执行一次确认以核对正确拒绝，随后对三项分别选择保留双方，重新预览并确认。预期按审阅决定合并，保留原文和另存副本，提供可继续使用的同步状态。实际两个平台均返回 `INTERNAL_ERROR`，本地保留一次单父提交，`MERGE_HEAD` 指向已审阅的远端父提交，`合成测试.md` 仍有未解决的索引条目。 [同步入口](../../../../src-tauri/src/commands/sync.rs#L427) · [合并处理](../../../../src-tauri/src/git/sync.rs#L1503) · [运行记录](EVIDENCE/live-supplement/live-cloud.jsonl)

| 平台 | 当地保留提交 | 远端父提交 |
| --- | --- | --- |
| GitHub | `a35a7997f899ebe2ad4caaa3b7efd211e53c0d39` | `15f0c7401cb79cbdfe8dbbb93f0184c572aaccb4` |
| Gitee | `155d19aefa24293257a84b597d760d6bdb475403` | `38a6ca7c45b620818da1527cd25b63160b77bf9d` |

独立核对未合并索引的本地及远端正文与各自提交字节相同，每个平台的三个「远端副本」也分别和已审阅远端对象一致。GitHub 在另复制的测试库中用原生 Git 中止合并，双方提交可读。Gitee 原测试库保留失败现场。确认内容仍可找回，但应用内确认流程没有完成。 [GitHub 中止取证](EVIDENCE/live-supplement/github-save-both-failure.json) · [Gitee 保留现场](EVIDENCE/live-supplement/gitee-save-both-failure.json)

修复后使用相同的三冲突组合回归，核验所有确认结果、两父提交、文件摘要、无遗留 `MERGE_HEAD`、正常重新预览，并在获授权的两个平台复验。其余真实账号、第二环境、历史 PAT 与 Windows 缺项继续按各行取证。 [原发布审计](FINAL_RELEASE_AUDIT.md)

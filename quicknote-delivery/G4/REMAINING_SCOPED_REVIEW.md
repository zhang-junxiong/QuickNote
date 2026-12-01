# QuickNote G4 剩余项目独立复核

**G4 整体仍为 `BLOCKED`，S3-02 维持 `PASS`。** 本轮增加单账号、同机补证，四个剩余条目仍未达到原矩阵要求。用户本轮范围为 GitHub 与 Gitee 各一个现有身份、同一台本地 Windows 11。第二身份、第二设备和 Windows 10 本轮跳过。 [验收矩阵](../../QuickNote_Planning_Package/ACCEPTANCE_MATRIX.md)

## 候选与复核范围

独立复核绑定 `e025abbb44097f723e77c5426ddd197efa06b25a`。安装包 SHA-256 `7ACC0B8C5D971E8C36354CEC51AD696AC9FDD27343DE47A9D9F45705F438743F`，实际安装程序 SHA-256 `8FE0D743BC420608AED761D10B2CB16B6E060019CD3067096150761D74B3E724`。独立重算两项，与前次 S3-02 实仓复验身份一致。复核读取去敏操作记录、合成夹具及本机 Git 对象。Reviewer 的核对未向平台发请求。 [候选封存](EVIDENCE/s3-02-rework/candidate.json) · [前次已安装候选复验](S3_02_LIVE_RETEST_REVIEW.md) · [本轮安装](EVIDENCE/remaining-scoped/install.json)

## 逐项复核

| 矩阵 | 已验证与待证范围 | 当前判定 |
| --- | --- | --- |
| S2-01 | 本轮两平台各用一个现有授权账号创建并绑定独立测试私仓。两个新仓首次同步后的本地 HEAD、QuickNote 跟踪 ref、远端回读记录及合成文件摘要吻合。Gitee 首次预览报告 `GIT_NETWORK_ERROR`，重新预览及确认通过。重启后两平台实际预览显示绑定与本地／远端提交一致。GitHub 测试仓临时归档未执行，实际限权、到期及服务端撤权仍缺完整双平台证据。 [双平台操作](EVIDENCE/remaining-scoped/real-cloud.jsonl) | `BLOCKED` |
| S2-02 | 当前候选只退出本轮隔离 GitHub 登录，GitHub 预览返回 `CLOUD_AUTH_REQUIRED`，Gitee 仍能实际预览。两库绑定摘要及本地 HEAD 保持。双身份与同平台账号切换按本轮范围跳过，服务端撤权未执行。 [本机退出隔离](EVIDENCE/remaining-scoped/account-isolation.json) | `BLOCKED` |
| S3-01 | 两平台此前在同一安装候选完成真实预览、首次推送、克隆及双向拉回。同机两份工作区的 UUID 独立、共享 lineage 一致，正文、附件和 Wiki 有独立 Git 对象证据，测试私有哨兵未进入提交。本轮追加两个新私仓的首次实仓同步。旧 Gitee PAT 兼容路径已准备空私仓并确认凭据槽为空，预检没有执行网络命令，实际 HTTPS 验证待补。第二设备跳过。 [前次两平台往返](S3_02_LIVE_RETEST_REVIEW.md) · [本轮首次同步](EVIDENCE/remaining-scoped/real-cloud.jsonl) · [旧 PAT 预检](EVIDENCE/remaining-scoped/legacy-preflight.json) · [测试仓](EVIDENCE/remaining-scoped/legacy-repo.json) | `BLOCKED` |
| R1-01 | 当前候选在 Win11 核验两种扩展名的 ProgID 和对应启动命令。实际 Explorer 中 `.markdown` 双击及 `.md`「打开方式 → QuickNote，仅本次」均在原进程呈现合成正文，两个源文件摘要独立核对。原进程不存在时通过 `ShellExecuteEx` 指定已注册 ProgID 冷启动 `.markdown`，确认正文及隔离配置。同版本 G4→G3→G4 覆盖回退的三个检查点保留同一工作区 UUID、笔记、附件及离线检索，Windows 默认应用前后记录一致。实际默认应用指派、Explorer 界面冷启动、安装中途错误恢复仍缺证据，Windows 10 本轮跳过。 [注册](EVIDENCE/remaining-scoped/win11-registration.json) · [Explorer 热启动](EVIDENCE/remaining-scoped/win11-warm-explorer.json) · [冷启动与回退](EVIDENCE/remaining-scoped/win11-rollback.jsonl) | `BLOCKED` |

## 夹具保留和运行状态

两份旧失败夹具的 HEAD、`MERGE_HEAD` 和索引 SHA-256 仍与已归档证据一致。S3-02 的双平台通过结论继续绑定此前冻结候选和真实冲突夹具。此前的取消覆盖安装证据绑定 `d63af59`，本轮同版本回退单独绑定当前 `e025abb`。 [旧夹具摘要](EVIDENCE/s3-02-live-retest/old-fixture-after.json) · [历史 Windows 补证](EVIDENCE/windows-supplement/README.md)

采样结束时，隔离候选仍运行，停在旧 Gitee PAT 设置页面。旧凭据槽为空，原 Gitee 凭据与 Windows 默认应用保持。此状态用于等待后续手动凭据操作。 [运行状态](EVIDENCE/remaining-scoped/runtime-state.json)

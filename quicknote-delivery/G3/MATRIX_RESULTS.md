# QuickNote G3 · AI 自测矩阵

基线 `8713d8f`。最低证据来自 [规划包 G3 验收矩阵](../../QuickNote_Planning_Package/ACCEPTANCE_MATRIX.md)。此表记录 Developer 证据，独立 Reviewer 另行判定。

| 项目 | 最低证据 | 开发侧范围 |
| --- | --- | --- |
| A0-01 | Mock 且真实服务 | 两个请求合同、固定模型、Responses `store:false`、返回用量和错误分类已做本地 Mock。两次真实请求成功且用量结算，项目端留存设置待核验。 [真实证据](EVIDENCE/real-service/README.md) |
| A1-01 | 源码且 Windows | 独立 Windows 凭据命名空间覆盖共用 Key、两库启用／第三库关闭、替换及清除。新版设置实测原生选择根与子目录、去重、取消、相对路径保存与重开。 [Windows 界面](EVIDENCE/final/windows-ui.log) |
| A1-02 | Mock 且本地 | 预算单次／每日／每月、并发预留、用量结算、未知费用跨重启与账本容量均有定向验证。三档滑杆可保存，精确值重开无舍入，无效金额不改已保存版本。 [Windows 界面](EVIDENCE/final/windows-ui.log) · [Mock](EVIDENCE/final/windows-mock.log) |
| A1-03 | Mock | 原生选择库外目录及库外联接均被拒绝。保存后的规则阻断排除和同前缀未授权项，停用及外部窗口也不能发起请求。权限变更使未完成请求和未应用结果失效。 [Windows 界面](EVIDENCE/final/windows-ui.log) · [Mock](EVIDENCE/final/windows-mock.log) |
| A2-01 | Windows 且 Mock | 审阅前保留原文件，确认修改与撤回按版本核验，外部变化拒绝旧候选。 |
| A2-02 | 源码且 Mock | 模型只见允许的输入，结构和资源发现可阻断路径、动作、敏感数据和假结果。模型回显现用凭据也会拒绝。 |
| A3-01 | 本地且 Mock | 复用发布门禁，互不重叠的多个修改段可合并，重叠要求手工决策。脚本确认部分批准只写获批 Wiki 页面。 |
| A3-02 | 本地 | 共享基线跨 Git 副本、来源过期、外部手改和 Git 未解冲突由 Wiki 回归覆盖。局部增强保留上次完整发布的来源版本。 |
| A4-01 | 源码、Mock 且本地 | 按本机 UUID 隔离向量与对话。收窄范围时旧索引和相关历史失效，包括模型见过但未引用的来源。实际 ZIP 与 Git 清单排除 AI 私有状态。 |
| A5-01 | Mock 且 Windows | Wiki 优先，有误或证据不足时回原稿；无 Wiki 提供创建和直接原稿两个入口。核验引用路径／版本，虚构引用拒绝。 |
| A6-01 | Windows 且真实服务 | Windows 隔离 Mock 和离线降级独立记录。真实烟测完成，同一合成库停用 AI 后的本地功能复验通过。 [真实证据](EVIDENCE/real-service/README.md) |

真实服务核对步骤与预算保护见 [真实接口取证](REAL_SERVICE_CHECK.md)。历史 G1／G2 证据和本次回归范围见 [交接](HANDOFF.md)。冻结快照的 11 条结论见 [独立最终验收](FINAL_ACCEPTANCE_REPORT.md)。

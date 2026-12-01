# QuickNote G3 · OpenAI 接口验证

基线 `8713d8f`。G2 独立验收结果随 [G2 报告](../G2/STAGE_ACCEPTANCE_REPORT.md)归档。

| 能力 | V1 合同与计价 |
| --- | --- |
| Responses | `POST https://api.openai.com/v1/responses`，固定 `gpt-5.4-mini-2026-03-17`，JSON Schema 严格结构，`store:false`，无工具；输入 $0.75、缓存输入 $0.075、输出 $4.50 每百万 token。 |
| Embeddings | `POST https://api.openai.com/v1/embeddings`，固定 `text-embedding-3-small`，256 维 float；输入 $0.02 每百万 token。 |
| 计量 | 用量以返回的 token 数结算。本机在发出前保守预留，连接中断、超时或取消后无法可靠核实的费用留在未知账目，重启后仍计入相应账期。 |
| 保留 | Responses 明确禁用产品可控的服务端保存。Embeddings 按该端点支持的合同发请求，模型片段不建立远程文件、线程或工具。服务侧滥用监控和保留设置由账号条件决定。 |

接口和单价于 2026-11-22 依据官方资料核对。 [Responses](https://developers.openai.com/api/reference/resources/responses/methods/create) · [结构化输出](https://developers.openai.com/api/docs/guides/structured-outputs) · [Responses 模型](https://developers.openai.com/api/docs/models/gpt-5.4-mini) · [Embeddings 模型](https://developers.openai.com/api/docs/models/text-embedding-3-small) · [服务侧数据控制](https://developers.openai.com/api/docs/guides/your-data)

本机测试通过独立调试环境内的 loopback OpenAI 替身检查请求字段、两种返回体、错误分类、预算和撤销。发布构建使用固定 HTTPS 端点。获授权的 Windows 真实烟测仅发送合成 Markdown，记录 Responses 与 Embeddings 的模型、日期、返回用量和成功状态。Key 通过应用界面写入 Windows Credential Manager，证据省略密钥和正文。 [真实服务证据](EVIDENCE/real-service/README.md)

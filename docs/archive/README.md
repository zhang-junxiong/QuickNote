# 历史材料归档

这里保留早期技术验证、阶段交接、旧计划和开发提示词。它们用于追溯当时的决策与证据，不代表当前版本的功能或验收状态。

| 原仓库位置 | 当前入口 |
| --- | --- |
| `spike/` | [技术验证工程和原始证据](spike/README.md) |
| `quicknote-delivery/` | [G1](quicknote-delivery/G1/HANDOFF.md)、[G2](quicknote-delivery/G2/HANDOFF.md)、[G3](quicknote-delivery/G3/HANDOFF.md)、[G4](quicknote-delivery/G4/HANDOFF.md) |
| `.ai/M2_PLAN.md`、`M3_PLAN.md`、`M4_PLAN.md` | [M2](plans/M2_PLAN.md)、[M3](plans/M3_PLAN.md)、[M4](plans/M4_PLAN.md) |
| `CODEX_PROMPTS.md` | [早期开发提示词](CODEX_PROMPTS.md) |
| `.ai/PROJECT_STATE.md`、`.ai/TASKS.md` | 当前维护入口：[项目状态](../development/PROJECT_STATE.md)、[任务清单](../development/TASKS.md) |

迁移前后逐文件核验 SHA-256，396 个已跟踪文件均保留；随后只调整文档链接与当前使用说明。未删除原始截图、夹具、结果和测试源码，也未搬走或清理未跟踪/忽略的本地构建目录。

旧报告中的绝对路径、日期、提交和原执行命令保留为历史记录。原 `spike/...`、`quicknote-delivery/...` 路径现在对应本目录中的同名路径；不要把旧的本机路径当作当前可运行位置。部分旧日志、安装包或本机证据未收录在 Git 中，引用仅供追溯，不代表可从仓库下载。PoC 以各自子目录为工作目录，其相对脚本和证据关系保持不变，不参与当前产品的 lint 和构建。

当前产品入口在仓库根目录的 [README](../../README.md)，当前开发规则在 [AGENTS.md](../../AGENTS.md)。

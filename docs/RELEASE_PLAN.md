# QuickNote 发布计划

## 1. 里程碑与交付物

| 里程碑 | 范围 | 主要交付 |
|---|---|---|
| M1 工程初始化 | 工程骨架、接口契约、错误 DTO、日志、CodeMirror 挂载 | 可运行开发窗口、类型检查、lint、测试、NSIS 构建 |
| M2 本地笔记核心 | 工作区选择、笔记 CRUD、自动保存、回收站、搜索 | Markdown 文件为权威来源的完整本地读写闭环 |
| M3 编辑器完善 | 行内渲染、表格/图片/代码块 Widget、源码模式 | Typora 式编辑体验与 24 样本回归 |
| M4 快速记录 | 主窗口新建、独立快速窗口、全局快捷键、托盘 | Ctrl+Shift+N 快速记录与多窗口协调 |
| M5 Gitee 同步 | Token 安全存储、预览、Fetch/Push、冲突处理 | 手动双向同步与冲突保护 |
| M6 发布准备 | 回归、安装包、升级/卸载验证、文档 | 可发布 V1.0 |

## 2. 发布门槛

- `docs/TEST_PLAN.md` 中 P0 用例全部通过。
- TypeScript 类型检查、ESLint、Vitest、Rust tests、rustfmt、Clippy、Tauri build 全部通过。
- 无已知数据丢失或静默覆盖问题。
- 安装、升级、卸载不修改或删除用户笔记根目录。
- 至少完成一次两台 Windows 设备的手工同步验证（M5 后）。

## 3. 构建与产物

- 开发：`npm run tauri dev`
- 前端构建：`npm run build` → `dist/`
- 安装包：`npm run tauri build` → `src-tauri/target/release/bundle/nsis/`
- 版本号：`package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json` 必须保持一致。

## 4. 数据保护要求

- 用户笔记根目录与应用程序数据目录分离。
- 应用配置、日志、缓存、恢复草稿不写入笔记仓库。
- 卸载程序不得删除用户笔记根目录。
- 升级不得覆盖用户已有 Markdown 或附件。
- Git 同步禁止 force push、`reset --hard` 与自动选边。

## 5. 回滚策略

- 每个里程碑保持可运行、可测试。
- 发布前保留上一版本安装包与升级验证记录。
- 技术选型或数据结构变更必须先更新文档并获得确认。

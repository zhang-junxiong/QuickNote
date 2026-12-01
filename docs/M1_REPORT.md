# QuickNote M1 工程初始化报告

- 日期：2026-11-20
- 阶段：M1 工程初始化
- 结论：**M1 完成，正式工程可运行、可测试、可构建；等待用户验收后进入 M2。**
- 编辑器选型：CodeMirror 6 已冻结；M1 仅建立适配器与只读挂载，行内渲染属于 M3。
- 未进入 M2，未实现 Gitee 同步，未使用真实 Token，未执行任何破坏性 Git 操作。

## 1. 环境与版本

| 项目 | 版本 |
|---|---|
| Windows | Windows 11 专业版 10.0.26200 x64 |
| Node.js / npm | v24.14.0 / 11.9.0 |
| Rust / Cargo | 1.100.0 stable-msvc |
| Tauri / Tauri CLI | 2.12.7 / 2.12.6 |
| Vue / Vite / TypeScript | 3.5.46 / 8.3.8 / 6.0.3 |
| WebView2 | 157.0.4341.60 |
| Git | 2.56.1.windows.1 |

## 2. 正式工程结构

```text
QuickNote/
├── AGENTS.md
├── README.md
├── CHANGELOG.md
├── package.json
├── package-lock.json
├── tsconfig.json
├── vite.config.ts
├── vitest.config.ts
├── eslint.config.js
├── .prettierrc.json
├── .prettierignore
├── .gitignore
├── index.html
├── .ai/
│   ├── PROJECT_STATE.md
│   └── TASKS.md
├── docs/                     # 原有文档 + IPC_CONTRACT.md + RELEASE_PLAN.md + M1_REPORT.md
├── src/
│   ├── app/                  # 路由
│   ├── components/           # feedback / ui
│   ├── features/
│   │   ├── notes/            # 主窗口、侧栏、笔记列表
│   │   ├── editor/           # CodeMirror adapter、只读预览、编辑器试验
│   │   ├── settings/
│   │   └── quick-capture/    # M4 占位
│   ├── services/             # IPC、配置、工作区、笔记、Git、安全、系统
│   ├── stores/               # app / workspace / toast
│   ├── types/                # 前后端 DTO 与错误码
│   └── styles/               # tokens、base
├── src-tauri/
│   ├── src/
│   │   ├── commands/         # config/workspace/notes/search/security/git/system
│   │   ├── domain/           # dto、error
│   │   ├── services/         # config、workspace、notes、background
│   │   ├── filesystem/       # atomic、paths
│   │   ├── git/              # runner、lock
│   │   ├── security/         # credentials、redact
│   │   ├── windows/
│   │   ├── logging.rs
│   │   ├── state.rs
│   │   ├── lib.rs
│   │   └── main.rs
│   ├── capabilities/default.json
│   ├── icons/
│   ├── Cargo.toml
│   └── tauri.conf.json
├── tests/
│   ├── unit/                 # Vitest
│   └── e2e/                  # CDP 前后端通信冒烟
└── spike/                    # Phase 0 / 0.5 / 0.6 技术验证（保留）
```

调整说明：

- 未创建空的 `src/features/search`、`src/features/sync` 目录，等功能实现时再建，避免空壳。
- `scripts/` 的职责由 `package.json` 的 npm scripts 承担；技术验证脚本保留在 `spike/*/scripts/`。
- 原有 `docs/TECH_SPIKE_REPORT.md`、`docs/TECH_SPIKE_PHASE_05_REPORT.md`、`docs/TECH_SPIKE_PHASE_06_REPORT.md` 未修改。

## 3. 技术依赖清单

### 3.1 前端运行时

| 依赖 | 版本 | 用途 |
|---|---|---|
| `vue` | 3.5.46 | UI |
| `vue-router` | 5.5.1 | 路由（hash 模式） |
| `pinia` | 4.1.0 | 状态管理 |
| `@tauri-apps/api` | 2.12.5 | IPC |
| `codemirror` | 6.0.2 | 编辑器内核入口 |
| `@codemirror/state` | 6.7.6 | EditorState |
| `@codemirror/view` | 6.43.15 | EditorView 与扩展 |
| `@codemirror/commands` | 6.11.1 | 撤销/重做与默认键位 |
| `@codemirror/language` | 6.13.1 | 语法高亮基础 |
| `@codemirror/lang-markdown` | 6.5.2 | Markdown 解析 |
| `@lezer/markdown` | 1.8.1 | Markdown 语法树 |

### 3.2 前端开发依赖

`vite` 8.3.8、`typescript` 6.0.3、`vue-tsc` 3.3.14、`vitest` 5.1.1、`jsdom` 29.1.1、`eslint` 10.15.0、`typescript-eslint` 8.73.0、`eslint-plugin-vue` 10.12.1、`eslint-config-prettier` 10.1.8、`prettier` 3.10.1、`@tauri-apps/cli` 2.12.6、`playwright-core` 1.65.1。

### 3.3 Rust

| 依赖 | 版本 | 用途 |
|---|---|---|
| `tauri` | 2.12.7 | 桌面框架 |
| `tauri-plugin-dialog` | 2.8.4 | 原生目录选择 |
| `tauri-plugin-single-instance` | 2.5.5 | 单实例 |
| `serde` / `serde_json` | 1.0.229 / 1.0.154 | DTO 与配置 |
| `sha2` | 0.10.9 | 笔记 revision |
| `chrono` | 0.4.45 | RFC 3339 时间 |
| `log` | 0.4.35 | 日志门面 |
| `regex` | 1.13.2 | 日志脱敏 |
| `keyring` | 3.6.3 | Windows 凭据管理器 |
| `tempfile`（dev） | 3.27.0 | 测试临时目录 |

依赖版本已通过 `package-lock.json` 与 `Cargo.lock` 锁定。`npm audit` 结果：**0 vulnerabilities**。

## 4. 前端基础设施

- TypeScript strict（含 `noUnusedLocals`、`noUncheckedIndexedAccess`、`noImplicitReturns`）。
- ESLint 10 flat config + Vue + TypeScript ESLint + Prettier，`--max-warnings 0`。
- Pinia 状态：应用主题/侧栏、工作区/笔记、Toast。
- 路由：主窗口、设置、编辑器试验、快速记录占位。
- 统一异步封装：`useAsyncAction` 提供 pending/error/Toast。
- 统一 IPC 封装：`invokeCommand` 把字符串、Error、结构化 DTO 归一化为 `ApiError`。
- 统一错误展示：顶部错误条 + Toast；状态栏显示工作区与保存模式。
- UI 骨架：顶部工具栏、左侧导航、中间笔记列表、右侧只读编辑器、底部状态栏。
- 亮色/暗色/跟随系统主题；主题变更通过 Rust 配置持久化。
- M1 编辑器只读，避免在未实现 revision 保存前产生不可持久化的编辑。
- 编辑器试验页提供可编辑缓冲区与撤销/重做，用于验证 CodeMirror 挂载。

## 5. Rust 后端基础设施

- 模块分层：`commands`、`domain`、`services`、`filesystem`、`git`、`security`、`windows`。
- 统一错误 DTO：`{ code, message, details?, retryable }`；23 个错误码。
- 日志：应用配置目录 `logs/quicknote.log`，写入前脱敏；不写笔记仓库。
- 配置：`%APPDATA%\QuickNote\config.json`，原子写入；`QUICKNOTE_CONFIG_DIR` 可隔离测试。
- 路径安全：拒绝绝对路径、`..`、`.`、盘符、反斜杠、Windows 保留名；canonicalize 后必须位于工作区根目录。
- 原子写入：临时文件 + `flush`/`sync_all` + 原子 rename；失败清理临时文件。
- 工作区扫描：只读，最大 20,000 条目/32 层，跳过隐藏目录、`.git`、`node_modules`、`target`、`dist`、`trash` 与符号链接。
- 笔记读取：只读、UTF-8、≤ 8MB、SHA-256 revision。
- Git：参数数组、固定工作目录、禁用交互提示与 hooks、超时、64KB 输出限长、错误分类；`git_get_status` 只读。
- Git 仓库级互斥锁：非阻塞获取 + RAII 释放（M5 接入同步流程）。
- 凭据：`CredentialStore` 接口 + Windows Credential Manager 实现；命令只返回 `configured`，不返回 Token。
- 后台任务：`run_blocking` 统一调度文件/Git 阻塞任务。
- 窗口：`system_show_main_window` 为 async，避免 Phase 0 中同步 command 创建窗口的死锁。
- 单实例插件最先注册，降低多 WebView2 实例争用用户数据目录的风险。

## 6. 接口契约与错误码

完整契约见 [`docs/IPC_CONTRACT.md`](IPC_CONTRACT.md)。摘要：

- 已实现：配置读写、工作区选择/设置/状态/扫描、笔记列表/读取、凭据状态、Git 只读状态、健康检查、显示主窗口、退出。
- 明确返回 `NOT_IMPLEMENTED`：笔记创建/写入/重命名/移动/回收站、搜索、Gitee 配置与同步、快速窗口、全局快捷键。
- 所有未实现接口都有明确 DTO 与里程碑标记，不返回假成功。

## 7. 测试报告

### 7.1 前端单元测试（Vitest）

命令：`npm run test`  
结果：**2 个测试文件，8 个测试全部通过**。

| 文件 | 覆盖 |
|---|---|
| `tests/unit/ipc.test.ts` | 结构化错误 DTO、未知错误码、字符串/Error、null |
| `tests/unit/editor-state.test.ts` | Markdown 源码往返、语法树解析、只读 facet、撤销历史深度 100 |

### 7.2 Rust 单元测试

命令：`cargo test`  
结果：**26 个测试全部通过**。

覆盖：错误 DTO 序列化、日志/错误脱敏（Bearer、token/password、GitHub Token）、路径穿越与绝对路径、Windows 保留名、写入父目录校验、扩展长度前缀展示、原子写入与临时文件清理、配置 patch 校验、笔记列表/读取/revision、工作区扫描与元数据跳过、Git 版本与临时仓库状态、仓库互斥、凭据内存实现与账号校验。

### 7.3 前后端通信测试（真实 Tauri IPC）

命令：`npm run test:ipc`（需先以 CDP 9226 启动开发窗口）  
结果：**10 / 10 通过**。

| 用例 | 结果 |
|---|---|
| 主窗口渲染 | 通过 |
| 前端封装调用 `system_health_check` | 通过（appVersion 0.1.0、Tauri 2.12.7、Git 可用） |
| 统一错误 DTO | 通过（`NOTE_NOT_FOUND`） |
| `workspace_set_root` | 通过（友好路径，无 `\\?\`） |
| `note_list` | 通过（Inbox/hello.md） |
| `note_read` | 通过（SHA-256 revision） |
| 路径穿越错误 DTO | 通过（`PATH_OUTSIDE_WORKSPACE`） |
| 未实现命令明确报错 | 通过（`NOT_IMPLEMENTED`） |
| 编辑器挂载与只读预览 | 通过 |
| 暗色主题与配置持久化 | 通过（DOM `data-theme=dark`，Rust 配置 `theme=dark`） |

### 7.4 静态检查与构建

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | 通过 |
| `npm run lint` | 通过（0 warnings） |
| `npm run build` | 通过 |
| `cargo fmt --check` | 通过 |
| `cargo clippy --all-targets -- -D warnings` | 通过 |
| `npm run tauri build` | 通过 |

## 8. 构建结果

| 产物 | 路径 | 大小 |
|---|---|---|
| Release EXE | `src-tauri/target/release/quicknote.exe` | 10,809,856 字节（10.31 MiB） |
| NSIS 安装包 | `src-tauri/target/release/bundle/nsis/QuickNote_0.1.0_x64-setup.exe` | 2,702,965 字节（2.58 MiB） |

- 应用标识符：`com.quicknote.desktop`
- 版本：0.1.0
- 安装模式：NSIS `currentUser`
- 前端生产包：`dist/`；CodeMirror 编辑器 chunk 约 526KB（gzip 183KB），已设置 700KB 警告阈值，M3 再评估拆包。

## 9. 截图

| 截图 | 内容 |
|---|---|
| `.screenshots/m1-main.png` | 主窗口：三栏布局、工具栏、状态栏、只读编辑器 |
| `.screenshots/m1-main-dark.png` | 暗色主题 |
| `.screenshots/m1-settings.png` | 设置页：主题、工作区、诊断、关于 |

## 10. M1 未完成事项

1. 笔记新建、保存、自动保存、重命名、移动、回收站（M2）。
2. revision 校验与串行保存队列（已有 revision 计算与原子写入基础）。
3. 崩溃恢复草稿与外部修改冲突处理（M2）。
4. 标题/正文搜索（M2）。
5. 完整 Typora 式行内渲染、表格/图片/代码块 Widget（M3）。
6. 快速记录窗口、全局快捷键、托盘（M4）。
7. Gitee 远端配置、Token 写入、同步预览与执行（M5）。
8. 原生目录选择器的人工/自动化验证（M1 使用 `workspace_set_root` 测试）。
9. 物理中文输入法在正式工程中的回归（Phase 0.6 已验证 CodeMirror 6，正式工程需复测）。
10. 安装/升级/卸载数据保护测试（M6）。
11. CI 平台接入（当前只有本地 `npm run check`）。
12. Git 仓库初始化与基线提交（当前目录不是 Git 仓库，未擅自执行）。

## 11. 已知风险

1. M1 编辑器只读；在 M2 完成 revision 保存前，不开放正式笔记编辑。
2. WebView2 在 CDP 调试会话中出现过崩溃转储（Phase 0.6）；单实例插件已加入，但崩溃监控与自动恢复需后续补强。
3. CodeMirror 生产 chunk 较大；离线、低配设备启动时间需在 M3 测量。
4. 工作区扫描上限可能对超大笔记库截断，需要分页/增量扫描。
5. 当前目录没有 Git 仓库；若直接开始 M2，建议先建立版本控制基线。
6. 主题、字号等配置已可持久化，但设置项仍是最小集。

## 12. M2 开发建议

1. 先 `git init` 并提交 M1 基线（需用户同意）。
2. 实现首次启动工作区向导与目录扫描预览，不自动修改用户目录。
3. 实现原子写入 + revision 校验 + 串行自动保存队列。
4. 实现笔记 CRUD 与安全回收站，删除必须可恢复。
5. 实现外部修改检测与恢复草稿。
6. 在 M2 末尾用物理中文输入法、真实笔记目录和 1MB 文档做回归。
7. 保持 M1 的错误 DTO、路径校验、日志脱敏与 IPC 封装不变，只扩展命令。

## 13. 验收命令

```powershell
npm install
npm run typecheck
npm run lint
npm run test
npm run build

cd src-tauri
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
cd ..

# 开发窗口（另开终端）
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=9226"
$env:QUICKNOTE_CONFIG_DIR = "$env:TEMP\QuickNoteM1Config"
npm run tauri dev
npm run test:ipc

# 安装包
npm run tauri build
```

# QuickNote — Codex 开发文档包

**项目名称：** QuickNote  
**目标平台：** Windows 10 / Windows 11 x64  
**产品定位：** 本地优先、Typora 式编辑、Gitee / GitHub 手动双向同步的轻量 Markdown 笔记软件  
**文档版本：** 1.0  
**状态：** 开发基线 / 待技术验证

## 1. 已确定的产品决策

| 项目 | 决策 |
|---|---|
| 产品名称 | QuickNote |
| 平台 | Windows 桌面 EXE |
| 桌面框架 | Tauri 2 |
| 前端 | Vue 3 + TypeScript + Vite |
| 后端 | Rust |
| 编辑体验 | 默认 Typora 式所见即所得；提供源码模式切换 |
| 本地存储 | 用户自行选择笔记根目录 |
| 笔记格式 | 普通 `.md` 文件；图片作为独立附件 |
| 快速记录 | 主窗口内新建 + 全局快捷键独立小窗口 |
| 快捷键 | 默认 `Ctrl + Shift + N`，允许修改 |
| 云端 | Gitee / GitHub 私有 Git 仓库 |
| 同步 | 手动触发；同步前预览；双向同步 |
| 数据原则 | 本地文件为正文权威来源；同步失败绝不删除本地内容 |

## 2. 文档导航

- `docs/PRD.md`：产品需求与范围
- `docs/ARCHITECTURE.md`：技术架构与模块边界
- `docs/DEVELOPMENT_RULES.md`：开发规范与 Codex 行为约束
- [应用内更新与签名发行包](docs/UPDATES.md)
- [Windows 常用快捷键](docs/SHORTCUTS.md)
- `docs/UI_SPEC.md`：界面与交互规范
- `docs/DATA_MODEL.md`：本地目录、数据模型和文件约定
- `docs/GIT_SYNC_SPEC.md`：Gitee/Git 同步协议与安全策略
- [Gitee 团队子目录同步](docs/TEAM_DIRECTORY_SYNC.md)：绑定、预览、换绑与回退
- `docs/TECH_SPIKE_PLAN.md`：必须先完成的技术验证
- `docs/TEST_PLAN.md`：测试策略与验收标准
- `docs/TASKS.md`：阶段任务清单
- `docs/SECURITY.md`：安全与隐私要求
- `CODEX_PROMPTS.md`：可直接复制给 Codex 的分阶段提示词
- `.ai/PROJECT_STATE.md`：项目状态记录模板

## 3. 给 Codex 的总要求

1. 先阅读全部文档，再检查当前仓库状态。
2. 不要直接一次性生成完整产品。
3. 第一阶段只做技术验证，不进入完整业务开发。
4. 先验证 Tauri 2、Vditor 或备选编辑器、中文输入法、Markdown 序列化、图片粘贴、全局快捷键、托盘和 Git CLI。
5. 每个阶段必须可运行、可测试、可回滚。
6. 不得执行破坏性文件操作；删除、覆盖、重置、清理前必须说明影响并获得明确批准。
7. 不得使用 `git push --force`、`git reset --hard` 或自动覆盖冲突文件。
8. 不得将 Gitee Token 写入源码、配置文件、日志或 Git 仓库。
9. 不得将笔记正文存入 SQLite；正文必须是普通 Markdown 文件。
10. 如果技术验证发现选型不合适，先提交证据和替代方案，不得擅自大规模换栈。

## 4. 推荐启动顺序

1. 将本目录内容复制到 QuickNote 项目根目录。
2. 确认 `AGENTS.md` 已放在项目根目录。
3. 把 `CODEX_PROMPTS.md` 中的“任务 0”发给 Codex。
4. 审阅技术验证报告。
5. 验证通过后，再执行“任务 1：项目初始化”。
6. 后续按 `TASKS.md` 的里程碑推进。

## 5. 正式工程（M1）

技术验证已冻结 CodeMirror 6。正式代码位于仓库根目录，`spike/` 中的 Phase 0 / 0.5 / 0.6 PoC 与报告保留不动。

### 环境要求

- Windows 10/11 x64
- Node.js ≥ 20.19（已验证 24.14）
- npm（已验证 11.9）
- Rust stable-msvc（已验证 1.100）
- WebView2 Runtime
- Git for Windows（M1 只读状态检测需要）

### 安装与启动

```powershell
npm install
npm run tauri dev
```

- 前端开发端口：`1420`
- Tauri 标识符：`com.quicknote.app`
- 应用配置与日志：`%APPDATA%\QuickNote\`（可用 `QUICKNOTE_CONFIG_DIR` 覆盖，测试用）
- 笔记根目录由用户在应用内选择；M1 不创建、不移动、不删除笔记文件

### 质量检查

```powershell
npm run typecheck
npm run lint
npm run test
npm run build

cd src-tauri
cargo fmt --check
cargo clippy -- -D warnings
cargo test
```

### 构建安装包

```powershell
npm run tauri build
```

输出目录：`src-tauri/target/release/bundle/nsis/`，安装界面为简体中文。

可选 Inno Setup 本地构建（不纳入发布，需安装 Inno Setup 6）：

```powershell
npm run tauri build -- --no-bundle
& "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe" src-tauri\installer\QuickNote.iss
```

输出目录：`src-tauri/target/release/bundle/inno/`，安装界面为简体中文。

### 前后端通信冒烟测试

先以 CDP 模式启动应用，再运行脚本：

```powershell
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=9226"
$env:QUICKNOTE_CONFIG_DIR = "$env:TEMP\QuickNoteM1Config"
npm run tauri dev

# 另开终端
npm run test:ipc
```

脚本会验证：Rust 健康信息、统一错误 DTO、工作区扫描/笔记读取、路径穿越拒绝、未实现命令的 `NOT_IMPLEMENTED` 错误，以及编辑器挂载。

### M1 范围

已完成：正式工程骨架、TypeScript strict、ESLint/Prettier、Vitest、Rust 模块结构、统一错误 DTO、日志脱敏、原子写入、路径校验、CodeMirror 6 适配器与只读挂载、UI 骨架、构建与测试。

未实现（返回明确的 `NOT_IMPLEMENTED`）：笔记新建/保存/重命名/移动/回收站、搜索、Gitee 同步、快速记录窗口与全局快捷键。这些分别属于 M2–M5。


# QuickNote Phase 0 技术验证（Spike）

本目录是历史技术验证，不是当前产品代码。当前工程位于仓库根目录的 `src/` 和 `src-tauri/`，见 [架构说明](../../ARCHITECTURE.md)。原源码、锁文件和证据保留；以下命令从仓库根目录进入各独立 PoC 后执行。

## 目录

```text
docs/archive/spike/
├── window-poc/   Tauri 2 + Vue 3 + TypeScript 验证应用（编辑器、保存、图片、窗口、快捷键、托盘、凭据）
├── git-poc/      Git CLI 安全调用、冲突处理、凭据 helper 的 Rust 集成测试
└── artifacts/    测试证据（往返报告、IME 事件日志等）
```

## 运行方式

### 1. 窗口与编辑器 Spike

```powershell
cd docs/archive/spike/window-poc
npm install
npm run tauri dev
```

构建安装包：

```powershell
npm run tauri build
```

产物位于 `docs/archive/spike/window-poc/src-tauri/target/release/bundle/nsis/`。

### 2. Git Spike

需要 Rust stable-msvc 与 VS Build Tools（C++ 桌面开发 + Windows SDK）：

```powershell
cd docs/archive/spike/git-poc
cargo test -- --nocapture
```

所有 Git 测试使用临时目录和本地 bare 远端，不访问真实 Gitee 仓库，不使用真实 Token。

## 页面与验证点对应

| 页面 | 对应 TECH_SPIKE_PLAN | 说明 |
|---|---|---|
| 1 环境与通信 | B | Tauri/Vue 通信、错误 DTO、WebView2 UA |
| 2 编辑器往返 | C | Vditor IR/SV/WYSIWYG、24 个 Markdown 往返样本、100KB/1MB 性能 |
| 3 中文输入法 | C | 人工输入 + composition/input 事件日志，另设原生 contenteditable 对照 |
| 4 图片与附件 | C | 剪贴板图片落盘、相对路径、路径穿越拒绝 |
| 5 保存与冲突 | D | 防抖、串行队列、revision 校验、外部修改、乱序保存对照 |
| 6 快捷键与窗口 | E | 注册/注销/重复注册、快速窗口、托盘、关闭不退出、单实例 |
| 7 凭据存储 | G | Windows Credential Manager 假 Token 读写删 |
| git-poc 测试 | F | init/clone/fetch/merge/冲突/二进制冲突/未跟踪文件/删除传播/超时/锁 |

## 数据隔离

- 运行期测试工作区：`%TEMP%\QuickNoteSpike\run-<时间戳>`。
- 不读取、不写入用户真实笔记目录。
- 凭据测试只使用 `spike-fake-token-0000`，测试结束后删除。
- 证据文件由应用写入 `docs/archive/spike/artifacts/`。

## 已知限制

- 图片在编辑器内的即时渲染未验证（需要为工作区注册资源协议，属于正式开发工作）。
- IME 结论以人工输入为准，自动化事件日志只作为佐证。
- 本目录代码不保证工程质量达到正式产品标准。

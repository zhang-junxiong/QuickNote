# QuickNote Phase 0 技术验证报告

- 日期：2026-11-20
- 验证目录：`spike/`
- 结论：**基础设施验证通过；Vditor 作为最终编辑器内核不通过数据保真门槛，需要你在两种替代路线中做决策后才进入 M1。**
- Phase 0.5 更新（2026-11-20）：Milkdown 24 样本严格一致 11/24（45.8%），CodeMirror 6 为 24/24（100%）且 1MB 载入 207ms。详见 `docs/TECH_SPIKE_PHASE_05_REPORT.md`。
- 本报告只记录实际执行的验证，未执行项在“未验证与限制”中单独列出。

## 1. 结论摘要

| 验证点 | 结果 | 说明 |
|---|---|---|
| Tauri 2 + Vue 3 开发与构建 | 通过 | dev 窗口、release exe、NSIS 安装包均成功 |
| Vditor 渲染与 Typora 式编辑 | 部分通过 | IR/WYSIWYG 可用，但 Markdown 往返有规范化与语义丢失 |
| 中文 IME 输入 | 通过（单输入法、单机） | 真人输入 3 段中文，94 个事件，无丢字/重复，未观察到跳光标 |
| 光标与撤销/重做 | 部分通过 | 撤销/重做可用，但输入后立即 Ctrl+Z 可能被忽略（分组延迟） |
| Markdown 往返 | **不通过（按零丢失标准）** | IR 严格一致 15/24（62.5%），WYSIWYG 14/24（58.3%） |
| 图片粘贴与本地附件 | 通过（落盘部分） | PNG 写入 `assets/images/`，相对路径正确，路径穿越被拒绝 |
| 自动保存与冲突保护 | 通过 | revision 校验、外部修改拒绝、跨窗口拒绝、队列串行均验证 |
| Ctrl+Shift+N 全局快捷键 | 通过 | 从记事本前台触发，快速窗口成功呼出 |
| 快速记录窗口 | 通过 | 中文内容保存到 Inbox，唯一文件名 |
| 系统托盘 | 部分通过 | 托盘图标存在；菜单点击未自动化验证 |
| Git CLI 安全调用与冲突 | 通过 | 12 项集成测试全部通过（本地 bare 远端） |
| Windows 凭据存储 | 通过 | keyring 读写删 + `git credential fill` helper 协议均通过 |
| 100KB / 1MB 文档 | 部分通过 | 100KB 可编辑；1MB 超过 240 秒未完成渲染 |

**最终建议：不要把 Vditor 直接锁定为正式编辑器内核。** Tauri、保存、窗口、Git、凭据等基础设施可以进入 M1；编辑器建议先做一轮小范围替代方案验证（Milkdown/ProseMirror 或 CodeMirror 6 混合方案），用同一套 24 个样本复测。

## 2. 验证环境

| 项目 | 版本 / 值 |
|---|---|
| Windows | Windows 11 专业版 10.0.26200 x64 |
| CPU / 内存 | Intel Core Ultra 7 155H / 31.5 GB |
| Node.js | v24.14.0 |
| npm | 11.9.0 |
| Rust | 1.100.0 stable-x86_64-pc-windows-msvc |
| Cargo | 1.100.0 |
| Tauri CLI / 运行时 | 2.12.6 / 2.12.7 |
| Vue | 3.5.45 |
| Vite | 8.3.8 |
| TypeScript | 6.0.3 |
| Vditor | 4.0.1 |
| WebView2 Runtime | 157.0.4341.60（Chromium 157） |
| VS Build Tools | 2022 17.14.45，MSVC 14.44.35207 |
| Windows SDK | 10.0.26100 |
| Git | 2.56.1.windows.1 |

环境补齐记录：

- 原环境缺少 Rust 与 MSVC C++ 编译器，无法构建 Tauri。
- 经用户批准后安装 VS Build Tools 2022（C++ 桌面开发 + Windows SDK）与 rustup stable-msvc。
- 未使用真实 Gitee 仓库或真实 Token；Git 测试全部使用临时目录与本地 bare 远端。

## 3. 验证步骤与结果

### 3.1 Tauri 2 + Vue 3（对应 TECH_SPIKE_PLAN B）

| 步骤 | 结果 | 证据 |
|---|---|---|
| `npm run tauri dev` 启动窗口 | 通过 | `spike/artifacts/01-environment.png` |
| Rust command 往返与错误 DTO | 通过 | 环境页可调用 `spike_echo`，故意失败返回结构化错误 |
| `npm run tauri build` 生成 NSIS | 通过 | `QuickNoteSpike_0.1.0_x64-setup.exe`，1,764,928 字节 |
| release exe 直接启动 | 通过 | 主窗口可见，`spike/artifacts/18-release.png` |
| 多窗口 | 通过 | 主窗口、快速窗口、第二编辑窗口均可创建/复用 |

**发现的问题：同步 Tauri command 中创建窗口会死锁。** 最初 `window_open_note` 为同步命令，调用后 IPC 不返回、窗口停在 `about:blank`。改为 `async fn` 后恢复。正式开发必须遵循：窗口创建命令使用 async，或显式调度到主线程。

**发现的问题：WebView2 用户数据目录争用。** 在短时间内重复启动多个实例时，出现 `HRESULT(0x800700AA) 请求的资源在使用中`，应用启动即退出。清理残留 WebView2 进程后单实例启动正常。正式产品需要：
- 单实例策略必须在 WebView2 初始化前生效；
- 启动失败时给出可理解提示，而不是静默退出；
- 避免开发/测试期间同时运行多个构建产物。

### 3.2 Vditor 渲染与 Markdown 往返（对应 TECH_SPIKE_PLAN C）

测试方法：24 个 Markdown 样本，在 Vditor 中 `setValue` 后立即 `getValue`，比较原文与回读内容；同时统计标题、列表、表格、代码围栏、链接、图片、引用标记数量。

| 模式 | 完全一致 | 仅尾部空白 | 被改写 | 严格通过率 |
|---|---|---|---|---|
| IR（Typora 式） | 15 / 24 | 0 | 9 | 62.5% |
| SV（源码） | 24 / 24 | 0 | 0 | 100% |
| WYSIWYG | 14 / 24 | 0 | 10 | 58.3% |

**IR 模式差异明细：**

| ID | 用例 | 结果 | 差异 | 判定 |
|---|---|---|---|---|
| F05 | 任务列表 | 改写 | `- [ ]` → `- [ ] `（双空格）；`[x]` → `[X]` | 格式规范化，语义保留 |
| F06 | 引用 | 改写 | `> > ` → `>>`，并多出一行 `>>` | 格式规范化，语义保留 |
| F08 | 表格对齐 | 改写 | `:---:` → `:--:`，单元格补空格对齐 | 格式规范化，语义保留 |
| F10 | 分隔线与硬换行 | 改写 | 行尾两个空格被删除 | **语义损失**：CommonMark 中硬换行变为普通换行 |
| F14 | 缩进代码块 | 改写 | 4 空格缩进代码块变为普通段落 | **语义损失**：代码块丢失 |
| F18 | 引用式链接 | 改写 | `[ref2]: url "标题"` 的标题被删除 | **元数据丢失** |
| F20 | 松散列表 | 改写 | 列表项之间空行被压缩 | 渲染间距变化，语义基本保留 |
| F23 | 列表内含引用/代码 | 改写 | 引用块多一行 `>` | 格式规范化 |
| F24 | 连续空行 | 改写 | 首尾与连续空行被压缩 | 格式规范化 |

**WYSIWYG 额外差异：**

- F14 缩进代码块被转换为围栏代码块（语义保留，写法改变）。
- F19 `~~~python` 被转换为 ```` ```python ````（语义保留，写法改变）。

**结论：** Vditor 的 IR/WYSIWYG 会重写 Markdown 源码，且存在硬换行、缩进代码块、链接标题等真实丢失。这不满足 PRD 中“切换模式内容无损”“对不支持语法尽量保留原文”的要求。SV 模式 100% 一致只说明源码模式可用，不能弥补 IR 的保真问题。

**模式切换限制：** Vditor 4.0.1 没有 `setMode` API，只能销毁重建。内容通过 `getValue`/`setValue` 传递，实测内容保留；但撤销历史在切换时丢失，属于结构性缺陷。

**大文档性能：**

| 样本 | 结果 | 证据 |
|---|---|---|
| 约 100KB | setValue 2097ms，getValue 759ms | `spike/artifacts/perf-drive.json`、`13-perf-100kb.png` |
| 约 1MB | 超过 240 秒未完成，页面无响应 | `spike/artifacts/perf-drive.json` |

100KB 已接近可接受边界；1MB 直接不可用。正式产品若定位“个人长期笔记库”，必须解决大文档策略（分片、延迟渲染或更换内核）。

### 3.3 中文 IME、光标、撤销/重做

**真人输入取证：**

- 操作：用户在 WebView2 中的 Vditor IR 区域使用系统中文输入法输入 3 段文字。
- 结果文本：`牛逼`、`很好`、`我很喜欢`。
- 事件日志：`spike/artifacts/ime-2026-11-20T07-37-59-258Z.json`，共 94 个事件：
  - `compositionstart` 3 次，`compositionend` 3 次，一一配对；
  - `compositionupdate` 22 次，`input` 24 次；
  - 组合期间拼音逐步进入编辑区，候选上屏后替换为中文，光标偏移随文本长度变化；
  - 未发现重复上屏、丢字或残留拼音；
  - 用户未报告跳光标。
- 截图：`spike/artifacts/16-ime-human.png`。

**限制：** 只验证了本机默认中文输入法，未覆盖搜狗、QQ 输入法、双拼、手写、语音输入和不同 DPI/多屏场景。

**撤销/重做：**

- 输入后等待约 1.5 秒，`Ctrl+Z` 可撤销，`Ctrl+Y` 可重做；工具栏撤销按钮同样有效。
- 输入后立刻按 `Ctrl+Z` 曾出现无效果，推断与 Vditor 的撤销分组延迟有关。
- 判定：**部分通过**，需要正式产品在输入法/撤销交互上继续验证，并考虑自定义撤销策略。

### 3.4 图片与附件（对应 TECH_SPIKE_PLAN C）

| 步骤 | 结果 |
|---|---|
| 剪贴板 PNG → `assets/images/` | 通过，生成 160×100、2197 字节的 PNG |
| Markdown 相对路径 | `![](../assets/images/image-1795157827418-30512.png)` |
| 附件列表 | 通过，返回 1 个文件 |
| 路径穿越 `../outside.md` | 拒绝，错误码 `PATH_OUTSIDE_WORKSPACE` |

证据：`spike/artifacts/assets-drive.json`、`07-assets.png`。

**未验证：** 编辑器内图片即时渲染。Vditor 无法直接加载工作区临时目录中的相对路径图片，正式产品需要注册资源协议或自定义协议；本次只验证了“落盘 + 相对路径生成”。

### 3.5 自动保存、乱序与冲突（对应 TECH_SPIKE_PLAN D）

| 场景 | 结果 |
|---|---|
| 600ms 防抖自动保存 | 通过，状态显示 `自动保存 <hash>` |
| 外部设备修改后保存 | 拒绝，`EXTERNAL_MODIFICATION_CONFLICT`，磁盘内容未被覆盖 |
| 重载后内容 | 包含外部追加内容，证明旧编辑器未静默覆盖 |
| 不排队并发保存 | 慢保存成功，快保存被拒绝（`EXTERNAL_MODIFICATION_CONFLICT`），最终磁盘为慢保存内容 |
| 前端串行队列保存 | 两次保存均成功，最终磁盘为最新内容 |
| 主窗口与第二窗口同时改同一文件 | 第二窗口保存成功；主窗口旧 revision 保存被拒绝 |

证据：`spike/artifacts/save-drive.json`、`08-save-conflict.png`、`09-cross-window.png`。

实现要点：Rust 侧对保存加互斥锁，并在锁内重新读取 hash；前端自动保存使用串行 Promise 队列。正式产品必须保留这两个机制。

### 3.6 全局快捷键、快速窗口、托盘（对应 TECH_SPIKE_PLAN E）

| 场景 | 结果 |
|---|---|
| 默认快捷键注册 | 通过（启动时注册 `Ctrl+Shift+N`） |
| 注销 / 查询 / 重新注册 | 通过 |
| 重复注册 | 返回 `SHORTCUT_REGISTER_FAILED: HotKey already registered` |
| 从记事本前台按 Ctrl+Shift+N | 通过，快速窗口弹出并置顶 |
| 快速窗口保存 | 通过，写入 `Inbox/2026-11-20-150348.md`，中文内容正确 |
| 关闭窗口 | 只隐藏，应用不退出 |
| 托盘图标 | 存在（UIAutomation 可见 `QuickNoteSpike - 1 个运行窗口`） |
| 托盘菜单点击 | **未验证**（自动化点击未成功，需要人工确认菜单项行为） |

证据：`system-drive.json`、`10-quick-window.png`、`11-system.png`，以及用户输入后的快速记录文件。

**说明：** 快速窗口的“关闭不退出”和“隐藏后可由快捷键呼出”已验证；“快捷键占用时的真实冲突提示”只验证了同应用重复注册，未模拟其他应用占用。

### 3.7 Git CLI（对应 TECH_SPIKE_PLAN F）

运行 `spike/git-poc` 的 12 项集成测试，全部通过（`cargo test`，本地临时目录 + 本地 bare 远端）：

1. 参数数组与环境硬化（`core.autocrlf=false`、禁用交互提示、禁用 hooks、显式 `safe.directory`）。
2. `status --porcelain=v2` 解析修改/删除。
3. 克隆与 fast-forward。
4. 分叉但无冲突的合并。
5. 文本冲突：停止合并、保留双方、冲突标记存在、`merge --abort` 恢复。
6. 二进制冲突：不作文本合并，`merge --abort` 恢复。
7. 未跟踪文件在拉取后仍保留。
8. 删除传播，Git 历史可查。
9. 检测 `MERGE_HEAD` 等未完成操作。
10. 远端不可达分类为 `GitNetworkError`。
11. 超时终止与 stdout/stderr 64KB 截断。
12. 仓库写锁串行化（最大并发为 1）。

证据：`spike/artifacts/git-test-output.txt`。

**未验证：** 真实 Gitee HTTPS 认证、SSH、Token 失效、网络中断、大仓库、子模块、LFS、长路径/中文路径。正式实现前需要补充。

### 3.8 Windows 凭据存储（对应 TECH_SPIKE_PLAN G）

| 场景 | 结果 |
|---|---|
| keyring 写入/读取/更新/删除假 Token | 通过 |
| UI 写入/读取/删除 | 通过，读取结果遮蔽显示 |
| `git credential fill` + 自定义 helper | 通过，helper 从 Windows 凭据管理器读取并与 Git 协议交互 |
| Token 是否出现在 argv | 测试断言未出现 |
| 删除后 helper 是否返回凭据 | 返回空，未泄漏 |

证据：`git-test-output.txt`、`credential-drive.json`、`12-credential.png`。

正式实现建议：service 固定为应用专属前缀，account 使用仓库标识；Git 调用时覆盖全局 credential helper，使用受控 helper 或 askpass，禁止把 Token 放入命令行参数。

## 4. 发现的问题与影响

| 严重度 | 问题 | 影响 | 建议 |
|---|---|---|---|
| 高 | Vditor IR 往返并非零丢失（硬换行、缩进代码块、链接标题） | 违反 PRD 内容保真要求，用户源码会被改写 | 不锁定 Vditor；验证替代内核或调整产品标准 |
| 高 | 1MB 文档 240 秒未完成 | 大文档不可用 | 验证替代内核的分片/延迟渲染能力 |
| 中 | 输入后立即 Ctrl+Z 可能无效 | 撤销体验不符合预期 | 自定义撤销分组或改用可控编辑器 |
| 中 | 模式切换销毁重建，撤销历史丢失 | 切换源码模式后无法撤销 | 产品需明确提示或更换内核 |
| 中 | 同步 command 创建窗口死锁 | 窗口无法打开 | 正式代码统一使用 async 窗口命令 |
| 中 | WebView2 用户数据目录争用导致启动失败 | 多实例/异常退出后可能无法启动 | 启动前清理锁、强化单实例、友好报错 |
| 中 | 托盘菜单未自动化验证 | 托盘行为结论不完整 | M1 前人工点一次菜单 |
| 低 | 编辑器内图片渲染未验证 | 粘贴后即时预览未知 | 正式实现资源协议后补测 |
| 低 | Git 仅本地 bare 远端验证 | 真实 Gitee 认证/网络未覆盖 | M5 前用假 Token 做一次真实远端测试 |

## 5. 替代方案评估

### 方案 A：继续使用 Vditor + 预处理/后处理

- 在载入时把行尾双空格转换为 `<br>`、把缩进代码块转换为围栏代码块。
- 代价：仍然会改写用户源码；引用式链接标题、表格对齐、列表紧凑度仍会变化。
- 结论：可以作为“接受规范化”的产品路线，但不满足当前 PRD 的保真要求。

### 方案 B：Milkdown / ProseMirror

- 优点：schema 与序列化器可控，可针对硬换行、缩进代码、链接标题配置保留策略；撤销栈由 ProseMirror 管理，行为更可控。
- 风险：需要验证中文 IME、表格、代码块、1MB 性能，以及 Markdown 序列化是否仍会规范化。
- 建议：作为首选替代路线做一次同口径 PoC（同一 24 样本 + 真人 IME + 1MB）。

### 方案 C：CodeMirror 6 + 实时预览（混合方案）

- 优点：源码是唯一事实来源，往返零丢失；可按 Typora 思路做行内渲染（标题、强调、图片、表格预览）。
- 代价：实现工作量大于直接嵌入现成 WYSIWYG，需要自行处理图片、表格和滚动同步。
- 适用：如果“数据保真”优先级高于“完全所见即所得”，这是最稳妥路线。

### 方案 D：源码模式为主，WYSIWYG 作为可选预览

- 优点：最快落地，数据安全最好。
- 代价：与“默认 Typora 式所见即所得”的产品定位有偏差。

## 6. 最终推荐

> 注：本节为 Phase 0 当时的建议。Phase 0.5 已完成（见第 11 节），Vditor 已被排除，Milkdown 未通过保真门槛，CodeMirror 6 成为下一阶段主候选。

1. **不将 Vditor 4.0.1 作为最终编辑器内核。**
2. 先做一次小范围替代验证：Milkdown/ProseMirror 与 CodeMirror 6 混合方案二选一，使用同一套 24 个样本、真人 IME、100KB/1MB 测试。
3. Tauri 基础设施、文件保存、冲突保护、快捷键、托盘、Git、凭据方案可以作为 M1 的稳定基础。
4. 在编辑器决策完成前，不进入 M1 的编辑器集成和 M3 阶段。

## 7. 是否允许进入 M1

**有条件允许：**

- 允许进入 M1 的非编辑器部分：工程骨架、命令契约、错误类型、日志脱敏、文件系统与自动保存、Git/凭据基础设施。
- 不允许在编辑器选型未确认前进入 M3（编辑器完善），也不允许把 Vditor 直接写入正式依赖。

## 8. 未验证与限制

- 真实 Gitee 仓库、真实 Token、HTTPS/SSH 认证、网络中断、Token 失效。
- 搜狗/QQ 等第三方输入法、双拼、手写、语音输入。
- 高 DPI（125%/150%/200%）、多显示器、不同 Windows 版本。
- 托盘菜单点击与退出行为。
- 编辑器内图片渲染、附件拖放。
- 长路径（>260 字符）、中文路径、符号链接、只读目录。
- 双实例同时启动的最终行为（单实例插件存在，但未做严格双开测试）。
- 安装/升级/卸载对用户笔记目录的影响。

## 9. 证据索引

| 文件 | 内容 |
|---|---|
| `spike/artifacts/editor-drive.json` | 三模式往返汇总 |
| `spike/artifacts/roundtrip-ir-*.md/.json` | IR 模式 24 样本详细差异与回读内容 |
| `spike/artifacts/roundtrip-wysiwyg-*.md/.json` | WYSIWYG 模式详细差异 |
| `spike/artifacts/roundtrip-sv-*.md/.json` | 源码模式 100% 一致证据 |
| `spike/artifacts/perf-drive.json` | 100KB/1MB 性能结果 |
| `spike/artifacts/ime-2026-11-20T07-37-59-258Z.json` | 真人中文输入事件日志（94 事件） |
| `spike/artifacts/16-ime-human.png` | 中文输入后的界面截图 |
| `spike/artifacts/save-drive.json` | 自动保存、外部修改、乱序与跨窗口冲突 |
| `spike/artifacts/system-drive.json` | 快捷键注册与快速窗口 |
| `spike/artifacts/assets-drive.json` | 剪贴板图片与路径穿越 |
| `spike/artifacts/credential-drive.json` | 凭据 UI 读写删 |
| `spike/artifacts/git-test-output.txt` | Git 12 项 + 凭据 3 项测试输出 |
| `spike/artifacts/undo-drive.json` | 撤销/重做探测 |
| `spike/artifacts/18-release.png` | release 版主窗口截图 |
| `spike/artifacts/*.png` | 各阶段界面截图 |

## 10. 下一步建议

1. 你先决定编辑器路线：
   - A：接受 Vditor 的规范化行为，继续 M1；
   - B：先验证 Milkdown/ProseMirror；
   - C：先验证 CodeMirror 6 混合方案。
2. 若选择 B/C，再补一轮同口径 PoC，不直接进入正式开发。
3. 若选择 A，需要在文档中明确“编辑后源码会被规范化”的产品限制，并增加硬换行/缩进代码的预处理。
4. 无论哪条路线，正式开发前都需要补测：真实 Gitee 认证、托盘菜单、第三方输入法、高 DPI、长路径。

## 11. Phase 0.5 更新（2026-11-20）

Phase 0.5 已按同一套 24 个样本完成 Milkdown 与 CodeMirror 6 的专项验证，完整数据、逐项差异、IME 日志、性能与开发成本见：

- `docs/TECH_SPIKE_PHASE_05_REPORT.md`
- `spike/milkdown-poc/artifacts/`
- `spike/codemirror-poc/artifacts/`

结果摘要：

| 指标 | Milkdown 7.23 | CodeMirror 6 |
|---|---|---|
| 24 样本严格一致 | 11 / 24（45.8%） | **24 / 24（100%）** |
| 硬换行 / 缩进代码 / 引用式链接 | 被改写 | 原样保留 |
| 转义反斜杠 | **源码转义被改写** | 原样保留 |
| 中文 IME | 49 事件，无丢字 | 74 事件，无丢字 |
| 撤销/重做 | 可用；源码切换丢历史 | 可用；渲染开关保留历史 |
| 100KB set / get | 632ms / 101ms | **59ms / 0ms** |
| 1MB set / get | 14046ms / 2249ms | **207ms / 4ms** |
| 行内渲染是否改源码 | 不适用 | **不改，9 个样本验证通过** |

更新后的判断：

1. **Vditor 排除。**
2. **Milkdown 不作为首选**：其 remark 解析/序列化会改写源码，且存在转义反斜杠丢失等真实数据风险。
3. **CodeMirror 6 + 行内渲染为下一阶段主候选**，但尚未确定为正式内核；仍需补齐表格、图片 Widget、代码高亮、光标原子性和高 DPI 验证。
4. M1 的非编辑器基础设施可以继续；M3 编辑器集成仍暂停，等待你对 Phase 0.5 报告的审核。

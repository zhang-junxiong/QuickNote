# QuickNote Phase 0.5 · Markdown 编辑器专项验证报告

- 日期：2026-11-20
- 验证目录：`spike/milkdown-poc/`、`spike/codemirror-poc/`
- 结论：**CodeMirror 6 混合方案在数据保真、性能、撤销历史三个硬指标上全面胜出；Milkdown 仍有明显的 Markdown 源码改写与结构差异。最终内核本次不确定，建议进入 CodeMirror 6 的 UX 深化验证。**
- 本次未进入 M1，也未把任一方案写入正式依赖。

## 1. 结论摘要

| 指标 | Milkdown 7.23 | CodeMirror 6 | Phase 0 Vditor 基线 |
|---|---|---|---|
| 24 样本严格一致 | 11 / 24（45.8%） | **24 / 24（100%）** | 15 / 24（62.5%，IR） |
| 硬换行 | 改写为行尾 `\`（语义保留，源码改变） | 原样保留 | 丢失 |
| 缩进代码块 | 转为围栏代码块（源码改变） | 原样保留 | IR 丢失 |
| 引用式链接 | 转为行内链接，定义被删除 | 原样保留 | 标题丢失 |
| 表格对齐 | 分隔符与单元格重写 | 原样保留 | 分隔符重写 |
| 连续空行 | 首尾空行被压缩 | 原样保留 | 压缩 |
| 任务列表 | `-` → `*` | 原样保留 | 空格/大小写改写 |
| 嵌套引用 | 保留 | 原样保留 | 标记改写 |
| 中文 IME | 49 事件，2 组组合，无丢字 | 74 事件，3 组组合，无丢字 | 94 事件，通过 |
| 撤销/重做 | 可用；源码切换后历史丢失 | 可用；渲染开关不丢历史 | 可用但有分组延迟 |
| 100KB 载入/读取 | 632ms / 101ms | **59ms / 0ms** | 2097ms / 759ms |
| 1MB 载入/读取 | 14046ms / 2249ms | **207ms / 4ms** | 超过 240 秒未完成 |
| 行内渲染改源码 | 不适用（本身是 WYSIWYG） | **不改，已验证 9 个样本** | 会改写 |

**推荐：以 CodeMirror 6 + 行内渲染作为下一阶段主候选，但需补齐 Typora 级表格、图片、代码块交互后再定内核。Milkdown 仅在“接受源码规范化”的前提下可考虑。**

## 2. 环境与版本

| 项目 | 版本 |
|---|---|
| Windows | Windows 11 专业版 10.0.26200 x64 |
| Node.js / npm | v24.14.0 / 11.9.0 |
| Rust | 1.100.0 stable-msvc |
| Tauri | 2.12.7（CLI 2.12.6） |
| Vue / Vite / TypeScript | 3.5.45 / 8.3.8 / 6.0.3 |
| Milkdown | 7.23.0（`@milkdown/kit`） |
| CodeMirror | 6.0.2（`codemirror`、`@codemirror/lang-markdown`、`@lezer/markdown` 1.8.1） |
| WebView2 | 157.0.4341.60 |
| 测试方式 | Tauri dev + WebView2 CDP + Playwright 驱动；真人中文输入 |

两个 PoC 使用独立目录、独立 `package.json`、独立 Tauri identifier、独立 WebView2 用户数据目录与独立测试工作区：

- Milkdown：`com.quicknote.milkdownspike`，工作区 `%TEMP%\QuickNotePhase05\milkdown\`
- CodeMirror：`com.quicknote.cmspike`，工作区 `%TEMP%\QuickNotePhase05\codemirror\`

原有 `spike/window-poc`、`spike/git-poc`、`spike/artifacts` 未修改。

## 3. 24 个样本逐项结果

测试方法：

- Milkdown：`replaceAll(markdown, true)` 解析为 ProseMirror 文档，再 `getMarkdown()` 序列化。
- CodeMirror：`setDoc(markdown)` 后直接 `state.doc.toString()`，中间不做任何序列化。

### 3.1 Milkdown（11 / 24 一致）

| ID | 用例 | 结果 | 具体差异 | 判定 |
|---|---|---|---|---|
| F01 | 标题层级 | 一致 | — | 通过 |
| F02 | 强调与删除线 | 一致 | — | 通过 |
| F03 | 无序列表（嵌套） | 改写 | `-` → `*` | 格式规范化 |
| F04 | 有序列表 | 一致 | — | 通过 |
| F05 | 任务列表 | 改写 | `- [ ]` → `* [ ]` | 格式规范化 |
| F06 | 引用（含嵌套） | 一致 | — | 通过 |
| F07 | 代码块与语言标记 | 一致 | — | 通过 |
| F08 | 表格（对齐） | 改写 | `\| :--- \| ---: \| :---: \|` → `\| :- \| -: \| :-: \|`，单元格补空格 | 显示对齐保留，源码改变 |
| F09 | 链接与图片 | 改写 | URL 中的括号被转义为 `\(b\)` | **可能改变链接语义** |
| F10 | 分隔线与硬换行 | 改写 | 行尾双空格 → 行尾 `\` | 硬换行语义保留，源码改变 |
| F11 | 中文混排 | 一致 | — | 通过 |
| F12 | 转义字符 | 改写 | `C:\\Users\\name` → `C:\Users\name` | 源码转义被改写（渲染结果通常一致，但源码改变） |
| F13 | Setext 标题 | 改写 | Setext → ATX `#` | 语义保留，写法改变 |
| F14 | 缩进代码块 | 改写 | 4 空格缩进代码 → 围栏代码块 | 语义保留，写法改变 |
| F15 | HTML 块 | 一致 | — | 通过 |
| F16 | 脚注 | 一致 | — | 通过 |
| F17 | 数学公式 | 一致 | — | 通过 |
| F18 | 引用式链接 | 改写 | 引用式链接转行内链接，`[ref]:` 定义被删除 | 语义保留，结构丢失 |
| F19 | 波浪线代码围栏 | 改写 | `~~~` → ```` ``` ```` | 语义保留，写法改变 |
| F20 | 松散列表 | 改写 | `-` → `*`，空行结构基本保留 | 格式规范化 |
| F21 | 图片与链接混合 | 一致 | — | 通过 |
| F22 | 无语言代码围栏 | 一致 | — | 通过 |
| F23 | 列表内含代码与引用 | 改写 | `-` → `*` | 格式规范化 |
| F24 | 连续空行与首尾空白 | 改写 | 首尾空行被压缩 | 格式规范化 |

**Milkdown 结论：** 作为 WYSIWYG 编辑器可用，但其 remark 解析/序列化链路会重写源码。**反斜杠转义被改写（F12）会改变源码**；链接括号转义（F09）有破坏 URL 的风险；引用式链接、Setext、缩进代码、围栏风格都会被改写。若产品要求“源码保真”，Milkdown 不合格。

### 3.2 CodeMirror 6（24 / 24 一致）

| ID | 用例 | 结果 |
|---|---|---|
| F01–F24 | 全部 24 个样本 | **完全一致** |

**源码完整性专项：**

- 选取 F02、F05、F07、F08、F10、F14、F18、F20、F24 共 9 个高风险样本。
- 在“行内渲染开启 → 关闭 → 再开启”以及光标移动后比较 `doc.toString()`。
- 结果：9/9 长度与内容完全一致；页面显示“通过：行内渲染开关、光标移动、重新渲染均未改变源码”。
- 行内渲染实现了标题字号、粗体/斜体/删除线、行内代码、链接、引用、代码块、表格样式，并在光标离开节点时隐藏强调/行内代码/删除线标记，接近 Typora 的“标记淡出”体验；**底层字符一个都没有改**。

## 4. 重点语法专项对比

| 语法 | Milkdown | CodeMirror 6 | 产品影响 |
|---|---|---|---|
| 硬换行（行尾双空格） | 改写为 `\`，语义保留 | 原样 | Milkdown 会让用户源码出现不熟悉的 `\` |
| 缩进代码块 | 转围栏代码块 | 原样 | Milkdown 会让历史文档产生大 diff |
| 引用式链接及标题 | 转行内链接，定义删除 | 原样 | Milkdown 丢失引用结构 |
| 表格对齐 | 分隔符/单元格重写 | 原样 | Milkdown 每次保存都可能产生 diff |
| 连续空行 | 首尾压缩 | 原样 | Milkdown 改变文档版式 |
| 任务列表 | `-`→`*` | 原样 | Milkdown 改变列表标记 |
| 嵌套引用 | 保留 | 原样 | 两者均可 |
| 反斜杠转义 | **丢失** | 原样 | Milkdown 有真实数据损坏 |
| 链接括号 | 被转义 | 原样 | Milkdown 可能改变 URL |

## 5. 中文 IME、光标、撤销/重做

### 5.1 真人 IME 输入

| 项目 | Milkdown | CodeMirror 6 |
|---|---|---|
| 事件总数 | 49 | 74 |
| compositionstart / end | 2 / 2 | 3 / 3 |
| compositionupdate | 11 | 16 |
| input | 11 | 16 |
| 最终文本 | 正确追加中文句子 | 正确追加中文句子 |
| 丢字/重复 | 未发现 | 未发现 |
| 光标偏移 | 组合期间随拼音增长，上屏后回退，符合预期 | 同上 |

输入内容（两套一致）：`你好这是一个中文输入法测试，包含标点，以及 English mixed 和数字 123。`

说明：`compositionend` 的 `data` 在 WebView2 中有时为空字符串，但最终上屏文本正确；不能仅凭该字段判断失败。

### 5.2 撤销/重做

| 项目 | Milkdown | CodeMirror 6 |
|---|---|---|
| Ctrl+Z | 通过（输入后撤销成功） | 通过 |
| Ctrl+Y | 通过 | 通过 |
| 模式切换后历史 | **丢失**：源码区写回使用 `replaceAll` 重建 EditorState | 保留：渲染开关使用 Compartment reconfigure，不重建文档 |
| 证据 | `milkdown-undo.json` | `cm-undo.json` |

Milkdown 源码切换专项实测：在 WYSIWYG 输入 `PRE-SWITCH-123` → 读取源码（包含该文本）→ 源码写回 → Ctrl+Z，文本仍保留 `PRE-SWITCH-123`，证明切换前的编辑历史无法撤销。

### 5.3 光标

两套编辑器均能正常输入、移动和撤销；IME 日志中的 caret 偏移变化符合预期。本次未做逐键 Home/End/跨行断言的自动化测试，列为未验证项。

## 6. 图片粘贴与相对路径

| 项目 | Milkdown | CodeMirror 6 |
|---|---|---|
| 剪贴板 PNG 落盘 | 通过 | 通过 |
| 相对路径 | `assets/images/image-*.png` | 同左 |
| Markdown 插入 | `![](../assets/images/...)`，追加到文末 | 同左，插入光标处 |
| 附件列表 | 通过 | 通过 |
| 编辑器内实际显示 | 本次未验证（相对路径需要资源协议） | 本次未实现图片 Widget，未验证 |

说明：Milkdown 的 PoC 使用 `replaceAll` 追加图片，会重建编辑状态；正式实现应使用 ProseMirror 命令在光标处插入。CodeMirror 使用 `replaceSelection` 插入，光标位置正确。

## 7. 性能

| 样本 | Milkdown set / get | CodeMirror set / get | 渲染开关（CM） |
|---|---|---|---|
| 100KB（约 62K 字符） | 632ms / 101ms | **59ms / 0ms** | 32ms |
| 1MB（约 638K 字符） | 14046ms / 2249ms | **207ms / 4ms** | 32ms |

结论：

- Milkdown 比 Vditor 好（Vditor 1MB 超过 240 秒未完成），但 1MB 仍需 14 秒解析，作为交互式编辑器不可接受。
- CodeMirror 6 在 1MB 下仍保持 207ms 载入和毫秒级读取，行内渲染开销约 32ms，满足大文档要求。

## 8. 模式切换与编辑历史

| 项目 | Milkdown | CodeMirror 6 |
|---|---|---|
| 默认模式 | WYSIWYG（ProseMirror） | 源码 + 行内渲染 |
| 源码模式 | 序列化到 textarea，写回时重建 EditorState | 源码始终是唯一数据源，无需切换 |
| 切换丢内容 | 不丢文本 | 不丢 |
| 切换丢历史 | **丢** | **不丢**（渲染开关） |
| 序列化边界 | 有，每次 WYSIWYG → 源码 → WYSIWYG 都会重新解析/序列化 | 无 |
| 产品风险 | 高：历史文档会被规范化 | 低：源码零改动 |

## 9. 开发成本与维护难度

| 维度 | Milkdown | CodeMirror 6 |
|---|---|---|
| 前端产物 | 551 KB JS（175 KB gzip）+ 5.2 KB CSS | 697 KB JS（242 KB gzip）+ 3.9 KB CSS |
| 依赖面 | `@milkdown/kit` 元包（core/preset/plugin/prose 多个子包） | `codemirror`、`@codemirror/lang-markdown`、`@lezer/markdown` 等 |
| PoC 源码量 | 约 900 行（含复用的 fixtures/analyzer） | 约 1076 行（含行内渲染约 110 行） |
| 数据层维护 | 需改 remark/schema 才能保真，难度高 | 无序列化层，数据层几乎零维护 |
| UI 层工作量 | 自带 WYSIWYG，交互成本低 | 需自行实现表格/图片/代码块/光标原子性，UI 成本高 |
| 升级风险 | Milkdown/ProseMirror/remark 版本联动 | CodeMirror 6 模块稳定，升级面较小 |
| 适合场景 | 接受源码规范化的 WYSIWYG 产品 | 源码保真优先的 Typora 式混合编辑器 |

## 10. 最终推荐

1. **本次不将任一方案确定为正式内核**，等待你审核。
2. **下一阶段主候选：CodeMirror 6 + 行内渲染。** 理由是数据保真 24/24、1MB 207ms、撤销历史跨渲染开关保留。
3. CodeMirror 6 进入下一步前必须补齐 UX 验证：
   - 表格编辑（单元格导航、对齐、增删行列）
   - 图片 Widget 与本地资源协议
   - 代码块语言选择与高亮
   - 标记隐藏后的光标移动/选区/IME 边界
   - 大文档滚动与输入延迟（人工）
4. **Milkdown 不作为首选。** 只有当你明确接受“保存时源码会被规范化”，并能接受反斜杠转义丢失、引用式链接被展开、表格重排时，才考虑它。
5. Tauri、保存与冲突、快捷键、Git、凭据等基础设施不受本次结论影响，可在 M1 继续。

## 11. 未验证与限制

- 仅验证本机默认中文输入法；未覆盖搜狗、QQ 输入法、双拼、手写、语音。
- 未做逐键光标断言、Home/End/跨行、多屏高 DPI。
- 未实现 CodeMirror 的表格/图片 Widget、代码高亮、滚动同步。
- 未验证编辑器内图片实际渲染（需要资源协议）。
- 未验证 10 万行以上极端文档、撤销栈内存占用、长时间编辑内存增长。
- 未验证真实 Gitee 同步与正式多窗口保存（Phase 0 已验证基础设施，本次未重复）。
- 两套 PoC 均为验证代码，不是正式工程质量。

## 12. 证据索引

### Milkdown

| 文件 | 内容 |
|---|---|
| `spike/milkdown-poc/artifacts/milkdown-roundtrip-*.md/.json` | 24 样本逐项差异与回读内容 |
| `spike/milkdown-poc/artifacts/milkdown-drive.json` | 往返、源码、图片汇总 |
| `spike/milkdown-poc/artifacts/milkdown-ime-*.json` | 真人 IME 事件日志（49 事件） |
| `spike/milkdown-poc/artifacts/milkdown-undo.json` | 撤销/重做与源码切换历史 |
| `spike/milkdown-poc/artifacts/milkdown-perf.json` | 100KB/1MB 性能 |
| `spike/milkdown-poc/artifacts/01-*.png` ~ `07-*.png` | 界面与结果截图 |

### CodeMirror

| 文件 | 内容 |
|---|---|
| `spike/codemirror-poc/artifacts/cm-roundtrip-*.md/.json` | 24 样本 100% 一致与渲染完整性 |
| `spike/codemirror-poc/artifacts/cm-drive.json` | 往返、渲染开关、图片汇总 |
| `spike/codemirror-poc/artifacts/cm-ime-*.json` | 真人 IME 事件日志（74 事件） |
| `spike/codemirror-poc/artifacts/cm-undo.json` | 撤销/重做与渲染开关历史 |
| `spike/codemirror-poc/artifacts/cm-perf.json` | 100KB/1MB 性能 |
| `spike/codemirror-poc/artifacts/01-*.png` ~ `07-*.png`、`02b-cm-marker-hide.png` | 界面、行内渲染与标记隐藏截图 |

### Phase 0 对照

`spike/artifacts/roundtrip-*.md`、`spike/artifacts/perf-drive.json`、`docs/TECH_SPIKE_REPORT.md`。

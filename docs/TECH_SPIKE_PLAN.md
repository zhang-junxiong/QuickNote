# QuickNote 技术验证计划（Phase 0）

## 1. 目的

在正式开发前，用最小 PoC 验证关键技术风险。此阶段不开发完整产品、不建立完整业务模块、不连接真实私人 Gitee 仓库、不存储真实 Token。

## 2. 验证范围

### A. 环境检查
记录：
- Windows 版本与架构
- Node.js 版本
- pnpm/npm 版本
- Rust/Cargo 版本
- WebView2 Runtime 状态
- Git 版本
- 可用磁盘空间

不得擅自升级/卸载用户环境中的工具。缺失时提供安装建议，获得同意后再操作。

### B. Tauri 2 + Vue 3
- 创建最小应用。
- 能启动开发窗口。
- 能构建 Windows 测试包。
- Rust command 与 Vue 正常通信。
- 多窗口基础能力可用。

### C. Markdown 编辑器候选
优先验证 Vditor：
- Tauri WebView2 中渲染。
- WYSIWYG 模式可用。
- 中文 IME 组合输入。
- 光标在行内编辑稳定。
- 撤销/重做。
- 列表、表格、代码块、链接、图片。
- WYSIWYG → Markdown → WYSIWYG 往返。
- 未支持语法是否被破坏。
- 100KB、1MB 文档编辑表现。
- 图片粘贴到本地目录并生成相对路径。
- 切换窗口/焦点后输入状态正常。

若 Vditor 不满足关键要求，再验证 Milkdown/ProseMirror。不要同时把多个编辑器集成进主项目。

### D. 自动保存 PoC
- 编辑变更触发 debounce。
- 快速连续输入时不会乱序覆盖。
- 人工模拟慢磁盘写入。
- 写入中关闭窗口时 flush。
- 保存失败保留编辑器内容。
- 外部修改时检测 hash 变化。
- 恢复草稿与磁盘版本比较。

### E. 全局快捷键和窗口
- 注册 `Ctrl+Shift+N`。
- 已占用时正确报错。
- 注销后可重新注册。
- 托盘运行时可呼出快速窗口。
- 快速窗口独立于主窗口。
- 快速窗口关闭不导致应用退出。
- 主窗口和快速窗口重复呼出时行为一致。
- 多次按快捷键不会创建无限重复窗口。
- 快捷键设置变更后正确注销旧快捷键。

### F. Git CLI
使用本地临时测试仓库，不使用用户真实笔记目录：
- init
- add/commit
- clone
- fetch
- push/pull（可用本地 bare remote 模拟）
- fast-forward
- diverged branches
- text conflict
- binary conflict
- untracked files
- permission/network-like error simulation
- cancel/timeout

验证所有命令以参数数组执行，且不需要拼接 shell 字符串。

### G. 凭据存储
- 评估 Windows Credential Manager。
- 验证存储/读取/更新/删除凭据。
- 日志不泄漏凭据。
- 不通过命令行参数暴露 Token。
- 只使用假测试凭据。

## 3. 验证报告模板

报告必须包括：
1. 验证环境和版本。
2. 每项验证步骤。
3. 实际结果与截图/日志位置。
4. 通过/失败/部分通过。
5. 发现的问题。
6. 影响范围。
7. 替代方案。
8. 最终推荐。
9. 是否允许进入 M1。
10. 未解决风险。

## 4. 通过门槛

只有以下项目全部通过或有经用户批准的替代方案，才进入正式开发：
- Tauri 2 构建可行。
- 编辑器中文输入和光标稳定。
- Markdown 往返不破坏核心语法。
- 图片粘贴可保存为本地资源。
- 快速窗口和全局快捷键可用。
- Git 安全调用可用。
- 多窗口写入不会静默覆盖。
- 凭据存储有可靠方案。

## 5. 阶段输出

- `spike/README.md`
- `spike/editor-poc/`
- `spike/git-poc/`
- `spike/window-poc/`
- `docs/TECH_SPIKE_REPORT.md`

PoC 可以在技术验证后保留或删除，但删除前先确认没有用户代码混入。

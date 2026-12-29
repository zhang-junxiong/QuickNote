# QuickNote Windows x64 免安装版

将完整 ZIP 解压到新的本地目录，运行 `quicknote.exe`。在程序中选择自己的笔记文件夹。Windows 10 / 11 x64 需要 Microsoft Edge WebView2 Runtime。没有 WebView2 时请先通过系统或组织的软件源安装。无需配置云端账号，基础写作、搜索和随包的中英文 OCR 可离线使用。

## 程序与资料放在哪里

- 请保留程序旁的 `quicknote-cli.exe`、`ocr`、`skills` 和许可文件。只移动主程序会导致部分功能不可用。命令行操作见 [CLI.md](CLI.md)。使用时先在「工具 → 命令行授权」中选定目录。
- 程序免安装。笔记保存到你指定的目录。免安装版配置、缓存与草稿使用本机 `%LOCALAPPDATA%\QuickNote-Portable`。WebView2 配置使用独立应用标识，凭据使用独立的 Windows 凭据名称。原安装版的配置和密钥不自动迁入。
- 若要用原有 Obsidian 资料，建议在「工具 → 导入 Obsidian 库」里预检并创建副本。试用时先用独立文件夹，不要同时用两个版本编辑或同步同一笔记库。两个版本同时启动还可能争用全局快捷键。
- 文件关联和签名在线升级由安装版提供。免安装版请手动更新，退出应用，核对新 ZIP 的 SHA-256，再解压到另一个空目录。不要将应用目录当作笔记库。换电脑时请另行迁移笔记、附件和需要保留的备份，先处理恢复草稿。
- 删除程序目录不会清除本机配置。不要把含笔记、配置、草稿或凭据的文件夹二次打包发给他人。

[QuickNote 源码与使用说明](https://github.com/zhang-junxiong/QuickNote) · [正式发行页](https://github.com/zhang-junxiong/QuickNote-Releases/releases/latest)

# QuickNote 应用内更新

在主窗口「设置 → 更新与关于」点击「检查更新」。发现新版本时，页面显示版本和更新说明。用户确认后，QuickNote 下载 Windows x64 NSIS 安装包、验证更新签名及签名绑定的版本，再协调主窗口、快记与外部文档窗口保存。全部窗口确认可退出后，启动安装器。

普通本地构建保留这个入口，页面显示「未配置更新渠道」。启用更新的发行包需内置维护者的公钥和固定 HTTPS 清单地址。用户首次从现有版本迁移时，需要手动安装一次启用了更新渠道的版本。后续构建保持同一签名公钥和清单地址，版本号递增。

## 本地制作签名发行包

1. 维护者在本机安全目录保存更新签名密钥，备份私钥和密码。首次可用 Tauri 签名工具生成。公钥可以随客户端分发。
2. 启动本地构建会话，为 Tauri 注入私钥的文件路径和密码。使用工具或安全存储向当前进程提供密码。
3. 默认频道使用公开的 [QuickNote-Releases](https://github.com/zhang-junxiong/QuickNote-Releases)，发行标签采用 `v<version>`。[源码仓库](https://github.com/zhang-junxiong/QuickNote) 与安装包分开维护。使用其他试验频道时，可用 `-ManifestUrl` 和 `-AssetBaseUrl` 指定无需登录的 HTTPS 地址。
4. 从仓库根目录在 Windows x64 上运行构建脚本。

```powershell
pwsh -NoProfile -File ./scripts/build-update.ps1 -Version 0.1.1 `
  -PublicKeyFile C:/path/to/quicknote.key.pub
```

在发行机器上，可用 `-ProtectedPrivateKeyFile` 指定 Windows 当前用户保护的 `quicknote-updater.key.dpapi`，并用 `-PublicKeyFile` 传入同目录的 `quicknote-updater.key.pub`。密钥目录为 `%LOCALAPPDATA%/QuickNote-ReleaseSigning`。后续构建用同一把密钥，保管该目录和能够还原 Windows 用户保护的备份。

脚本也可读取 Tauri 所需的进程变量 `TAURI_SIGNING_PRIVATE_KEY` 和 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`，生成安装包、`.sig` 和 `latest.json`。可用 `-ReleaseNotesFile` 附上更新说明。产物位于 `src-tauri/target/updates/<version>/`。首发前，在发行仓创建一个仅含说明文件的初始提交供发行标签引用。分发时先上传安装包，再随 Release 提供清单。下载地址必须与清单一致。Tauri 验证更新签名，Windows SmartScreen 仍按安装包的信任状态判断。

正式发版前，在隔离环境安装已有更新渠道的旧版本，发布更高版本到试验渠道并检查完整升级。试验中应核对损坏的包拒绝安装、保存失败时安装停止、成功后重开版本及笔记内容。正式发布由维护者另行确认。 [Tauri 更新签名与静态清单](https://v2.tauri.app/plugin/updater/)

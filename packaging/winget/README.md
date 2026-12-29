# QuickNote 的 WinGet 清单

当前仓库提供的是本地校验过的清单，尚未向 WinGet 社区仓库提交。请从[稳定发行页](https://github.com/zhang-junxiong/QuickNote-Releases/releases/latest)获取安装包。免安装预览 ZIP 不在清单中。

## 本地验证

在仓库根目录用 PowerShell 执行。验证器只检查清单，未进行真实安装、卸载或社区审核。参见[微软的 validate 命令说明](https://learn.microsoft.com/windows/package-manager/winget/validate)。

```powershell
winget validate --manifest .\packaging\winget\manifests\z\zhang-junxiong\QuickNote\0.1.36
```

## 更新清单

1. 确认正式签名安装包已发布，且有固定版本下载地址。不要把 latest 重定向或本地候选包填入清单。
2. 准备 Node、项目依赖、GitHub CLI、curl 和 Windows 程序包管理器。运行 `node scripts/prepare-winget.mjs 0.1.36`，把参数换成目标正式版本。
3. 脚本从公开 GitHub Release 读取版本信息，下载 x64 NSIS 程序，核对尺寸和 SHA-256 后生成版本、安装器、简体中文元数据三份 YAML，并调用 WinGet 验证。重复执行会比对既有文件，出现差异时停止且不覆盖原清单。
4. 按[微软的清单规范](https://learn.microsoft.com/windows/package-manager/package/manifest)复核安装范围、静默参数、卸载显示名称与版本。在独立机器验证安装、更新、卸载和笔记保留，之后由维护者决定是否提交。脚本不会创建远端分支或提交 PR。

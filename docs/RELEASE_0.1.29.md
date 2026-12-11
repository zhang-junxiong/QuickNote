# QuickNote 0.1.29 发行验收

日期：2026-12-11。稳定性打磨版，使用既有签名密钥和更新频道。

- [正式 Release](https://github.com/zhang-junxiong/QuickNote-Releases/releases/tag/v0.1.29)
- [发行源码 c7c7ccd](https://github.com/zhang-junxiong/QuickNote/commit/c7c7ccdfe4c5efbe22409efb58ae182016159db8)
- [Windows CI 全部通过](https://github.com/zhang-junxiong/QuickNote/actions/runs/48756533359)

## 产物

Windows x64 安装包 `QuickNote_0.1.29_x64-setup.exe`，14,718,593 字节。

SHA-256：`A51FE539CBFC5FAA242D110815950019A76B8DBF839E6396542AA9F390681EE1`。

最终安装包由上述受审提交重新构建，官方 Tauri updater 采用旧版 0.1.28 的公钥、版本和频道配置验证签名及签名绑定的版本；篡改包、伪造版本、同版和降级报价均拒绝。包内 178 份 JS/CSS 与最终构建一致，11 个 OCR 载荷符合锁定清单。草稿资产回下载 3/3 文件与本地哈希一致后才正式发布。

## Windows CI

前端 1750/1750，Rust 常规 514 通过，另行强制执行文件符号链接专项 1/1 通过；工作区删除符号链接测试真实执行通过。Typecheck、Lint、OCR 载荷、前端生产构建、fmt、Clippy 全部通过。

首次 CI 暴露 hosted Windows 默认 TEMP 使用 `RUNNER~1` 短路径，导致普通测试夹具触发路径别名保护。用真实 8.3 临时目录在本机复现后，为 CI 设置独立、规范化的 TEMP/TMP，未放松产品路径保护。第二轮只剩旧测试期待的通用提示与实际链接阻断提示不同，改为精确验证链接阻断消息，保留不可删除、删除拒绝和文件保留断言。第三轮完整通过；两轮失败记录保留，没有将未执行的测试标为通过。

## 本机覆盖安装

最终安装器退出码 0，应用和卸载注册版本为 0.1.29。最终已安装 exe 的 SHA-256 为 `93389694FE675E493A07E98A038C332E0E758BFE5F5BF28649953FB809DCF65E`，与最终签名包解包结果一致；OCR 11 文件全部匹配。

安装前后 7 个工作区文件、配置和工作区注册文件哈希一致。首轮候选安装后核对 Markdown 默认应用子树未改变、真实界面版本、设置菜单及回收站入口；最终重装前用户已正常退出 QuickNote，未强制结束进程。两轮候选的产品逻辑不变，最终包绑定包含 CI 修正和测试断言的完整提交。

已安装的 OCR 在不依赖系统 PATH 的情况下识别合成 PNG 的 QN7429 和 JPEG 的“设备型号 KN314”。未执行真实云同步或 AI 接口调用。本轮没有重复 Windows 10 或第二台设备验证。

## 公开更新通道

匿名 HTTPS 访问正式 latest 清单返回 0.1.29；安装包、签名和清单 3/3 与最终本地产物逐字节一致。使用 0.1.28 已核对的内置公钥、版本与频道配置，官方 Tauri updater 实际完成查新、下载 14,718,593 字节和验签，篡改副本被拒绝。该验证使用官方更新器探针，不冒充用户 GUI 内的升级操作；本机覆盖安装结果另见上一节。

## 证据与边界

本机证据位于 `src-tauri/target/release-check/0.1.29/`，包括 `ci-final/`、`verify-final/`、最终安装结果和数据比对。真实笔记、配置内容和签名私钥未上传。历史[打磨报告](POLISH_REPORT.md)记录发行前阶段，正式发行结果以本记录和 Release 为准。

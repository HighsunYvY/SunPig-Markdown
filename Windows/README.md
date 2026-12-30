# 在 Windows 上构建 SunPig Markdown

Windows 11 x64 版跟进 Mac 版已经验证的功能。直接使用可从[安装与更新](../README.md#windows-11-x64)下载。以下步骤面向 Windows 维护者。

## 准备环境

检出完整仓库。Windows 客户端会用到同一提交中的 `App/LayoutEngine`、`Web`、`Resources`、`Scripts` 和 `skills`。

| 工具 | 用途 |
| --- | --- |
| Visual Studio Build Tools 的「使用 C++ 的桌面开发」工作负载、MSVC x64 工具和 Windows SDK | 编译和链接原生代码，用 `dumpbin.exe` 收集运行库。 |
| Rust stable（建议 1.97 或更高版本），目标 `x86_64-pc-windows-msvc` | 按 [Cargo.lock](Cargo.lock) 构建 Tauri 客户端。 |
| Swift for Windows 6.2 或更高版本 | 从共享源码编译排版进程。 |
| Node.js 24.x（至少 24.14.0）、npm 11、Python 3.9+ | 构建编辑器，生成版本信息并打包随附技能。 |
| Microsoft Edge WebView2 Runtime | 显示编辑器和预览，执行打印。 |

打开面向 **x64** 的 Visual Studio Developer PowerShell，进入仓库根目录。确认以下命令都能找到对应工具，且 `python.exe` 指向本机的 Python 解释器。

```powershell
Get-Command cl.exe, dumpbin.exe, swiftc.exe, rustc.exe, cargo.exe, node.exe, npm.cmd, python.exe
rustc -vV
python.exe --version
```

## 构建与安装

首次构建需要联网下载 npm 和 Cargo 依赖。安装与安装器模板匹配的 Tauri CLI，在仓库根目录运行构建脚本。

```powershell
cargo install tauri-cli --version "=2.13.1" --locked
.\Windows\build.ps1
```

[构建脚本](build.ps1)编译 [Swift 排版进程](solver/main.swift)、检查 TypeScript、生成前端并打包原生应用。安装包位于 `build\windows\updates\<版本>\SunPig-Markdown-<版本>-windows-x64-setup.exe`。重复构建沿用原来的 Windows 版本。运行安装向导后，检查新建、保存、打印、重启恢复文稿和卸载流程。

## 选择发布版本

Windows 维护者在准备新发行版时从以下两个命令中选一个，执行一次。先核对目标源码已经合入预期的共享功能并在 Windows 上验收。以下命令只更新 [ReleaseBuilds.json](ReleaseBuilds.json)。

| 目的 | PowerShell 命令 |
| --- | --- |
| 跟进较新的六位功能编码，可以跳过中间版本 | `python.exe -X utf8 Scripts\release_code.py --windows-follow 六位编码` |
| 修复当前 Windows 版，保留功能编码 | `python.exe -X utf8 Scripts\release_code.py --windows-revision` |

以首次发布的 `26K7EA` 为例，单独修订后显示 `26K7EA-r1`，应用数字版本升为 `26.6.0`，Git 标签为 `windows-26K7EA-r1`。跟进新编码后修订号从头计，Windows 构建序号继续递增。确认记录后，将它和经过验收的源码一起提交，按命令输出的标签固定提交。重新打包同一版只运行构建命令。

## 签名与发布

1. 核对 [Tauri 配置](tauri.conf.json) 中的 Windows 更新公钥与首发版一致，保留 `requireSignedVersion`。沿用 Windows 维护者已有的当前用户加密凭据，或由本机安全环境提供 Tauri 签名密钥和口令。签名材料保存在受控环境中，Mac 版独立使用 Sparkle。
2. 从该标签对应的源码构建并签名。用本次面向用户的说明替换下方示例。

```powershell
.\Windows\build.ps1
.\Windows\sign-update.ps1 -Notes '修复 Windows 安装器问题。'
```

3. 在 `build\distribution\windows-<版本>\x86_64\` 核对签名时保留的安装包、同名 `.sig` 和 `latest.json`。重新构建只会更新试用目录里的安装包，已签名的目录保持原样。用上一版 Windows 客户端在隔离环境验证升级和重启。首发构建 5 已发布，重新生成的首发安装包只用于本地检查。
4. 在对应的 `windows-<版本>` 标签下发布这三个附件，勾选 **Set as the latest release**，使早期用户可以获取相同的清单。确认安装包可下载后，将 `build\updates\windows\latest.json` 原样同步至 `updates` 分支的 `windows/latest.json`。详细步骤见[更新清单](../CONTRIBUTING.md#更新清单)。

## 版本和常见问题

- **缺少版本文件。** 从仓库根目录执行构建脚本。[Windows 前端构建](../Web/astro.windows.config.mjs)按 Windows 构建记录选版，核对[共享功能版本](../Resources/ReleaseCodes.json)，生成 `Windows/gen/package.json`。应用显示公开编码和修订号，[Tauri](https://v2.tauri.app/reference/config/#version) 读取数字版本。
- **找不到排版进程或 DLL。** 检查 `swiftc.exe` 和 `dumpbin.exe`，再核对 `Windows\gen\layout\`。如本机已有匹配本次提交的排版进程和配套 DLL，可用 `-LayoutDirectory` 指定所在目录。脚本也会自动使用 `Windows\prebuilt\layout\` 中已有的排版进程。修改共享排版源码后，请先移开本地预编译目录，确保重新编译。
- **需要排查预览或导出差异。** 先打开[主文档中的图表示例](../README.md#科学图表)，检查中文输入、保存重开、图片相对路径和图表读数。再分别导出 Original 和 Academic，记录 Windows 版本、WebView2 版本、字体、出错页码及最小复现文稿。

开发时请保留 [Cargo.lock](Cargo.lock) 和 [Web/package-lock.json](../Web/package-lock.json)。构建输出、预编译文件、安装包和签名材料保留在本机。协作流程见[贡献指南](../CONTRIBUTING.md)。

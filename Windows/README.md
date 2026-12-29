# 在 Windows 上构建 SunPig Markdown

在 Windows 11 x64 上使用 SunPig Markdown，请从[发布页](https://github.com/HighsunYvY/SunPig-Markdown/releases)下载名称以 `windows-x64-setup.exe` 结尾的安装程序。以下步骤供从源码构建安装程序时使用。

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

首次构建需要联网下载 npm 和 Cargo 依赖。先安装 Tauri 命令行工具，再从仓库根目录执行[构建脚本](build.ps1)。

```powershell
cargo install tauri-cli --version "=2.13.1" --locked
.\Windows\build.ps1
```

脚本将编辑器、[Swift 排版进程](solver/main.swift)和运行库打包到 `build\windows\updates\<六位编码>\`。运行构建结束时输出的 `SunPig-Markdown-<六位编码>-windows-x64-setup.exe`，按向导完成安装。

## 版本和常见问题

- **缺少版本文件。** 从仓库根目录执行构建脚本。[Windows 前端构建](../Web/astro.windows.config.mjs)先从[版本记录](../Resources/ReleaseCodes.json)读取六位编码，再生成 `Windows/gen/package.json`。[Tauri 配置](tauri.conf.json)从这个文件读取系统数字版本，应用的「关于」显示六位编码。两端都使用同一份记录。[Tauri 版本字段说明](https://v2.tauri.app/reference/config/#version)
- **找不到排版进程或 DLL。** 检查 `swiftc.exe` 和 `dumpbin.exe`，再核对 `Windows\gen\layout\` 中的排版进程和运行库。如本机已有匹配本次提交的排版进程和配套 DLL，可用 `-LayoutDirectory` 指定所在目录。脚本也会自动使用 `Windows\prebuilt\layout\` 中已有的排版进程。修改共享排版源码后，请先移开本地预编译目录，确保重新编译。
- **需要排查预览或导出差异。** 先打开[主文档中的图表示例](../README.md#科学图表)，检查中文输入、保存重开、图片相对路径和图表读数。再分别导出 Original 和 Academic，记录 Windows 版本、WebView2 版本、字体、出错页码及最小复现文稿。

开发时请保留 [Cargo.lock](Cargo.lock) 和 [Web/package-lock.json](../Web/package-lock.json)。构建输出、预编译文件、安装包和签名材料保留在本机。协作流程见[贡献指南](../CONTRIBUTING.md)。

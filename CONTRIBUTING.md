# 参与开发

## 协作方式

从主仓库的 `main` 创建功能分支。使用 Fork 时，先同步主仓库的最新提交。两人同时修改编辑器或排版引擎时，建议先在 [Issue](https://github.com/HighsunYvY/SunPig-Markdown/issues) 里约定接口和分工，一人实现，另一人用同一份文稿复核。

每个拉取请求聚焦一项改动，目标分支选主仓库的 `main`。说明改动前后的行为、验证过的平台和仍待确认的部分。遇到排版问题时，请附上删去私人信息的最小 Markdown 示例、必要的相对路径资源、排版样式和出问题的页码。

## 选择修改位置

| 修改内容 | 代码位置 |
| --- | --- |
| Markdown 编辑、预览、图表与页面测量 | [Web/src](Web/src/) |
| 两端共用的分页、排版和数据计算 | [App/LayoutEngine](App/LayoutEngine/) |
| macOS 窗口、文稿读写、WebKit 通信与 PDF 合成 | [App](App/) |
| Mac 更新、技能安装与发行文件 | [SoftwareUpdates.swift](App/SoftwareUpdates.swift)、[CodexSkills.swift](App/CodexSkills.swift)、[Scripts](Scripts/) |
| Windows 界面、系统集成与排版进程 | [Web/src/windows](Web/src/windows/)、[Windows/src](Windows/src/)、[Windows/solver](Windows/solver/) |

## 在本地验证

按 [macOS 构建说明](README.md#从源码构建) 或 [Windows 开发说明](Windows/README.md) 准备环境。根据改动选择检查项。以下命令在 macOS 的仓库根目录执行。

| 命令 | 检查内容 |
| --- | --- |
| `make check` | 校验版本记录与随附技能，检查 TypeScript 类型，构建 Swift 调试版。 |
| `node --test Web/tests/pageBreaks.test.mjs` | 运行编辑、图表和分页测试。首次运行前可用 `make deps` 安装 Web 依赖。 |
| `make preview` | 构建使用独立偏好的预览应用。打开 `build/SunPig Markdown Preview.app`，用文稿副本检查交互。 |

新增自动化用例集中放在 [Web/tests/pageBreaks.test.mjs](Web/tests/pageBreaks.test.mjs)。修改分页时，用同一份中英混排文稿对照即时渲染、阅读预览和导出的 PDF，重点核对改动涉及的图注、公式、续表或书签。涉及两端共用的代码时，分别记录 macOS 和 Windows 的验证结果。

提交前用 `git status --short` 和 `git diff --cached` 核对文件。修改依赖时同步更新对应的锁文件。构建产物、私测安装包和签名证书留在本地。

## 版本与标签

macOS 负责新功能和主要验收，Windows 选择已经适配的功能版本，可以跳版。两端共用编辑、图表、分页源码与[功能版本记录](Resources/ReleaseCodes.json)，各自决定发布时间、签名和更新顺序。

在仓库根目录运行 `python3 Scripts/release_code.py`（Windows 用 `python.exe -X utf8` 替换 `python3`），即可只读检查两份版本记录，查看本地构建将采用的标签和序号。

| 维护对象 | 何时变更 | Git 标签与升级依据 |
| --- | --- | --- |
| macOS | 用 `make release` 分配新的六位编码，成功后写入功能版本记录。普通 `make bundle` 和 `make distribution` 沿用现有编码。 | 标签用六位编码，例如 `26KBC0`。Sparkle 比较整数 `CFBundleVersion`。 |
| Windows | 按 [Windows 发布步骤](Windows/README.md#选择发布版本)跟进一个编码或修订当前版本。只追加 [Windows 构建记录](Windows/ReleaseBuilds.json)。 | 标签用 `windows-编码`，修订时加 `-r1`、`-r2`。Tauri 比较数字版本 `年份.Windows构建序号.0`。 |
| Codex | 修改技能内容时独立增加插件版本。 | 两端随附和独立插件均使用 [package_codex.py](Scripts/package_codex.py) 的 `VERSION`。 |

首发 Windows 版本 `26K7EA` 已占用历史序号 5，系统版本为 `26.5.0`。Mac 从 `26K7EB`（构建 6）开始通过独立的 Sparkle 清单更新。若 Windows 先单独修复安装器，标签为 `windows-26K7EA-r1`，系统版本为 `26.6.0`。两端可以出现相同的数字序号，升级时只比较本平台的记录。

编码用于辨认版本，字母和十六进制后缀不表示先后。选定版本只写入记录，维护者仍需核对实际源码和功能。把本次版本记录、[更新日志](CHANGELOG.md)与对应源码一起提交，用平台标签固定经过验收的提交。已发布的标签和附件保持原样，修复时分配更高的本平台构建号。

**技能单独编号。** 修改 [skills](skills/) 中的随附内容时，递增 [Scripts/package_codex.py](Scripts/package_codex.py) 的 `VERSION`，使用 `主版本.次版本.修订号`。同一版本的技能文件应保持一致。随应用分发新版技能时也要发布更高构建序号的 App。仅制作独立插件可以执行 `make codex-plugin`。若旧包占用了路径，请用 `CODEX_ARCHIVE` 指向新文件。

## macOS 发行包

Mac 维护者使用 Sparkle 签名。Windows 维护者独立保管 Tauri 密钥。两人都可以用公钥和样稿复核发行包。构建命令只生成或验证本地文件，Git、发布和上传由维护者分别执行。

### 首次准备

1. 准备 [Mac 构建环境](README.md#从源码构建)。制作 DMG 另外需要 **Python 3.11+** 和 `venv`，可以通过 `make distribution PYTHON=/path/to/python3` 指定解释器。首次分发会下载 [Sparkle](https://sparkle-project.org/documentation/) 和 [DMG 构建依赖](Scripts/dmg-requirements.txt)。依赖版本与文件摘要都已固定。
2. 仓库已登记 macOS 更新公钥。后续版本沿用同一把密钥。仅在首次建立签名环境且尚未发布时，由指定的签名维护者在自己的 Mac 上运行一次 `make update-key`。Sparkle 在登录钥匙串的 `app.sunpig.markdown.updates` 账户中生成或复用更新签名密钥，把**公钥**写入 `Resources/SparklePublicKey.txt`。已存在的公钥文件会保留。两人通过可信渠道核对公钥，将公钥文件随代码纳入版本控制。
3. 签名维护者按照 [Sparkle 密钥说明](https://sparkle-project.org/documentation/#3-segue-for-security-concerns)保管加密备份。私钥留在受控的签名环境，避免写进仓库、聊天、命令参数和日志。使用独立签名文件时，`SUNPIG_ED_KEY_FILE` 只填写仓库外的私钥文件路径，文件归本人所有且权限为 `0600`。日常使用钥匙串时保持该变量未设置。

应用采用本机临时签名，Sparkle 使用嵌入应用的 Ed25519 公钥校验更新清单和 ZIP。两者都无法提供 Apple Developer ID 身份和公证。正式签名密钥需要跨版本保留。丢失密钥时，先暂停分发，恢复原密钥或安排用户从可信来源手动安装使用新公钥的版本。

### 每次发布

1. **确定发布内容。** Mac 维护者用 `make preview` 验收。按[版本与标签](#版本与标签)分配一次新编码，在 `CHANGELOG.md` 中写唯一的 `## 六位编码` 小节。使用普通段落、三级标题和短列表。同步 README 中的版本、支持范围和下载说明。
2. **固定源代码。** 复核要发布的提交和对应的六位标签。用该版本的干净源码构建，确认公钥与历史版本相同。分发工具用标签拼接下载地址，请保持编码、大小写和标签完全一致。
3. **本地打包。** 运行 `make distribution`。工具重建当前编码的应用、挂载检查 DMG、解压验证更新 ZIP、核对随附技能，再生成并验证签名和摘要。产物位于 `build/distribution/<编码>/<架构>/`，待发布的清单位于 `build/updates/macos/`。同名产物会保留。复核构建可指定 `DIST_DIR=build/review CHANNEL_DIR=build/review-updates`。普通 App 和 Preview 保持独立。
4. **交叉验收。** 另一位维护者从可信的同版本源码中运行 `make verify-distribution`。把收到的文件放到同样的目录结构，或指定其他根目录。验证时只需要公钥、Swift 和 Python 3.9+。例如 `make verify-distribution DIST_DIR=build/review VERIFY_ARCH=arm64` 会先验证清单签名，再比对六个指定文件的 SHA-256。任一项失败都应停止发布并查明原因。
5. **发布到 GitHub。** 在 [Releases](https://github.com/HighsunYvY/SunPig-Markdown/releases) 为核对过的六位标签建草稿，将 `ReleaseNotes.md` 作为说明并上传表中全部八个附件。核对名称、大小和架构后，将 **Release label** 设为 **None**（旧界面取消勾选 **Set as the latest release**），公开正式版。使用 GitHub CLI 时显式传入 [`--latest=false`](https://cli.github.com/manual/gh_release_create)。确认 ZIP 可下载，再按[更新清单](#更新清单)发布当前架构的两个文件。

| 发行文件 | 用途 |
| --- | --- |
| `SunPig-Markdown-<编码>-<架构>.dmg` | 首次安装与手动替换。 |
| `SunPig-Markdown-<编码>-<架构>.zip` | Sparkle 下载并在解压前核验的应用更新包。 |
| `appcast-<架构>.xml` | 包含构建序号、版本说明和 ZIP 签名的更新清单。 |
| `SunPig-macOS-<架构>.json` | 源码版和 Preview 手动查询的版本信息。发现更新后可直达该编码的发行页。 |
| `SunPig-Codex-<技能版本>.zip` | 可单独安装的本地 Codex 插件。 |
| `ReleaseNotes.md` | 从对应编码的更新日志生成的发布说明。 |
| `SHA256SUMS-<架构>` 和同名 `.sig` | 六项文件的摘要与清单签名。 |

每次构建只生成本机架构的发行包。发布多个架构时，在每台构建机上使用同一份源码和更新公钥，分别制作并核验。两份 `ReleaseNotes.md` 和独立插件的文件内容需要相同，上传一次即可。某个架构尚未就绪时，保留它上次的清单。

## 更新清单

安装包和更新包保存在 GitHub Releases。客户端从同一公开仓库的独立 `updates` 分支读取小型清单。发布者只需 Git 和 GitHub Releases，日常开发继续使用 `main`。首次启用时，由一位维护者创建无历史的 `updates` 分支，根目录的 `.gitattributes` 写入 `*.xml -text` 和 `*.json -text` 两行，保留签名文件的原始字节。

| 客户端 | 本地来源与 `updates` 分支内的对应路径 |
| --- | --- |
| Mac 发行版 | `build/updates/macos/appcast-<架构>.xml` → `macos/appcast-<架构>.xml` |
| Mac 手动检查 | `build/updates/macos/SunPig-macOS-<架构>.json` → `macos/SunPig-macOS-<架构>.json` |
| Windows 新版 | `build/updates/windows/latest.json` → `windows/latest.json` |
| Windows 首发版 | 同一份 `latest.json` 同时作为 Windows Release 的附件，供旧地址 `releases/latest/download/latest.json` 读取。 |

1. 先在对应平台的公开 Release 核对清单指向的带标签下载地址。**GitHub 的 Latest 留给 Windows 正式版**，直至结束对首发版的兼容。发布 Mac、独立插件或试用包时，保持 Latest 原值。Windows 首次迁移也要沿用原公钥，并提供高于 `26.5.0` 的签名安装包。
2. 在单独的工作目录更新到最新 `updates` 分支。核对构建号递增，将本次清单逐个原样复制到表中路径。只提交本平台、本架构对应的文件。并发推送遇到分支前移时先同步并重新核对，保留对方的文件。
3. 发布后从 `https://raw.githubusercontent.com/HighsunYvY/SunPig-Markdown/updates/` 加表中路径读取清单，和本地文件逐字节核对。Windows 还要核对 [旧版入口](https://github.com/HighsunYvY/SunPig-Markdown/releases/latest/download/latest.json)。在上一版客户端检查更新，确认另一平台仍能读到原有清单。发现异常时暂停更新，恢复上一次验证过的清单。已升级的用户需要更高构建号的修正版。

### 发布前的试用

- 用临时目录核对 DMG 的拖拽安装、首次启动、已有 Markdown 的打开和保存。日常主力副本、个人文稿和开发用 Preview 分开存放。
- 使用隔离的测试账户、单独的测试密钥和本机更新源，检查升级、取消、文稿未保存、下载失败及签名错误。确认发布 Mac 时 Windows 的 `latest.json` 保持不变，发布 Windows 时 Mac 两种架构的清单保持不变。
- 用临时技能目录检查从上一版升级、「稍后」、移除和自定义文件保护。再按 [Codex 集成](README.md#codex-集成)核对独立插件。若只改了应用，确认未改动技能时不会重复提示升级。

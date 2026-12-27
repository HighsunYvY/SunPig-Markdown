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

两端从 [Resources/ReleaseCodes.json](Resources/ReleaseCodes.json) 读取版本，以构建序号最大的记录为准。在 macOS 上用 `make bundle` 重建应用时，沿用当前编码。

准备下一个版本时，由一位维护者在 macOS 上运行一次 `make release`。构建和签名校验成功后，脚本会写入新的六位编码与构建序号。

维护者将版本记录和[更新日志](CHANGELOG.md)随源码提交。核对主仓库 `main` 上的发布提交后，用六位编码（如 `26KBC0`）为该提交创建 Git 标签并推送到主仓库。

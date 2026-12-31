<div align="center">
  <a href="#关于-sunpig"><img src="docs/readme/sunpig-banner.png" width="100%" alt="SunPig Markdown · 让想法升起。"></a>
  <p>用 Markdown 写报告、绘制科学图表，在本机导出排好版的 PDF。</p>
  <p><a href="#macos-26">macOS 26+ · 26K7EB</a> &nbsp;·&nbsp; <a href="#windows-11-x64">Windows 11 x64 · 26K7EA</a> &nbsp;·&nbsp; <a href="CHANGELOG.md">更新日志</a></p>
  <p><strong><a href="https://github.com/HighsunYvY/SunPig-Markdown/releases/download/26K7EB/SunPig-Markdown-26K7EB-arm64.dmg">下载 macOS 版 · Apple 芯片</a></strong> &nbsp;·&nbsp; <a href="https://github.com/HighsunYvY/SunPig-Markdown/releases/download/26K7EB/SunPig-Codex-1.2.0.zip">Codex 插件 1.2.0</a> &nbsp;·&nbsp; <a href="#从源码构建">从源码构建</a></p>
  <p>
    <a href="#安装与更新">安装与更新</a> &nbsp;·&nbsp;
    <a href="#开始写作">写作</a> &nbsp;·&nbsp;
    <a href="#科学图表">图表</a> &nbsp;·&nbsp;
    <a href="#pdf-排版">PDF</a> &nbsp;·&nbsp;
    <a href="#codex-集成">Codex</a> &nbsp;·&nbsp;
    <a href="#反馈与贡献">反馈</a>
  </p>
  <p><a href="#从源码构建"><img src="docs/readme/badges.svg" width="316" alt="macOS 26 或更高版本，Swift 6.2 或更高版本，Apache 2.0 许可"></a></p>
</div>

---

## 关于 SunPig

<img src="docs/readme/app-icon.png" width="64" align="right" alt="SunPig 玻璃质感应用图标">

**SunPig Markdown** 把正文、数据和公式放在同一份 `.md` 文稿中。下图演示在 Mac 上写一份性能分析报告。左栏用大纲定位章节，中栏编辑图表和公式，右栏同步显示 Academic 的章节编号、图注与交叉引用。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/readme/editor-dark.png">
    <img src="docs/readme/editor-light.png" width="100%" alt="SunPig 三栏工作区。左侧是章节大纲，中间编辑响应时间曲线与降幅公式，右侧预览 Academic 排版。">
  </picture>
  <br>
  <sub>macOS 三栏工作区 &nbsp;·&nbsp; <a href="docs/readme/editor-light.png">浅色</a> &nbsp;·&nbsp; <a href="docs/readme/editor-dark.png">深色</a> &nbsp;·&nbsp; <a href="#科学图表">试用图中的示例</a></sub>
</p>

- **即时渲染。** 把光标移到表格、图片、代码块或公式上，用浮动工具栏增删行列、调整图片宽度、编辑代码或预览公式。
- **图片管理。** 把截图粘贴进文稿，或拖入本地图片。保存文稿后，图片和相对路径可以随文稿一起移动。
- **波峰目录。** 左侧的短线随指针起伏。悬停看小节摘要，点击跳转，按 <kbd>⌘[</kbd> 回到上一处。
- **纸张宽度写作。** 写作区跟随纸张和页边距调整。打开写作页界，停笔时就能看到换页位置。
- **离线使用。** 编辑、绘图和导出都在本机完成。图表与 Mermaid 按需加载，Codex 集成可选。

## 安装与更新

SunPig 以 macOS 为主要开发和验证平台。Windows 版按自己的节奏跟进，共用 Markdown 编辑器、图表和分页引擎。两端分别检查更新。手动下载时，请在 [GitHub Releases](https://github.com/HighsunYvY/SunPig-Markdown/releases) 按平台选择附件，页面上的 **Latest** 可能属于另一个平台。

### macOS 26+

**Apple 芯片**　下载 [SunPig Markdown 26K7EB 安装镜像](https://github.com/HighsunYvY/SunPig-Markdown/releases/download/26K7EB/SunPig-Markdown-26K7EB-arm64.dmg)，或在[本版发行页](https://github.com/HighsunYvY/SunPig-Markdown/releases/tag/26K7EB)查看说明和签名校验文件。此版本提供 `arm64` 安装包。Intel Mac 可尝试[从源码构建](#从源码构建)。

下载后可在终端输入 `shasum -a 256 `，留一个空格，把 DMG 拖进终端后按回车。将结果与同一版本 [`SHA256SUMS-arm64`](https://github.com/HighsunYvY/SunPig-Markdown/releases/download/26K7EB/SHA256SUMS-arm64) 中该文件的记录比对。若结果不同，请停止安装。需要确认签名时，请用已信任的项目公钥[复核发行包](CONTRIBUTING.md#每次发布)。

1. 双击 DMG，把 **SunPig Markdown** 拖进右侧「应用程序」。若已有旧版，请先保存文稿并退出应用。
2. 推出磁盘镜像，从「应用程序」打开 SunPig。首次打开前，请先确认下载来源和版本。当前分发采用本机临时签名，尚无 Apple Developer ID 签名和公证。若系统无法验证开发者，确认来源可信后可按 [Apple 的说明](https://support.apple.com/zh-cn/102445)在「系统设置 → 隐私与安全性」中选择「仍要打开」。遇到损坏或恶意软件警告时，请停止安装。
3. 想让 Markdown 默认用 SunPig 打开，可在访达选中一份 `.md` 文件，按 **⌘I**，在「打开方式」中选择 SunPig Markdown，再点「全部更改」。[在 Mac 上选取打开文件的 App](https://support.apple.com/zh-cn/guide/mac-help/mh35597/mac)

**以后更新**　从「应用程序」或 `~/Applications` 启动发行版，选择 **SunPig Markdown → 检查更新…**。可以先看变更说明，再决定是否安装。请在重启前保存文稿，完成区块编辑、图片导入和技能安装。

「自动检查更新」默认关闭。开启后，应用运行期间约每天检查一次，安装仍由你确认。编辑、绘图、导出和随附技能的安装均可离线完成。

源码构建、Preview 和从镜像直接启动的副本只提供手动检查。首次从早期版本切换到支持应用内更新的发行版，请按上面的步骤安装一次 DMG。发布页中的应用 ZIP 供更新器使用，独立的 `SunPig-Codex` 压缩包供 Codex 用户选用。

### Windows 11 x64

打开 [Windows 26K7EA 发行页](https://github.com/HighsunYvY/SunPig-Markdown/releases/tag/windows-26K7EA)，下载名称以 `-windows-x64-setup.exe` 结尾的安装包，按向导安装。Windows 发行标签以 `windows-` 开头，末尾的 `-r1`、`-r2` 表示同一功能版本的后续修订。

从主菜单选择 **检查更新…**，查看变更后再下载。安装前请保存并关闭其他 SunPig 窗口。当前文稿在保存成功后才会进入安装流程。Windows 版默认每天自动检查，可在排版与导出的「文档」页关闭。开发环境和本地构建步骤见 [Windows 说明](Windows/README.md)。

## 开始写作

在 Mac 上打开 UTF-8 编码的 `.md`、`.markdown` 或 `.mdown` 文件，也可以按 <kbd>⌘N</kbd> 新建文稿。按 <kbd>⌘6</kbd> 打开上图的**三栏工作区**。拖动两条分隔线可分别调整导航栏和预览栏的宽度，双击分隔线恢复默认宽度。

右栏可以切换「连续」和「分页」。连续预览中，点击正文即可修改原稿。在右栏上用触控板双指捏合，或按 <kbd>⌘+</kbd>、<kbd>⌘−</kbd> 单独缩放预览。按 <kbd>⌘0</kbd> 恢复原始大小或适合栏宽。

| 按键 | 模式与用途 |
| :---: | --- |
| <kbd>⌘ + 1</kbd> | **即时渲染**　边写边看正文样式，选中区块后就地编辑。 |
| <kbd>⌘ + 2</kbd> | **源码编辑**　修改标记、折叠章节，补全标题链接、图片路径和代码语言。 |
| <kbd>⌘ + 3</kbd> | **双栏预览**　左侧编辑，右侧同步预览。拖动分隔线调整比例，双击还原。 |
| <kbd>⌘ + 4</kbd> | **阅读**　通读全文，复制章节链接和代码，悬停核对图表读数。 |
| <kbd>⌘ + 5</kbd> | **PDF 预览**　查看分页成品，检查问题，跳回源码修改。 |

支持常用的 CommonMark 和 GitHub 风格 Markdown 语法，包括表格、任务列表和代码块。还可以写定义列表、脚注、KaTeX 数学公式，以及 Mermaid 流程图、时序图和类图。代码由 Shiki 高亮。

<details>
<summary><b>更多快捷键与外观设置</b></summary>

| 快捷键 | 功能 |
| --- | --- |
| <kbd>⌘,</kbd> / <kbd>⇧⌘P</kbd> | 打开「排版与导出」，或切换纸张宽度与自适应宽度。 |
| <kbd>⇧⌘E</kbd> | 导出整份 PDF 或指定的连续页。 |
| <kbd>⇧⌘O</kbd> / <kbd>⌘[</kbd> | 搜索标题、检查层级、查看本次打开的书签，或返回上一处。 |
| <kbd>⌥⌘O</kbd> / <kbd>⌃⌘S</kbd> | 打开文件夹，或切换文件侧边栏。子目录在展开时读取。 |
| <kbd>⇧⌘I</kbd> | 查看全文和选区字数、字符数及预计阅读时间。 |
| <kbd>⌘B</kbd> / <kbd>⌘I</kbd> / <kbd>⌘K</kbd> | 添加粗体、斜体或链接。 |
| <kbd>⌥⌘1</kbd> 至 <kbd>⌥⌘3</kbd> | 设置一至三级标题。 |
| <kbd>⌥⌘7</kbd> / <kbd>⌥⌘8</kbd> / <kbd>⌥⌘9</kbd> / <kbd>⌥⌘Q</kbd> | 切换有序列表、无序列表、任务列表或引用。 |
| <kbd>⌥⌘L</kbd> / <kbd>⌥⌘.</kbd> | 在源码中折叠或展开当前一节，或补全标题链接、图片路径和围栏语言。 |
| <kbd>⌥⌘N</kbd> / <kbd>⌥⌘C</kbd> | 插入脚注或围栏代码块。 |
| <kbd>⌘F</kbd> / <kbd>⌥⌘F</kbd> | 查找，或查找并替换。 |

在 **显示 → 外观** 选择跟随系统、始终浅色或始终深色。屏幕缩放和源码字体可单独调整。Original 优先匹配本机已有的 OpenAI Sans，回退到 macOS 系统字体和苹方。项目不分发 OpenAI 字体。

</details>

## 科学图表

SunPig 提供 **15 种图表与数据表**，从折线图、柱状图到箱线图、热力图和混淆矩阵。把光标放在 Markdown 表格或 CSV 代码块里，选择 **插入 → 图表** 就能转换类型。按 <kbd>⌘Z</kbd> 可以撤销。

从空白文稿开始时，选择 **插入 → 图表 → 折线图** 即可得到可编辑的示例。也可以直接试用上图中的模拟数据。

<details>
<summary><b>复制上图的完整示例并在 SunPig 中打开</b></summary>

新建空白文稿，按 <kbd>⌘2</kbd> 切换到源码模式，粘贴下方内容。试着把 `16,62,36` 的最后一个数改为 `48`，再按 <kbd>⌘6</kbd>，选中大纲和 Academic，观察每批 16 个请求时实线上的点如何移动。正文中的结论和公式由作者填写，改动数据后记得一并核对。

````markdown
# 批量大小如何影响响应时间

这组模拟数据对比了两种调度方式。每批处理 16 个请求时，合并调度将响应时间中位数从 **62 ms** 降至 **36 ms**。

## 两种调度方式

```chart line
x: 批量
y: [逐项调度, 合并调度]
xLabel: 每批请求数
yLabel: 响应时间 (ms)
lines: {逐项调度: dashed, 合并调度: solid}
caption: "图：不同批量下的响应时间 {#fig:trend}"
data: |
  批量,逐项调度,合并调度
  1,13,12
  4,22,18
  8,36,24
  12,48,30
  16,62,36
  20,75,43
  24,87,50
  28,98,57
  32,110,64
```

如 [@fig:trend] 所示，两组的差距从 1 ms 增至 46 ms。

## 相对降幅

$$
r = \frac{62-36}{62}\times 100\% \approx 41.9\%
$$
````

`x` 指定横轴，`y` 指定要比较的列。`view: both` 可以同时显示图形和数据表。`caption` 中的 `{#fig:trend}` 给图命名，正文中的 `[@fig:trend]` 会跟随图号变化。

</details>

<details>
<summary><b>查看全部图表类型与对应语法</b></summary>

| 用途 | 围栏类型 |
| --- | --- |
| 趋势与组成 | `line` 折线、`area` 面积、`column` 柱状、`bar` 条形、`pie` 饼图、`donut` 环形 |
| 比较与分布 | `scatter` 散点、`interval` 点区间、`paired` 配对比较、`histogram` 直方图、`box` 箱线图 |
| 矩阵、过程与明细 | `heatmap` 热力图、`confusion` 混淆矩阵、`timeline` 时间线、`table` 数据表 |

在即时渲染模式选中图表，点击 **配色**，可在「海盐珊瑚」和「蓝粉渐变」之间切换。也可以在图表围栏顶层写入 `palette: blue-pink`。同一组子图共用配色，数据表沿用表格样式。

在阅读模式中，将指针移到图上查看数值，或用方向键逐点检查。浮动工具栏可以切换表格、复制图形、格式化表格或原始 TSV。导出的 PDF 只保留报告内容。

</details>

<details>
<summary><b>引用 CSV、TSV、JSON 或 JSONL 文件</b></summary>

1. 先保存文稿。通过「插入 → 图表 → 引用数据文件」选择同目录或子目录里的 UTF-8 CSV、TSV、JSON 或 JSONL。手写时用 `source: data/run.csv` 替换整个 `data` 字段。嵌套 JSON 可用 `path: results.rows` 指向记录数组。
2. 当前文稿首次读取后保留数据快照，编辑、阅读、分页和导出使用同一份数据。磁盘文件有更新时，选择「显示 → 重新载入图表数据」。结果异常时先检查原文对应行，PDF 默认会停下来提示。
3. 要把结果固定在 Markdown 内，将光标放进围栏，选择「插入 → 图表 → 将所选图表的数据嵌入正文」。这会以当前选取的行和所需列替换文件引用，支持撤销。内嵌操作上限为 512 KiB。

单个数据文件上限为 4 MiB，数据集最多 5 万行、256 列、25 万个单元格。大表阅读时每次显示 100 行，打印整表还需满足 32 列、2 万个单元格的限制。大数据建议先选取需要的字段和记录。保留零值、缺失字段及显式空值的差异，避免把未测量的结果填成零。

字段选择、区间、分组和缺失值的处理方法见[数据和图表约定](skills/sunpig-graphics/references/recipe.md)。

</details>

## PDF 排版

**Original** 延续阅读时的字体、段距和代码配色，适合技术说明与开发笔记。**Academic** 采用衬线字体、章节编号和三线表，适合课程论文与实验报告。两种样式共用分页逻辑，各自保存设置。

下面两页由同一份《侧窗采光下的阅览室座位布局》文稿实际导出。点击图片可查看原图。

| [Original · 首页](docs/readme/pdf-original.png) | [Academic · 正文第 1 页](docs/readme/pdf-academic.png) |
| :---: | :---: |
| [![Original 的题名、摘要、公式和采光示意图](docs/readme/pdf-original.png)](docs/readme/pdf-original.png) | [![Academic 的编号章节、公式和采光示意图](docs/readme/pdf-academic.png)](docs/readme/pdf-academic.png) |

Academic 默认开启封面和目录。文稿包含摘要时，[封面](docs/readme/pdf-cover.png)、[摘要](docs/readme/pdf-abstract.png)和[目录](docs/readme/pdf-contents.png)各自另起一页。封面隐藏页码，摘要和目录使用罗马数字，正文从第 1 页开始。页眉留空时，封面和内页都保留空白。

在 **文件 → 排版与导出** 选择样式，默认使用 Original。打开 **显示 → 写作页界** 或 **并排分页预览**，可以边写边看分页位置。按 <kbd>⌘5</kbd> 查看白底成品，再按 <kbd>⇧⌘E</kbd> 导出全文或连续几页。分段导出保留原文页码。

在 **页面 → 智能分页** 中选择均衡排版、紧凑排版、学术严谨或出版精排。跨页段落两端可保留至少两行或三行。纵向文稿开启「超宽内容自动横排」后，宽表和图表可以独占横向页面，后续正文恢复纵向。

遇到页末放不下的图表，SunPig 会比较原位排放、缩放和同节浮动的效果。图片和图注可以一起移到下一页，让本节后面的段落补上空白。长表按行拆分，空间允许时在下一页重复表头。导出前可以定位留白、缺字、字体替换、失效引用以及超宽的公式和代码。

<details>
<summary><b>比较默认参数，设置封面、目录、页边距和预设</b></summary>

| 默认设置 | Original | Academic |
| --- | --- | --- |
| 用途 | 技术说明、开发笔记、轻量报告 | 课程论文、实验报告 |
| 正文 | 10.5 pt 无衬线，延续阅读模式的字号和段距 | 12 pt 衬线，20 pt 行高，首行缩进两字符 |
| A4 版心 | 174 × 261 mm，四边各 18 mm | 150 × 237 mm，四边各 30 mm |
| 标题与代码 | 保留作者标题、代码高亮和浅色圆角背景 | 识别题名、摘要、章节与公式编号，使用单色代码块和三线表 |
| 页码 | 多页时右下角显示 | 页底居中显示 |

- **页面**支持 A4、A3、Letter 和横向，可按毫米调整四边页边距或联动四边。版心宽度同步到纸张宽度写作区。可选独立封面、带页码的目录及按标题级别另起一页。
- **文字**提供中英文字体、正文字号、标题比例、行距、段前段后距、首行缩进、对齐方式和紧凑表格。使用「还原此样式」回到内置设置。
- **文档**可以填写题名、作者、日期和简短页眉页脚，选择页码位置及图片质量。默认保留原图。轻量为 150 ppi，标准为 192 ppi，印刷为 300 ppi，印刷档的大幅 PNG 按 450 ppi 处理。矢量图表保持原样。
- **预设**允许新建、更新、复制、改名、删除及导入导出 JSON。共享预设仅包含版式与字体。每份文稿的排版偏好按路径保存在本机，Markdown 保持可移植。

</details>

<details>
<summary><b>控制分页，检查导出结果</b></summary>

- 字体和图片就绪后，排版器会尽量保持短列表项和代码完整。独立推导的各行能单独渲染时，长公式可以分开排版。
- 在 **插入 → PDF 图片位置** 中，可把独立图片、图表或图解设为自动、原位、页顶或页底。
- 选中相邻段落，选择 **插入 → 所选内容尽量同页**。要恢复自动分页，将光标放回该区域，选择 **解除同页限制**。
- 选择 **插入 → PDF 分页符**，或在顶层独立写一行 `<!-- pagebreak -->`。位于开头、结尾或连续出现的分页符不会产生多余空页。
- Original 的最后一页只剩少量内容时，可试用「少一页」。连续正文的段间距每处最多收紧 1 px，点击「还原段距」即可恢复。
- 预览可切换单页和连续滚动。点击页码旁的提示检查问题，通过章节索引定位 PDF 或跳回源码。图表出错时，可以回到对应行修正，也可以明确选择在本次 PDF 中保留错误提示。
- 导出的 PDF 支持分层书签、文内跳转和 HTTP(S) 链接。

</details>

<details>
<summary><b>添加脚注、图片、题注和交叉引用</b></summary>

- 写 `说明[^note]`，在独立段落写 `[^note]: 注释内容`。Academic 默认将脚注放在首次引用页底，Original 默认集中在文末。可在「智能分页」切换。过长或包含表格、图片等复杂内容的注释可能留在文末。
- 图片可写 `![图：观测结果 {#fig:result}|left|280](images/result.png)`。对齐支持 `left`、`center`、`right`，末尾数字指定显示宽度。同段并列两张图片即可对照。表格前可独立写 `表：统计结果 {#tbl:stats}`。已有图号、表号保留。
- 标题可写 `## 结果 {#sec:result}`，独立公式可在结束符之前加 `\label{eq:energy}`。正文用 `[@sec:result]`、`[@page:sec:result]`、`[@fig:result]`、`[@tbl:stats]` 或 `[@eq:energy]` 引用。页码在分页完成后填入。
- Academic 可把文首唯一的一级标题作为题名，随后放置斜体副标题、以「作者：」开头的署名，以及以 `**摘要**`、`**关键词**`、`**Abstract**`、`**Keywords**` 开头的段落。参考文献保留作者提供的列表顺序。

</details>

## 保存与分享

按 <kbd>⌘S</kbd> 保存原始 Markdown。打开 **SunPig Markdown → 设置…**，可让已命名的文稿在停笔后自动保存。检测到其他程序修改了文件，SunPig 会暂停自动保存。意外退出后，可将草稿恢复为独立副本。

- **给读者看。** 导出 PDF 保留分页，或选择 **文件 → 导出离线网页**，生成包含图片、图表和公式资源的单个 HTML 文件。
- **交给同伴继续写。** 选择 **文件 → 导出文稿包**，将 Markdown、文中引用的图片和图表数据放入新文件夹。普通附件可以一并带上。

> **分享前请检查数据范围。** 跨文件夹另存和导出文稿包会复制引用的完整数据文件，可能包含图上未展示的行和列。只分享部分结果时，请先把所需数据嵌入正文，再核对文稿。

<details>
<summary><b>本地资源与文件限制</b></summary>

- 保存时保留原文件的 UTF-8 BOM 和统一的换行风格。复制资源遇到内容不同的同名文件时会停止。
- 文稿中的 HTML 按文字显示。Mermaid 限制外部链接、自定义样式和初始化指令。渲染出错可返回源码修改。
- 图片和数据只从文稿目录及其子目录按相对路径读取。网络地址、绝对路径、父目录、隐藏路径和符号链接均受限。单张图片最大 24 MiB，首帧最多 4800 万像素。
- 插入普通附件时可选择复制，或直接引用文稿目录内的文件。

</details>

## Codex 集成

如果你也用 Codex 整理研究资料，可以在 **SunPig Markdown → Codex 集成…** 中选择 **安装两项技能**。安装后，不同项目都可以按需调用它们。

- `$sunpig-markdown` 帮你组织报告、检查扩展语法与交叉引用，准备可复用的排版预设。
- `$sunpig-graphics` 根据已有实验数据生成图表和数据表，再对照原始记录核验读数。

**技能随应用一起分发，单独管理版本。** 首次安装需要你主动确认。两项技能都由 SunPig 安装且保持原样时，Mac 发行版会提示可用的技能更新。选择「稍后」后，仍可手动更新。两端都能在「Codex 集成…」查看本机与随附版本。遇到本地改动、同名技能或更高版本时，窗口会说明原因并保留现有内容。

<details>
<summary><b>查看安装界面、示例指令与移除方式</b></summary>

<p align="center">
  <img src="docs/readme/codex.png" width="490" alt="Codex 集成窗口列出了文稿与排版、科学图表两项可选技能及安装按钮">
</p>

安装后，可以在有实验数据的项目中这样告诉 Codex。

> 请用 `$sunpig-markdown` 和 `$sunpig-graphics` 把已有实验结果整理成一份报告。保留原始数据，画出不同批量下的响应时间曲线，核对图中的数值和正文引用。

点击安装后，应用从本地资源将技能写入 `~/.agents/skills/`。若技能尚未出现，请重启 Codex。在同一窗口移除技能时，SunPig 只移除自己安装且内容未改动的副本，保留文稿和实验数据。

</details>

<details>
<summary><b>只使用 Codex 时，如何单独安装或升级插件？</b></summary>

随附技能和独立插件任选一种。下载 [SunPig-Codex-1.2.0.zip](https://github.com/HighsunYvY/SunPig-Markdown/releases/download/26K7EB/SunPig-Codex-1.2.0.zip)，或运行 `make codex-plugin` 生成 `build/SunPig-Codex.zip`。解压后把整个 `SunPig-Codex` 文件夹保存在固定位置，保留其中的隐藏目录 `.agents`。

使用支持 `codex plugin` 的 Codex CLI，打开终端，进入该文件夹的上一级目录，执行以下命令。

```sh
codex plugin marketplace add "$PWD/SunPig-Codex"
codex plugin add sunpig@sunpig-local
codex plugin list --marketplace sunpig-local
```

在 Codex 中调用 `$sunpig:sunpig-markdown` 和 `$sunpig:sunpig-graphics`。升级时先保留旧目录的副本，将新版解压到原位置，再执行上面的后两条命令核对版本。SunPig 的技能窗口只管理应用安装的两项技能。

移除独立插件和本地来源时，执行以下命令。解压的源目录会保留在原处。

```sh
codex plugin remove sunpig@sunpig-local
codex plugin marketplace remove sunpig-local
```

</details>

## 从源码构建

| 平台 | 构建产物 | 构建入口 |
| --- | --- | --- |
| macOS 26+ | 本地 App、独立 Preview 或签名更新发行包。本文截图来自 Mac 版。 | [Makefile](Makefile) |
| Windows 11 x64 | 面向当前用户的安装向导。 | [Windows 环境与构建步骤](Windows/README.md) |

**在 Mac 上构建**需要 Swift 6.2+、macOS 26 或更新的 SDK、Node.js 24.x（至少 24.14.0）、npm 11、Python 3.9+ 和 `make`。建议使用完整的 Xcode。用 `xcode-select -p` 确认开发工具路径后，在仓库根目录执行以下命令。

```sh
make bundle
open "build/SunPig Markdown.app"
```

首次构建通过 `npm ci` 按 `Web/package-lock.json` 安装依赖。之后只在依赖清单或锁文件变化时重新安装。构建使用本机架构和临时签名。Python 负责读取[版本记录](Resources/ReleaseCodes.json)并打包随附技能。重复运行 `make bundle` 沿用当前编码，准备新版本时请看[版本与标签](CONTRIBUTING.md#版本与标签)。

<details>
<summary><b>开发命令与项目结构</b></summary>

| 命令 | 用途 |
| --- | --- |
| `make check` | 校验版本记录和随附技能，检查 TypeScript 类型并进行 Swift 调试构建。 |
| `make preview` | 生成使用独立应用标识和偏好的 `build/SunPig Markdown Preview.app`。建议用文稿副本试用。 |
| `make CONFIG=debug` | 生成调试版应用。 |
| `make run` | 构建并打开应用。 |
| `make codex-plugin` | 单独生成本地 Codex 插件包。 |

要检查分页、续表、增量重排、图表快照和缺失值处理，可在仓库根目录执行以下命令。

```sh
node --test Web/tests/pageBreaks.test.mjs
```

- [App](App) 负责 SwiftUI 和 AppKit 界面、文档读写、章节索引、WebKit 通信与 PDF 合成。
- [App/LayoutEngine](App/LayoutEngine) 是两端共用的 Swift 排版引擎，负责分页、图表和文本计算。
- [Web/src](Web/src) 包含 CodeMirror 6 编辑器、Markdown 解析、科学图表、页面测量和样式。
- [Windows](Windows) 提供 Tauri 客户端、WebView2 集成和排版进程入口，前端适配代码在 [Web/src/windows](Web/src/windows)。
- [Resources](Resources) 保存图标和应用声明。[Scripts](Scripts) 提供图标生成、第三方声明收集和技能打包工具。[skills](skills) 存放可选技能。

可用 Xcode 打开 `Package.swift` 编辑原生代码。完整应用由 Makefile 一并打包网页资源和文档类型声明。普通构建无需更新密钥。制作 DMG、签名更新包和核对发行文件见[贡献指南](CONTRIBUTING.md#macos-发行包)。

</details>

## 反馈与贡献

欢迎通过 [GitHub Issues](https://github.com/HighsunYvY/SunPig-Markdown/issues) 报告问题或提出建议。遇到渲染或分页问题时，请附上系统版本、应用编码、使用的模式、排版样式，以及能复现问题的最小示例。请先移除私人数据。

本版功能与修复见[更新日志](CHANGELOG.md)。分支协作、本地检查、版本编码和打标签的步骤见[贡献指南](CONTRIBUTING.md)。

项目代码采用 [Apache License 2.0](LICENSE)。第三方软件与字体遵循各自的授权条款。第三方声明在 Mac 应用包的 `Contents/Resources/ThirdPartyNotices.txt` 和 Windows 构建目录的 `ThirdPartyNotices.txt`。

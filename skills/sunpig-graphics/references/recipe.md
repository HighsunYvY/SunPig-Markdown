# 输入、变换与图表约定

## 调用方式

脚本使用 Python 3.9 以上的标准库。示例从技能目录执行。输入保留原格式，配置为 UTF-8 JSON，已有输出目录为 `report/data`。

~~~sh
python3 scripts/sunpig_graphics.py inspect trainer_state.json --path log_history
python3 scripts/sunpig_graphics.py build trainer_state.json --spec plan.json --output report/data/train.json --base report
python3 scripts/sunpig_graphics.py verify trainer_state.json --spec plan.json --output report/data/train.json --markdown report/Report.md
~~~

`inspect` 只列字段及非敏感统计。`build` 先检查数据和图表参数，再创建快照、读回比对，在标准输出给出完整围栏。相同内容可以复用。已有文件内容不同则保留文件并报错。`verify` 从输入和配置重新计算，比较规范化快照字节，带 `--markdown` 时还核对完整围栏。

`--base` 指定 Markdown 所在目录。省略时默认使用快照目录，核对已有 Markdown 时默认使用该文档目录。快照放在该目录或普通子目录内，围栏只使用相对路径。每份快照最多 4 MiB、5 万行、256 列、25 万个单元格，完整表格限 32 列和 2 万个单元格。超限时按实验分组或目标列拆分，保留原始记录。

## 数据与配置

CSV 和 TSV 的第一行为表头。JSON 支持单个汇总对象、对象数组、首行表头的二维数组及点分路径下的上述结构。JSONL 每个非空行存一个记录对象。Trainer 的 `trainer_state.json` 通常用 `"path":"log_history"`。多份输入可先按同样的字段白名单，利用已有工具投影为临时宽表或长表，逐条带上来源代号和 run 身份。不要要求训练程序改变日志格式。

下例展示已有依据的 3 个观测值尾随均值。窗口长度只是示例。以字段名替换实际列名，`select` 逐列指定可输出内容。

~~~json
{
  "source": "trainer-dev",
  "path": "log_history",
  "constants": {"run": "r1", "seed": 7},
  "rowId": "event",
  "groupBy": ["run", "seed"],
  "derive": [{"op": "rolling_mean", "column": "loss", "window": 3, "as": "ma3"}],
  "select": ["run", "seed", "event", "step", "loss", "ma3", "eval_loss"],
  "units": {"step": "step"},
  "chart": {
    "type": "line", "x": "step", "y": ["loss", "ma3", "eval_loss"],
    "order": "input", "details": ["event", "seed"],
    "lines": {"loss": "faint", "ma3": "solid", "eval_loss": "dashed"}
  }
}
~~~

- `source` 是自定的非敏感来源代号。快照 `provenance` 保存它、处理配置、行数和使用的区间定义。快照 `rows` 只保存选中列。生成围栏中的 `source` 指向快照，`path` 固定为 `rows`。
- `constants` 只补充有依据、原表中不存在的常量。`rowId` 给原始数据记录从 1 开始编号，先于筛选。`where` 可写成 `{"split":"test","seed":7}`，所有字段均须匹配。`groupBy` 定义运算分组，`series` 定义图例分组，二者用途独立。
- 配置顶层的 `where` 在派生计算前筛选整个快照。`chart.where` 和 `panels[].where` 依次筛选展示行，用到的字段须在 `select` 中。父子条件冲突或筛选为空时会报错。共用表格按原行身份合并各子图的数据。
- JSON 没有记录的指标保留为缺键，跳过该次观测。显式 `null`、空字符串和空 CSV/TSV 单元格为缺口。`"N/A"` 表示指标无定义。零是有效数值。表格保留原始标识符，如 `"01"`。
- 如果项目明确约定分母为零时指标无定义，可用 `"formats":{"rate":{"undefinedWhenZero":"count"}}`。当 `count` 为零且 `rate` 为 `null` 时，表格与提示显示 `N/A`，快照与原始 TSV 仍保留 `null`。存在实测数值时会报告冲突。
- `units` 记录源数据单位。配置 `format: percent` 和 `format: pp` 都接受比例值，显示时乘 100。例如 0.034 显示为 3.4% 或 3.4 pp。已按百分数存储的 3.4 可用 `format: number` 搭配 `unit: "%"`。
- 一份快照使用 `chart` 指定单个图形，或用 `charts` 数组指定多张图。数据整理与图形选择分开。修改图型后保留同样的筛选和统计口径。

## 换色与核验

单击目标图，在「编辑代码」旁选「配色」。也可在对应围栏顶层写一次 `palette: blue-pink`（蓝粉渐变）或 `palette: sea-salt-coral`（默认海盐珊瑚）。所有子图共用这一项，`panels` 的各项和独立的 `chart table` 均不接受配色。蓝粉渐变按系列数取色，单系列柱形和条形按原分类顺序取色。包含正负值的热力图用粉色表示负值、蓝色表示正值，零值用中性色。

改现有配置时保留引号、缩进、注释及同名的列、筛选和字面文本。裸 CSV、TSV、Markdown 表格或 JSON 数组先整体放入 `data: |2-`，每行前加两个空格，原文保留末尾换行时用 `|2+`。在同级添加 `palette`，核对其余内容与原文一致。旧稿的 `auto`、`original`、`academic`、`morandi`、`morandi-vivid`、`google` 均按海盐珊瑚显示，阅读时保留源码。新计划只用现行两种名称。

计划中把 `"palette":"blue-pink"` 或 `"palette":"sea-salt-coral"` 写入 `chart` 或 `charts` 中的目标图。对脚本生成的围栏，`verify --markdown` 按实际配色核对，允许配色行位置和引号不同，其他内容仍逐字比对。省略配色等同海盐珊瑚。若只提示配色与计划不同，保留快照和作者的选择，在授权范围内只同步对应图的配色再复验。仅对快照执行 `verify` 无法确认文稿配色。

## 在正文中引用图表

为需要交叉引用的图形添加 `"caption":"图：训练损失 {#fig:loss}"`，正文写 `[@fig:loss]` 或 `[@page:fig:loss]`。表格使用 `"caption":"表：测试结果 {#tbl:scores}"` 和 `[@tbl:scores]`。沿用已有编号或标签，先在正文确认标签唯一。仅需显示图形时省略图注。

`view: both` 只有一个图注。若图、表需要分别编号，在同一个计划中用 `charts` 输出两个围栏。例如，下面两项共用一份经筛选的快照。示例字段和注释按实际任务替换。

~~~json
{
  "source":"eval-final",
  "select":["model","score"],
  "charts":[
    {"type":"column","x":"model","y":"score","digits":3,"caption":"图：各模型得分 {#fig:scores}"},
    {"type":"table","columns":["model","score"],"formats":{"score":{"digits":3}},"caption":"表：得分明细 {#tbl:scores}"}
  ]
}
~~~

`verify --markdown` 按 Markdown 文件的真实目录解析快照，并核对每个生成的围栏。若手工调整了图注或字段，先同步调整计划再验证。另用文稿技能预检标签、引用和相对资源。图形数据的 `where` 只控制显示，分享前也要检查快照中的其余行。

## 仅按已确认的定义计算

`derive` 是按顺序执行的规则数组。默认原样投影，派生列需另取名称并按需加入 `select`。这些写法各自独立。

| 规则对象 | 含义 |
| --- | --- |
| `{"op":"rolling_mean","column":"loss","window":50,"as":"ma50"}` | 每组按输入顺序计算含当前观测的完整窗口。缺键跳过，显式空值或无定义清空窗口，窗口不足省略结果。 |
| `{"op":"sd_bounds","mean":"score","sd":"sd","low":"lo","high":"hi"}` | 由已有均值和非负标准差计算均值 ± 1 SD。标为 `kind: sd`。 |
| `{"op":"unpack_interval","column":"ci95","low":"lo","high":"hi"}` | 将 JSON 中已有的两项数组按下界、上界顺序提取为两列。保留零值及零宽区间。需明确原数组是区间端点。 |
| `{"op":"ratio","numerator":"ok","denominator":"total","as":"acc"}` | 计数满足 0 ≤ 分子 ≤ 分母，且都是整数。0/0 写为 `"N/A"`。保留两个计数列供复核。 |
| `{"op":"difference","left":"new","right":"base","as":"delta"}` | 宽表同一行按左列减右列。 |
| `{"op":"paired_difference","arm":"arm","left":"new","right":"base","column":"score","as":"delta"}` | 长表按 `groupBy` 匹配同一样本、种子和划分，两组各需一条记录。结果含匹配键和可选的 `delta_left`、`delta_right`、`delta`。 |
| `{"op":"aggregate","metrics":{"n":{"op":"count"},"avg":{"op":"mean","column":"score"},"hits":{"op":"sum","column":"ok"}}}` | 每组收为一行，保留分组键与指定指标。`count` 统计行数，`mean` 和 `sum` 要求数值齐全。汇总后继续运算只能使用保留字段。 |

派生计算采用十进制，绘图结果按有限双精度数保存。直接绘图的原始数字无法按十进制往返时会报错。核对大编号时用分类轴。对已有比例做分数显示时，脚本按分子与分母检查原值，允许的相对误差为 1e-12。若正式汇总经过舍入，保留原值并单列分子、分母，待确认后再决定展示口径。

## 图形选择

除 `table` 外显式指定 `x`、`y`，后者为一列名或有序的列名数组。每个图形只用一套横轴和数值单位。散点图最多 9 个系列，其他常规图形最多 8 个系列。

| 数据用途 | `type` 与字段 |
| --- | --- |
| 过程、变化与关系 | `line`、`area`、`scatter`。宽表用多列 `y`，长表用 `series` 指向分组列。重复测量用 `order: input` 保留顺序并用 `details` 显示行号。数值横轴可用 `order: x`。 |
| 分组比较与构成 | `column`、`bar`、`pie`、`donut`。柱形保留零基线，`stacked: true` 需要各分量齐全且可加。面积图默认堆叠。扇区只接受一个非负数值列，最多八类。 |
| 统计区间 | `interval` 的 `x` 是分类，`y` 是单个中心值。折线带也用单个中心值。给出 `interval: {low: lo, high: hi, kind: sd, label: "±1 SD", style: bars}`。类型为 `ci`、`sd`、`se`、`range` 或 `bounds`。区间带用 `style: band`，可选 `unit`。 |
| 矩阵 | `heatmap`、`confusion` 使用 `x` 列类别和 `y: [行类别, 值]`。每个位置最多一条，混淆矩阵值为非负。未测量位置保留为空。 |
| 分布 | `histogram` 使用已分箱的 `x` 左界和 `y: [右界, 高度]`。明确频数、频率或密度。`box` 使用 `x` 分类和 `y: [下须, Q1, 中位数, Q3, 上须]`，保留原须线定义。 |
| 配对与时序 | `paired` 使用匿名唯一 `x` 及 `y: [前, 后]`。`timeline` 使用事件名和 `y: [起点, 终点]`，`series` 可指定泳道。用统一数值单位、日期或带时区的 ISO 时间。 |
| 正式表格 | `table` 指定 `columns`。图形也可用 `view: chart`、`table` 或 `both`，图表共用数据和显示格式。 |

`xScale` 可取 `linear`、`category` 或 `log`，`scale` 可取 `linear` 或 `log`。对数坐标只接受正值。`range` 应容纳全部相关观测、区间、参考线及必要的零基线。`markers` 只记录已有依据的坐标，如 `[{"x":100,"label":"评估开始"},{"y":0}]`。`panels` 可把不同单位的指标分开，示例为 `[{"title":"损失","y":"loss"},{"title":"准确率","y":"acc","range":[0,1]}]`，也可继承父级字段。线型可按列名或组名指定 `faint`、`solid`、`dashed` 或 `dotted`。

仅 `line`、`area` 和 `scatter` 的数值横轴支持 `xFormat`、`xDigits`、`xRange`。这些选项也可以在子图中指定。

- `xFormat` 可选 `number`、`percent` 或 `pp`。`xDigits` 是 0 到 9 的整数。后两种比例格式只在显示时乘 100，坐标、范围和参考线都沿用原始单位。例如覆盖率 0.235 用 `"xFormat":"percent","xDigits":1` 标为 23.5%，参考线仍写 `{"x":0.235}`。
- 工具会检查指定位数是否让横轴范围的两端显示相同。中间刻度取决于实际图宽，请在 SunPig 预览和目标纸张宽度下核对。遇到重复刻度时增加 `xDigits`，也可省略让渲染器自动选择。
- `xRange` 按递增顺序给出两个有限数值，须包含全部横轴观测和参考线。省略时横向定位的参考线须落在实际观测范围内。`xScale: log` 要求观测与范围下限都大于零。
- 同一指标跨组比较时，普通坐标图会自动对齐同类量纲的范围。需要完全确定上下限时，将能覆盖所有组的 `xRange` 和 `range` 写在父级。不同量纲或为查看微小差异而分设范围时，分别设置子图范围，用标题或轴标签说明单位与独立尺度。根据项目定义核实 `names`，例如按回合计数的 `cases` 显示为“回合数”。
- `phases` 只用于这三种图形的数值横轴。例如 `"phases":[{"from":0,"to":100,"label":"预热"},{"from":100,"to":500,"label":"训练"}]`。按作者给出的实际边界写 1 到 12 个有序、互不重叠的阶段，标签可省略。阶段须位于观测范围或指定的 `xRange` 内。保留没有定义阶段的空档。
- 散点图可用 `"size":"n"` 将独立的非负数值列映射到点的面积。零值显示为空心符号。为每个有观测值的点保留此列。同一字段跨子图共用大小比例。值相差过大、最小正值低于最大值的 1/289 时，请按组分别作图或去掉映射。

下例以 JSON 中的 `ci95: [下界, 上界]` 为输入。区间已由实验端计算。按实际定义填写区间说明、策略键和两幅图的范围。共享图例时保留相同的系列集合。散点图会对齐同一策略的符号与颜色，保留各自原始行顺序。重叠点可在悬浮时查看，聚焦图形后按左右键逐条核对。

~~~json
{
  "source": "policy-eval",
  "path": "tables",
  "derive": [{"op":"unpack_interval","column":"ci95","low":"lo","high":"hi"}],
  "select": ["domain","policy","seconds","rate","lo","hi","n"],
  "units": {"seconds":"s","rate":"ratio","lo":"ratio","hi":"ratio"},
  "chart": {
    "type":"scatter","series":"policy","x":"seconds","y":"rate",
    "details":["n"],"view":"both","sharedLegend":true,
    "xLabel":"时间（秒）","format":"percent","digits":1,
    "interval":{"low":"lo","high":"hi","kind":"ci","label":"95% CI"},
    "panels":[{"title":"A · 0–50%","where":{"domain":"A"},"range":[0,0.5]},
              {"title":"B · 0–20%","where":{"domain":"B"},"range":[0,0.2]}]
  }
}
~~~

同一列在多个子图中使用不同显示格式时，在父级 `formats` 中给出共用表格的精度、比例格式和单位。复制原始 TSV 保留字段名及原值。为防止电子表格自动执行公式或改写编号，疑似公式、长整数及前导零编号会加文本前缀。

同一方法在不同阈值下可具有相同覆盖率。下例按原始顺序连线，并在悬浮时保留阈值。

~~~json
{
  "type": "line", "where": {"seed": "01"}, "series": "method",
  "x": "coverage", "y": "proxy_failure_per_answered", "order": "input",
  "xFormat": "percent", "xDigits": 1, "xRange": [0, 1],
  "format": "percent", "digits": 1, "range": [0, 1],
  "details": ["threshold"],
  "panels": [{"title": "Domain A", "where": {"domain": "a"}},
             {"title": "Domain B", "where": {"domain": "b"}}]
}
~~~

以下配置供公式和计数都已核对的正式表格使用。列组按显示列的连续顺序指定，`digits` 可取 0 至 9，`best` 只在指标最优方向明确时启用。

~~~json
{
  "type": "table",
  "columns": ["run", "ok", "total", "acc", "delta"],
  "groups": {"计数": ["ok", "total"]},
  "formats": {
    "ok": {"digits": 0},
    "total": {"digits": 0},
    "acc": {"format": "fraction", "numerator": "ok", "denominator": "total", "best": "max"},
    "delta": {"format": "pp", "digits": 1}
  }
}
~~~

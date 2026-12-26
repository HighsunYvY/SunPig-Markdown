import { column, decimal, number, type Cell, type ColumnFormat, type Options, type Sheet } from "./data";

// In a plain data table there may be no x/y declaration. Keep identifiers
// and categorical codes unchanged unless the author formats them explicitly.
const identifier = /(?:^|[ _.-])(?:id|uid|uuid|index|code|key|label|class|group|category|name|step|epoch|seed|run)$|(?:编号|序号|标识|名称|类别|分类|标签|代码|分组|组别|种子)$/i;

export function isMeasure(o: Options, key: string): boolean {
  if (o.type === "table" && (identifier.test(key) || /(?:Id|ID)$/.test(key))) return false;
  // The first y field is the row category or the upper bin edge.
  if (!o.panels && (o.type === "confusion" || o.type === "heatmap" || o.type === "histogram"))
    return key === o.y?.[1];
  return o.y ? o.y.includes(key) : key !== o.x && key !== o.series && key !== o.size && !o.details?.includes(key);
}

export function configFor(o: Options, key: string): ColumnFormat {
  const own = o.formats && Object.hasOwn(o.formats, key) ? o.formats[key] : {};
  if (key === o.x && (o.xFormat || o.xDigits!==undefined))
    return {format:o.xFormat,digits:o.xDigits,...own};
  const bound = o.interval && (key === o.interval.low || key === o.interval.high);
  if (!bound && !isMeasure(o, key)) return own;
  // An interval shares its observation's scale, never its fraction counts.
  const measurement = bound && o.y?.length === 1 && o.formats && Object.hasOwn(o.formats, o.y[0])
    ? o.formats[o.y[0]] : undefined;
  const format = measurement?.format ?? o.format;
  return {
    format: bound && format === "fraction" ? undefined : format,
    digits: measurement?.digits ?? o.digits,
    unit: (bound && o.interval?.unit) || measurement?.unit || o.unit, ...own
  };
}

// Format the decimal and shift the percent point in one operation. Multiplying
// first can introduce a visible binary rounding error even for 0.29.
const printers = new Map<string, Intl.NumberFormat>();
export function numeric(n: number, percent: boolean, digits?: number) {
  const size = Math.abs(n) * (percent ? 100 : 1);
  if (!Number.isFinite(size)) throw Error("数值超出显示范围。");
  const scientific = size >= 1e15 || (digits === undefined && size > 0 && size < 1e-6);
  const key = [percent, digits, scientific].join("/");
  let printer = printers.get(key);
  if (!printer) {
    printer = new Intl.NumberFormat("en-US", {
      style: percent ? "percent" : "decimal", useGrouping: false,
      notation: scientific ? "scientific" : "standard",
      ...(digits === undefined ? {maximumSignificantDigits: 17}
        : {minimumFractionDigits: digits, maximumFractionDigits: digits})
    });
    printers.set(key, printer);
  }
  return printer.format(n).replace("E", "e");
}

function fraction(key: string, value: number, c: ColumnFormat, sheet?: Sheet, row?: Cell[]) {
  if (!sheet || !row || !c.numerator || !c.denominator || c.numerator === c.denominator)
    throw Error(`「${key}」需提供同一行的 numerator 和 denominator 两个不同字段。`);
  const read = (name: string) => {
    const raw = row[column(sheet.keys, name)]?.trim();
    if (!raw || raw === "N/A") throw Error(`「${key}」的分数字段「${name}」缺少数值。`);
    return {raw, n: number(raw, `「${name}」`)};
  };
  const a = read(c.numerator), b = read(c.denominator);
  if (!b.n) throw Error(`「${key}」的分母「${c.denominator}」不能为零。`);
  const ratio = a.n / b.n;
  // Relative tolerance avoids identifying tiny but nonzero metrics as zero.
  if (!Number.isFinite(ratio) || (ratio === 0 && a.n !== 0) ||
      Math.abs(value - ratio) > 1e-12 * Math.max(Math.abs(value), Math.abs(ratio)))
    throw Error(`「${key}」原值 ${value} 与 ${c.numerator}/${c.denominator}（${a.raw}/${b.raw}）不一致。`);
  return a.raw + "/" + b.raw;
}

export function formatCell(o: Options, key: string, value: Cell, sheet?: Sheet, row?: Cell[]): string {
  if (value === undefined) return "";
  const c = configFor(o, key);
  // An author can declare the exact denominator rule. Keep the source null
  // intact for raw TSV, and reject any attempt to suppress a recorded number.
  if (c.undefinedWhenZero && sheet && row) {
    const field = c.undefinedWhenZero;
    if (field === key) throw Error("无定义条件不能引用指标自身。");
    const raw = row[column(sheet.keys,field)];
    if (raw != null && raw !== "N/A" && number(raw,field) === 0) {
      if (value !== null && value !== "N/A")
        throw Error(`「${field}」为零，但「${key}」有实测值，请核对无定义条件。`);
      return "N/A";
    }
  }
  if (value === null) return "—";
  if (value.trim() === "N/A") return "N/A";

  if (!c.format && c.digits === undefined && !c.unit && !c.numerator) return value;
  // Outside a projected table, a caller may pass a raw category or the
  // implicit first-column x key. Never apply global precision to such labels.
  if ((!o.formats || !Object.hasOwn(o.formats, key)) && !o.y &&
      (key === (o.x ?? sheet?.keys[0]) || !decimal.test(value.trim()) || /^[-+]?(?:0\d|\d{16,}$)/.test(value.trim()))) return value;

  const n = number(value, `「${key}」`);
  const ratio = c.format === "fraction" || c.numerator ? fraction(key, n, c, sheet, row) : undefined;
  let text = value;
  if (c.format === "fraction") text = ratio!;
  else if (c.format === "percent" || c.format === "pp") {
    text = numeric(n, true, c.digits);
    if (c.format === "pp") text = text.replace(/%$/, " pp");
  } else if (c.digits !== undefined) text = numeric(n, false, c.digits);

  if (!c.unit || c.format === "percent" && c.unit === "%" || c.format === "pp" && c.unit === "pp") return text;
  return text + (c.unit === "%" ? "" : " ") + c.unit;
}

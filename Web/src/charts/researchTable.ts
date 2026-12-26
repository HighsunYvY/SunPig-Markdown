import { column, decimal, number, type Cell, type Options, type Sheet } from "./data";
import { configFor, formatCell, isMeasure } from "./formats";
import { html } from "./marks";
import { rename, yFields } from "./model";
import { childOptions } from "./source";

export function tableColumns(o: Options, sheet: Sheet): string[] {
  if (o.columns) return o.columns;
  if (o.type === "table") return sheet.keys;
  const fields = new Set([o.x ?? sheet.keys[0]]);
  if (o.series) fields.add(o.series);
  if (o.size) fields.add(o.size);
  for (const name of yFields(o, sheet.keys)) fields.add(name);
  if (o.interval) { fields.add(o.interval.low); fields.add(o.interval.high); }
  for (const name of o.details ?? []) fields.add(name);
  return [...fields];
}

function groupsFor(o: Options, keys: string[]) {
  const groups = new Map<string, string>();
  for (const [group, members] of Object.entries(o.groups ?? {})) {
    const first = keys.indexOf(members[0]);
    for (const [i, key] of members.entries()) {
      if (first < 0 || keys[first + i] !== key)
        throw Error(`表头组「${group}」须按显示顺序指定连续列，请检查 columns。`);
      if (groups.has(key)) throw Error(`「${key}」只能属于一个表头组。`);
      groups.set(key, group);
    }
  }
  return groups;
}

// Both views project original rows. Keep the unselected columns available
// for checking a fraction without requiring its components to be printed.
function project(o: Options, sheet: Sheet, visibleRows?: number) {
  const keys = tableColumns(o, sheet);
  if (visibleRows !== undefined && (keys.length > 32 || keys.length * visibleRows > 20_000))
    throw Error("数据表最多显示 32 列、2 万个单元格，请先筛选行或列。");
  if (keys.length * sheet.rows.length > 250_000) throw Error("所选数据超过 25 万个单元格，请筛选行或列。");
  const groups = groupsFor(o, keys);
  const metrics = new Set(o.panels ? [] : yFields(o, sheet.keys));
  const groupKeys = new Set([...Object.keys(o.where ?? {}),
    ...(o.panels ?? []).flatMap(p=>Object.keys(p.where ?? {}))]);
  const owners = new Map<string, Options>();
  const conflicts = new Set<string>();
  // A panel may define a different metric, unit, precision or horizontal
  // scale. Carry the actual field's display rules into the combined table.
  if (o.panels) for (const child of childOptions(o)) {
    child.x ??= sheet.keys[0];
    child.y = yFields(child, sheet.keys);
    const measures = child.y.filter(k => isMeasure(child,k));
    if (child.interval) measures.push(child.interval.low,child.interval.high);
    for (const k of measures) metrics.add(k);
    for (const key of new Set([child.x, child.series, child.size, ...child.y, ...measures])) {
      if (!key) continue;
      const previous = owners.get(key);
      if (previous && previous !== child) {
        const a = configFor(previous,key), b = configFor(child,key);
        if ((a.format ?? "number") !== (b.format ?? "number") || a.unit !== b.unit || a.digits !== b.digits)
          conflicts.add(key);
      } else owners.set(key,child);
    }
  }
  // The leading field conventionally labels rows. A one-column table or
  // an explicit per-column format can make that field a measure as well.
  const first = sheet.keys[0];
  if (o.type === "table" && (sheet.keys.length === 1 || o.formats && Object.hasOwn(o.formats, first)))
    metrics.add(first);
  for (const name of Object.keys(o.formats ?? {})) column(sheet.keys, name);

  const fields = keys.map(key => {
    const index = column(sheet.keys, key);
    const nested = sheet.nested?.get(index);
    const config = configFor(o, key);
    if (config.numerator) column(sheet.keys, config.numerator);
    if (config.denominator) column(sheet.keys, config.denominator);
    let numeric = true, measured = false, best: number | undefined;
    for (let i = 0; i < sheet.rows.length; ++i) {
      const row = sheet.rows[i];
      if (nested?.has(row)) throw Error(`「${key}」包含对象或数组，请选择普通列。`);
      const value = row[index]?.trim();
      if (value == null || value === "N/A") continue;
      measured = true;
      if (!decimal.test(value) || /^[-+]?(?:0\d|\d{16,}$)/.test(value)) numeric = false;
      if (config.best) {
        const n = number(value, `第 ${i + 1} 行「${key}」`);
        if (best === undefined || (config.best === "max" ? n > best : n < best)) best = n;
      }
    }
    if (o.type === "table" && !numeric) metrics.delete(key);
    return {key, index, label: rename(owners.get(key) ?? o, key), group: groups.get(key),
      numeric: numeric && measured && (index > 0 || metrics.has(key)),
      best, direction: config.best};
  });

  const options = {...o, y: [...metrics]};
  function displayRow(row: Cell[], i: number) {
    try {
      return fields.map(({key, index}) => {
        if (conflicts.has(key)) throw Error(`子图对「${key}」的显示格式不同，请在 formats 中为该列统一格式、单位和精度。`);
        const spec = owners.get(key) ?? options;
        const text = formatCell(spec,key,row[index],sheet,row);
        const category = groupKeys.has(key) || key === spec.series || key === spec.x && !spec.xFormat && spec.xDigits === undefined ||
          (spec.type === "heatmap" || spec.type === "confusion") && key === spec.y?.[0];
        return category && row[index] != null && text === row[index] ? rename(spec,text) : text;
      });
    } catch (error) {
      if (error instanceof Error) throw Error(`第 ${i + 1} 行${error.message}`);
      throw error;
    }
  }
  return {fields, displayRow, grouped: groups.size > 0};
}

export function researchTable(o: Options, sheet: Sheet, page?: {start: number; size: number}): HTMLTableElement {
  const {start, size} = page ?? {start: 0, size: sheet.rows.length};
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(size) || size < 1 || start < 0 || start >= sheet.rows.length)
    throw Error("表格页码超出数据范围。");
  const count = Math.min(size, sheet.rows.length - start);
  // Compute extrema on the full filtered sheet, but instantiate one page.
  const {fields, displayRow, grouped} = project(o, sheet, count);
  const rows = sheet.rows.slice(start, start + count).map((row, i) => displayRow(row, start + i));
  const table = html("table", "sp-data-table");
  if (o.title || o.caption) {
    const caption = table.createCaption();
    if (o.title) caption.append(html("span", "sp-chart-title", o.title));
    if (o.caption) caption.append(html("span", "sp-data-caption", o.caption));
  }

  // The shared A4 paginator repeats the complete table header above the
  // first body row. Keep both header levels in one native thead.
  const head = table.createTHead();
  const first = head.insertRow();
  const second = grouped ? head.insertRow() : first;
  fields.forEach(({label, numeric, group}, j) => {
    if (grouped && (!group || fields[j - 1]?.group !== group)) {
      const col = html("colgroup");
      col.span = group ? o.groups![group].length : 1;
      table.insertBefore(col, head);
      if (group) {
        const cell = html("th", "sp-col-group", group);
        cell.scope = "colgroup";
        cell.colSpan = col.span;
        first.append(cell);
      }
    }
    const th = html("th", numeric ? "sp-number" : "", label);
    th.scope = "col";
    if (grouped && !group) th.rowSpan = 2;
    (group ? second : first).append(th);
  });

  const body = table.createTBody();
  rows.forEach((values, i) => {
    const tr = body.insertRow();
    tr.setAttribute("data-row", String(start + i));
    fields.forEach(({index, numeric, best, direction}, j) => {
      const raw = sheet.rows[start + i][index];
      const td = html("td", numeric ? "sp-number" : "", values[j]);
      if (raw == null || raw.trim() === "N/A") {
        td.classList.add("sp-unavailable");
        td.title = raw === undefined ? "无记录" : values[j] === "N/A" ? "指标无定义 (N/A)" : "空值 (null)";
        td.setAttribute("aria-label", td.title);
      } else {
        if (raw !== values[j]) td.title = raw;
        if (best !== undefined && Number(raw) === best) {
          td.classList.add("sp-best");
          td.setAttribute("aria-description", direction === "max" ? "列最大值" : "列最小值");
        }
      }
      tr.append(td);
    });
  });
  return table;
}

// Protect spreadsheet paste even when a header or a label is untrusted.
// Keep ordinary signed numbers numeric. Quote embedded tabs and newlines.
function field(text: string): string {
  const start = text.replace(/^[\s\p{Cc}\p{Cf}]+/u, "");
  if ((/^[=+\-@＝＋－＠]/.test(start) && !decimal.test(start.replace(/%$/, ""))) ||
      /^[-+]?(?:0\d+|\d{16,}|\d+\/\d+)$/.test(start)) text = "'" + text;
  return /["\t\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

export function tsv(o: Options, sheet: Sheet, raw: boolean): string {
  const {fields, displayRow} = project(o, sheet);
  const headers = fields.map(({key, label, group}) => raw ? key : group ? group + " / " + label : label);
  const lines = [headers.map(field).join("\t")];
  sheet.rows.forEach((row, i) => {
    const values = raw ? fields.map(({index}) => row[index] === undefined ? "" : String(row[index])) : displayRow(row, i);
    lines.push(values.map(field).join("\t"));
  });
  return lines.join("\n");
}

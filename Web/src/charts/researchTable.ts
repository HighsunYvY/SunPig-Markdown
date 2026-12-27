import { compute } from "../layoutBridge";
import { column, type Cell, type Options, type Sheet } from "./data";
import { configFor, formatCell } from "./formats";
import { html } from "./marks";
import { rename } from "./model";

type ColumnPlan = {numeric:boolean;best?:number;group?:string;owners:number[];category:boolean;conflict:boolean};
const projections=new WeakMap<Sheet,ColumnPlan[]>();

// Resolve the complete data set once. Paging the table and copying a selection
// must agree on group membership and the highlighted best observation.
export async function prepareTableData(o:Options,sheet:Sheet) {
  const columns=o.tableKeys ?? o.columns ?? sheet.keys;
  if (columns.length*sheet.rows.length>250_000) throw Error("所选数据超过 25 万个单元格，请筛选行或列。");
  const best=columns.map(key=>configFor(o,key).best);
  const values=columns.map(key=>{
    const index=column(sheet.keys,key);
    return sheet.rows.map(row=>row[index]);
  });
  const panels=(o.panels??[o]).map(p=>({type:p.type,x:p.x,y:p.y,series:p.series,size:p.size,interval:p.interval,
    xFormat:p.xFormat,xDigits:p.xDigits,filters:p.where??{},bindings:p.bindings}));
  const first=sheet.keys[0];
  const firstIsMeasure=o.type==="table" && (sheet.keys.length===1 || Object.hasOwn(o.formats??{},first));
  projections.set(sheet,await compute<ColumnPlan[]>("table",{columns,groups:o.groups??{},best,values,panels,first,firstIsMeasure}));
}

// Both views project original rows. Keep the unselected columns available
// for checking a fraction without requiring its components to be printed.
function project(o: Options, sheet: Sheet, visibleRows?: number) {
  const keys = o.tableKeys ?? o.columns ?? sheet.keys;
  if (visibleRows !== undefined && (keys.length > 32 || keys.length * visibleRows > 20_000))
    throw Error("数据表最多显示 32 列、2 万个单元格，请先筛选行或列。");
  if (keys.length * sheet.rows.length > 250_000) throw Error("所选数据超过 25 万个单元格，请筛选行或列。");
  const plans = projections.get(sheet);
  if (!plans) throw Error("表格测量尚未完成。");
  const panels=o.panels ?? [o];
  const fields = keys.map((key,k) => {
    const index = column(sheet.keys, key);
    const nested = sheet.nested?.get(index);
    const config = configFor(o, key);
    if (nested && sheet.rows.some(row=>nested.has(row))) throw Error("「"+key+"」包含对象或数组，请选择普通列。");
    const {best,numeric,group,owners,category,conflict}=plans[k];
    if (conflict) throw Error("子图对「"+key+"」的显示格式不同，请在 formats 中为该列统一格式、单位和精度。");
    const sources=owners.map(i=>panels[i]), spec=sources[0]??o;
    return {key,index,label:rename(spec,key),group,numeric,best,direction:config.best,sources,spec,category};
  });
  function displayRow(row: Cell[]) {
    return fields.map(({key,index,spec,sources,category})=>{
      const source=sources.find(p=>p.labels?.get(key)?.has(row))??(o.labels?.get(key)?.has(row)?o:spec);
      const text=formatCell(source,key,row[index],row);
      return category && row[index]!=null && text===row[index] ? rename(spec,text) : text;
    });
  }
  return {fields, displayRow, grouped: plans.some(p=>p.group!==undefined)};
}

export function researchTable(o: Options, sheet: Sheet, page?: {start: number; size: number}): HTMLTableElement {
  const {start, size} = page ?? {start: 0, size: sheet.rows.length};
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(size) || size < 1 || start < 0 || start >= sheet.rows.length)
    throw Error("表格页码超出数据范围。");
  const count = Math.min(size, sheet.rows.length - start);
  // Compute extrema on the full filtered sheet, but instantiate one page.
  const {fields, displayRow, grouped} = project(o, sheet, count);
  const rows = sheet.rows.slice(start, start + count).map(displayRow);
  const table = html("table", "sp-data-table");
  if (o.title || o.caption) {
    const caption = table.createCaption();
    if (o.title) caption.append(html("span", "sp-chart-title", o.title));
    if (o.caption) caption.append(html("span", "sp-data-caption", o.caption));
  }

  // The shared paginator repeats the complete table header above the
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

export function tsv(o:Options,sheet:Sheet,raw:boolean) {
  const {fields,displayRow}=project(o,sheet);
  const headers=fields.map(({key,label,group})=>raw?key:group?group+" / "+label:label);
  const rows=sheet.rows.map(row=>raw?fields.map(({index})=>row[index]===undefined?"":String(row[index])):displayRow(row));
  return compute<string>("tsv",{rows:[headers,...rows]});
}

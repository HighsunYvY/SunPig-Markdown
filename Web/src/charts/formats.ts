import type { Cell, ColumnFormat, Options } from "./data";

export function isMeasure(o:Options,key:string) {
  return !!o.bindings && Object.hasOwn(o.bindings,key) && o.bindings[key].measure;
}

export function configFor(o:Options,key:string):ColumnFormat {
  if (o.bindings && Object.hasOwn(o.bindings,key)) return o.bindings[key];
  return o.formats && Object.hasOwn(o.formats,key) ? o.formats[key] : {};
}

export function formatCell(o:Options,key:string,value:Cell,row?:Cell[]):string {
  if (value===undefined) return "";
  const label=row && o.labels?.get(key)?.get(row);
  return label ?? (value===null ? "—" : value.trim()==="N/A" ? "N/A" : value);
}

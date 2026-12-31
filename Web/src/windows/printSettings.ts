import type { PDFLayout } from "../layout";
import { invoke } from "./bridge";

const papers = { A4: [210, 297], A3: [297, 420], Letter: [215.9, 279.4] } as const;
export const folios = { automatic: "跟随样式", center: "居中", right: "靠右", hidden: "隐藏" };
export type Style = PDFLayout["style"];
export type Format = NonNullable<PDFLayout["format"]> & { paper: keyof typeof papers; landscape: boolean };
export type Preset = { name: string; format: Format };
type Info = NonNullable<PDFLayout["info"]>;
type Settings = Record<Style, Format> & {
  style: Style; zoom: number; sourceFont: string; hints: boolean; facing: boolean; info: Info;
};

// Keep millimetres and the preset exchange fields in sync with ReportSettings.swift.
export function defaults(style: Style): Format {
  const academic = style === "academic", margin = academic ? 30 : 18;
  return {
    style, paper: "A4", landscape: false,
    margins: { top: margin, right: margin, bottom: margin, left: margin },
    pageNumber: "automatic", hideFirst: false, chapterLevel: 0,
    contentsLevel: academic ? 3 : 0, cover: academic, english: "", chinese: "",
    points: academic ? 12 : 10.5, leading: 0, headingScale: 1,
    paragraphBefore: 0, paragraphAfter: academic ? 0 : 10.5, indent: academic,
    justify: academic, compactTable: false, compress: false,
  };
}

export function dimensions(format: Format) {
  const { margins, landscape } = format;
  const [w, h] = papers[format.paper];
  const sheetWidth = landscape ? h : w, sheetHeight = landscape ? w : h;
  return {
    sheetWidth, sheetHeight,
    widthMM: sheetWidth - margins.left - margins.right,
    heightMM: sheetHeight - margins.top - margins.bottom,
  };
}

export function layoutFor(settings: Settings, request: number, compact: boolean): PDFLayout {
  const { style, info, zoom, sourceFont, hints, facing } = settings;
  const format = structuredClone(settings[style]);
  return { style, request, compact, ...dimensions(format), format, info: { ...info },
    zoom, sourceFont, hints, facing };
}

type RecordValue = Record<string, unknown>;
const record = (v: unknown): v is RecordValue => typeof v === "object" && !!v && !Array.isArray(v);
const isStyle = (v: unknown): v is Style => v === "original" || v === "academic";
const within = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && v >= min && v <= max;
export const validFont = (v: unknown): v is string => typeof v === "string" &&
  new TextEncoder().encode(v).length <= 240 && !/["\\{};<>\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(v);
let families: Promise<string[]> | undefined;
export function installedFonts() {
  return families ??= invoke<string[]>("list_fonts")
    .then(names => [...new Set(names.filter(name => name && validFont(name)))].sort((a, b) => a.localeCompare(b)))
    .catch(() => []);
}

export type Option = "win.autosave" | "win.rememberExport" | "win.autoUpdate";
export function option(key: Option) {
  const value = localStorage.getItem(key);
  return key === "win.autoUpdate" ? value !== "false" : value === "true";
}

export function setOption(key: Option, value: boolean) {
  localStorage.setItem(key, String(value));
  window.dispatchEvent(new Event("winOptionsChanged"));
}

const clean = (v: unknown, limit = 120) =>
  typeof v === "string" ? v.replace(/[\r\n\0]/g, "").slice(0, limit) : "";

// Copy known properties only. An imported layout never carries paths or author data.
function decodeFormat(value: unknown): Format | undefined {
  if (!record(value) || !isStyle(value.style) || !record(value.margins) ||
      typeof value.paper !== "string" || !Object.hasOwn(papers, value.paper) ||
      typeof value.pageNumber !== "string" || !Object.hasOwn(folios, value.pageNumber) ||
      !validFont(value.english) || !validFont(value.chinese) ||
      !within(value.points, 8, 18) || !within(value.headingScale, 0.8, 1.5) ||
      !(value.leading === 0 || within(value.leading, 1.2, 2.5)) ||
      !within(value.paragraphBefore, 0, 32) || !within(value.paragraphAfter, 0, 32) ||
      !within(value.chapterLevel, 0, 2) || !Number.isInteger(value.chapterLevel) ||
      !within(value.contentsLevel, 0, 4) || !Number.isInteger(value.contentsLevel)) return;
  const format = defaults(value.style);
  for (const key of ["top", "bottom", "left", "right"] as const) {
    const n = value.margins[key];
    if (!within(n, 6, 60)) return;
    format.margins[key] = n;
  }
  for (const key of Object.keys(format)) {
    if (key === "margins") continue;
    if (typeof value[key] !== typeof format[key as keyof Format]) return;
    Object.assign(format, { [key]: value[key] });
  }
  for (const key of ["autoLandscape","pageNotes","floatFigures","balancePages"] as const)
    if (typeof value[key] === "boolean") format[key] = value[key];
  if (value.minimumLines===2 || value.minimumLines===3) format.minimumLines=value.minimumLines;
  const s = value.strategy;
  if (s==="balanced" || s==="strict" || s==="compact" || s==="publication") format.strategy=s;
  if (format.compress && (value.imagePPI === 150 || value.imagePPI === 300)) format.imagePPI = value.imagePPI;
  return format;
}

export function decodePreset(value: unknown): Preset | undefined {
  if (!record(value) || value.version !== 1) return;
  const format = decodeFormat(value.format);
  if (format) return { name: clean(value.name, 48).trim() || "导入的预设", format };
}

const historyKey = "sunpig.reports.v1", presetsKey = "sunpig.personalLayouts.v1";
const fileKey = (path: unknown) => typeof path === "string" ? path.replaceAll("/", "\\").toLowerCase() : "";
function list(key: string): RecordValue[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) || "[]");
    if (Array.isArray(value)) return value.filter(record);
  } catch { /* Keep the editor usable if preferences are unavailable. */ }
  return [];
}

export const presets = () => list(presetsKey).map(decodePreset).filter((p): p is Preset => !!p);
export const storePresets = (items: Preset[]) =>
  localStorage.setItem(presetsKey, JSON.stringify(items.map(item => ({ version: 1, ...item }))));

export function settingsFor(file: string | null, draft?: unknown): Settings {
  const key = fileKey(file || (typeof draft === "string" ? draft : null));
  const saved = record(draft) ? draft : key ? list(historyKey).find(entry => entry.file === key) : undefined;
  const info: RecordValue = record(saved?.info) ? saved.info : {};
  const original = decodeFormat(saved?.original), academic = decodeFormat(saved?.academic);
  return {
    style: isStyle(saved?.style) ? saved.style : localStorage.getItem("win.pdfStyle") === "academic" ? "academic" : "original",
    original: original?.style === "original" ? original : defaults("original"),
    academic: academic?.style === "academic" ? academic : defaults("academic"),
    info: { title: clean(info.title, 240), author: clean(info.author), date: clean(info.date, 48),
      header: clean(info.header), footer: clean(info.footer) },
    zoom: within(saved?.zoom, 0.75, 1.8) ? saved.zoom : 1,
    sourceFont: validFont(saved?.sourceFont) ? saved.sourceFont : "",
    hints: saved?.hints === true,
    facing: saved?.facing === true,
  };
}

export function storeSettings(file: string | null, settings: Settings) {
  if (!file) return;
  const key = fileKey(file);
  const previous = list(historyKey).filter(item => item.file !== key).slice(0, 255);
  localStorage.setItem(historyKey, JSON.stringify([{ file: key, ...settings }, ...previous]));
}

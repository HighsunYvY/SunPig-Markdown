export type PrintFormat = {
  style: "original" | "academic";
  margins: { top: number; right: number; bottom: number; left: number };
  pageNumber: "automatic" | "right" | "center" | "hidden";
  hideFirst: boolean;
  chapterLevel: number;
  contentsLevel: number;
  cover: boolean;
  english: string;
  chinese: string;
  points: number;
  leading: number;
  headingScale: number;
  paragraphBefore: number;
  paragraphAfter: number;
  indent: boolean;
  justify: boolean;
  compactTable: boolean;
  compress: boolean;
};
export type PDFLayout = {
  style: "original" | "academic";
  request: number;
  widthMM: number;
  heightMM: number;
  compact: boolean;
  sheetWidth: number;
  sheetHeight: number;
  format?: PrintFormat;
  info?: Record<"title" | "author" | "date" | "header" | "footer", string>;
  chartPlaceholders?: boolean;
  hints?: boolean;
  facing?: boolean;
  zoom?: number;
  sourceFont?: string;
};

const family = (name: string) => (name ? '"' + name.replace(/["\\\r\n]/g, "") + '", ' : "");
function fonts(f: PrintFormat, academic: boolean) {
  // A custom CJK family may contain Latin glyphs too. Keep the selected
  // Latin face first and preserve the built-in fallback stack after both.
  const latin = family(f.english) || (academic ? "KaTeX_Main, " : '"OpenAI Sans", ');
  return (
    latin +
    family(f.chinese) +
    (academic
      ? '"FZShuSong-Z01","Songti SC","STSong",serif'
      : '-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif')
  );
}

export function screenLayout(reader: HTMLElement, layout: PDFLayout) {
  const root = document.documentElement.style;
  root.setProperty("--paper-width", layout.widthMM + "mm");
  root.setProperty("--paper-height", layout.heightMM + "mm");
  root.setProperty("--source-face", family(layout.sourceFont || "") + "var(--mono)");
  const pdf = document.documentElement.dataset.mode === "pdf";
  const f = layout.format;
  const zoom = pdf ? 1 : layout.zoom || 1;
  // Zoom is for reading and source text only. Never change the coordinate
  // system CodeMirror uses to find the IME window or the insertion caret.
  reader.style.zoom = String(zoom);
  root.setProperty("--source-size", 13 * zoom + "px");
  root.setProperty("--source-height", 21 * zoom + "px");
  for (const element of [reader, document.getElementById("editor")!]) {
    if (!pdf && f && layout.style === "original") {
      element.style.setProperty("--sans", fonts(f, false));
      element.style.setProperty("--leading", (f.leading || 24 / 14) * f.points + "pt");
      element.style.fontSize = f.points + "pt";
      element.style.setProperty("--head-factor", String((f.headingScale * f.points) / 10.5));
    } else {
      for (const key of ["--sans", "--leading", "font-size", "--head-factor"]) element.style.removeProperty(key);
    }
  }
}

export function styleArticle(article: HTMLElement, layout: PDFLayout, print: boolean) {
  const f = layout.format,
    academic = print && layout.style === "academic";
  for (const key of [
    "font-size",
    "font-family",
    "line-height",
    "--gap",
    "--head-factor",
    "--paragraph-before",
    "--paragraph-after",
    "--indent",
    "--align",
    "--bold-serif",
  ])
    article.style.removeProperty(key);
  article.classList.remove("sp-formatted", "sp-tight");
  if (!f || (!print && layout.style !== "original")) return;
  article.classList.add("sp-formatted");
  article.classList.toggle("sp-tight", f.compactTable);
  const style = article.style;
  style.fontFamily = fonts(f, academic);
  if (academic && (f.chinese || f.english)) style.setProperty("--bold-serif", fonts(f, true));
  style.fontSize = f.points + "pt";
  style.lineHeight = (f.leading || (academic ? 1.6 : 24 / 14)) * f.points + "pt";
  style.setProperty("--head-factor", String((f.headingScale * f.points) / (academic ? 11 : 10.5)));
  style.setProperty("--paragraph-before", f.paragraphBefore + "pt");
  style.setProperty("--paragraph-after", f.paragraphAfter + "pt");
  style.setProperty("--indent", f.indent ? "2em" : "0");
  style.setProperty("--align", f.justify ? "justify" : "left");
  if (!academic) style.setProperty("--gap", f.paragraphAfter + "pt");
}

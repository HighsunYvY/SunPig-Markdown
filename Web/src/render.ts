import MarkdownIt, { type Token } from "markdown-it";
import { isMap, isScalar, parseDocument } from "yaml";
import katex from "katex";
import "katex/dist/katex.min.css";
import footnotes from "markdown-it-footnote";
import definitions from "markdown-it-deflist";
import { widthSuffix } from "./imageSize";

export type Heading = { id?: string; line: number; level: number; title: string; excerpt: string };

const md = new MarkdownIt({ html: false, linkify: true, typographer: false });
const escapeHTML = md.utils.escapeHtml;
md.use(footnotes).use(definitions);
// Keep generated targets out of the namespace of heading slugs. A footnote
// can have several backlinks but its visible number stays constant.
md.renderer.rules.footnote_anchor_name = (tokens, i) => ":" + (Number(tokens[i].meta?.id) + 1);
md.renderer.rules.footnote_caption = (tokens, i) => "[" + (Number(tokens[i].meta?.id) + 1) + "]";

// References are tokens, not string substitutions on HTML. Literal code,
// escaped brackets and ordinary Markdown links remain intact.
md.inline.ruler.before("link", "report_reference", (state, silent) => {
  if (state.linkLevel || !state.src.startsWith("[@", state.pos)) return false;
  const match = /^\[@((?:fig|tbl|eq|sec|page):[\p{L}\p{N}_.:-]{1,120})\](?![\[(])/u.exec(
    state.src.slice(state.pos, Math.min(state.posMax, state.pos + 132)));
  if (!match) return false;
  if (!silent) state.push("report_reference", "a", 0).content = match[1];
  state.pos += match[0].length;
  return true;
});
md.renderer.rules.report_reference = (tokens, i) => {
  const id = escapeHTML(tokens[i].content);
  const href = id.replace(/^page:/, "");
  return '<a class="sp-reference-link" data-ref="' + id + '" href="#' + href + '">[@' + id + ']</a>';
};

// Keep image resolution behind the document-scoped native scheme handler. Only
// the native side knows the file's parent directory and can resolve symlinks.
function imageURL(src: string): string | null {
  if (/^data:/i.test(src)) {
    return src.length <= 2_800_000 && /^data:image\/(?:png|gif|jpe?g|webp);base64,[\w+/]+={0,2}$/i.test(src)
      ? src : null;
  }
  let path: string;
  try {
    path = decodeURIComponent(src.split(/[?#]/, 1)[0] ?? "");
  } catch {
    return null;
  }
  if (!path || path.startsWith("/") || /[:\\\x00-\x1f]/.test(path)) return null;
  if (path.split("/").some(part => part === "..")) return null;
  return "sunpig-asset://local/" + encodeURIComponent(path);
}

md.renderer.rules.image = (tokens, i) => {
  const image = tokens[i]!;
  const description = plainText(image);
  const size = widthSuffix.exec(description);
  const label = size ? description.slice(0, size.index) : description;
  const align = /\|(left|center|right)$/.exec(label);
  const alt = escapeHTML(align ? label.slice(0, align.index) : label);
  const src = imageURL(String(image.attrGet("src") ?? ""));
  if (!src) return '<span class="image-placeholder">[' + (alt || "图片不可用") + "]</span>";
  const width = size ? ' width="' + size[1] + '"' : "";
  return '<img src="' + escapeHTML(src) + '" alt="' + alt + '"' + width + (align ? ' data-align="' + align[1] + '"' : "") + '>';
};

md.renderer.rules.link_open = (tokens, i, options, _env, renderer) => {
  const href = String(tokens[i]!.attrGet("data-local-link") ?? tokens[i]!.attrGet("href") ?? "");
  if (tokens[i]!.info === "auto") tokens[i]!.attrSet("data-autolink", "");
  // Links never navigate the document's own file origin. The native navigation
  // delegate handles explicit HTTP(S) and mail links opened by the reader.
  if (href && !/^(?:#|[a-z][a-z0-9+.-]*:|[\\/])/i.test(href)) {
    tokens[i].attrSet("data-local-link", href);
    tokens[i].attrSet("href", "#");
    return renderer.renderToken(tokens, i, options);
  }
  return /^(?:#|https?:\/\/|mailto:)/i.test(href)
    ? renderer.renderToken(tokens, i, options) : "<a>";
};

// With raw HTML disabled, the only markup injected into prose is produced by
// these fixed render rules, KaTeX (untrusted mode), and Shiki.
md.inline.ruler.before("escape", "math_inline", (state, silent) => {
  const { src, pos, posMax } = state;
  const dollar = src[pos] === "$";
  if (!dollar && !src.startsWith("\\(", pos)) return false;
  const begin = pos + (dollar ? 1 : 2);
  if (begin >= posMax || (dollar && (src[pos - 1] === "$" || /[\s$]/.test(src[begin]!)))) return false;
  for (let p = begin; p < Math.min(posMax, begin + 16_384) && src[p] !== "\n"; ++p) {
    if (dollar ? src[p] === "$" : src.startsWith("\\)", p)) {
      if (p === begin || (dollar && (/\s/.test(src[p - 1]!) || /[\d$]/.test(src[p + 1] ?? "")))) return false;
      if (!silent) state.push("math_inline", "span", 0).content = src.slice(begin, p);
      state.pos = p + (dollar ? 1 : 2);
      return true;
    }
    if (src[p] === "\\") ++p;
  }
  return false;
});

// A single, top-level comment can request a PDF break. Code examples,
// quoted text and arbitrary HTML remain literal Markdown content.
md.block.ruler.before("fence", "page_break", (state, start, _end, silent) => {
  if (state.level || state.sCount[start]! >= 4) return false;
  const from = state.bMarks[start]! + state.tShift[start]!;
  if (state.src.charCodeAt(from) !== 60 ||
      state.src.slice(from, state.eMarks[start]).trimEnd() !== "<!-- pagebreak -->") return false;
  if (silent) return true;
  const token = state.push("page_break", "div", 0);
  token.block = true;
  token.map = [start, start + 1];
  state.line = start + 1;
  return true;
}, { alt: ["paragraph"] });
md.renderer.rules.page_break = () => '<div class="pdf-break" hidden></div>\n';

md.block.ruler.before("fence", "math_block", (state, start, end, silent) => {
  if (state.sCount[start]! - state.blkIndent >= 4) return false;
  const line = (n: number) => state.src.slice(state.bMarks[n]! + state.tShift[n]!, state.eMarks[n]);
  const first = line(start).trimEnd();
  const closer = first.startsWith("$$") ? "$$" : first.startsWith("\\[") ? "\\]" : "";
  if (!closer) return false;
  let last = start;
  let content = "";
  if (first.length > 4 && first.endsWith(closer)) {
    content = first.slice(2, -2);
  } else if (first.length === 2) {
    for (++last; last < end; ++last) {
      if (state.sCount[last]! < state.blkIndent && !state.isEmpty(last)) return false;
      if (line(last).trimEnd() === closer) break;
    }
    if (last === end) return false;
    content = state.getLines(start + 1, last, state.blkIndent, false);
  }
  if (!content.trim()) return false;
  if (!silent) {
    const token = state.push("math_block", "div", 0);
    token.block = true;
    token.map = [start, last + 1];
    token.content = content;
    state.line = last + 1;
  }
  return true;
}, { alt: ["paragraph", "reference", "blockquote", "list"] });

// A size bound matters more than the number of entries for a long
// report with code listings. Never retain the generated HTML of huge blocks.
const fragments = new Map<string, string>();
let cachedUnits = 0;
function cached(key: string, render: () => string): string {
  const hit = fragments.get(key);
  if (hit !== undefined) return hit;
  const result = render();
  const size = key.length + result.length;
  if (size > 180_000) return result;
  while (cachedUnits + size > 1_000_000 || fragments.size >= 512) {
    const first = fragments.keys().next().value;
    if (first === undefined) break;
    cachedUnits -= first.length + fragments.get(first)!.length;
    fragments.delete(first);
  }
  fragments.set(key, result);
  cachedUnits += size;
  return result;
}

export function renderFormula(source: string, displayMode: boolean): string {
  return katex.renderToString(source, {
    displayMode, trust: false, throwOnError: true, strict: "ignore",
    maxExpand: 500, maxSize: 32,
  });
}

function formula(source: string, displayMode: boolean): string {
  const fallback = () => "<code>" + escapeHTML(source) + "</code>";
  if (source.length > 16_384) return fallback();
  return cached((displayMode ? "display:" : "math:") + source, () => {
    try {
      return renderFormula(source, displayMode);
    } catch {
      return fallback();
    }
  });
}
md.renderer.rules.math_inline = (tokens, i) =>
  '<span class="math-inline">' + formula(tokens[i]!.content, false) + "</span>";
md.renderer.rules.math_block = (tokens, i) => {
  const body = tokens[i].content;
  const key = /\\label\{(eq:[\p{L}\p{N}_.-]{1,112})\}\s*$/u.exec(body);
  return '<div class="math-block"' + sourceLine(tokens[i]) +
    (key ? ' id="' + key[1] + '"' : "") + ">" + formula(key ? body.slice(0, key.index) : body, true) + "</div>\n";
};

const grammars = {
  python: () => import("@shikijs/langs/python"),
  swift: () => import("@shikijs/langs/swift"),
  javascript: () => import("@shikijs/langs/javascript"),
  typescript: () => import("@shikijs/langs/typescript"),
  shellscript: () => import("@shikijs/langs/shellscript"),
  c: () => import("@shikijs/langs/c"),
  cpp: () => import("@shikijs/langs/cpp"),
  java: () => import("@shikijs/langs/java"),
  rust: () => import("@shikijs/langs/rust"),
  go: () => import("@shikijs/langs/go"),
  sql: () => import("@shikijs/langs/sql"),
  json: () => import("@shikijs/langs/json"),
  yaml: () => import("@shikijs/langs/yaml"),
  html: () => import("@shikijs/langs/html"),
  css: () => import("@shikijs/langs/css"),
};
export const languages = Object.keys(grammars);
type Language = keyof typeof grammars;
const aliases = new Map<string, Language>([
  ["js", "javascript"], ["ts", "typescript"], ["py", "python"], ["yml", "yaml"],
  ["zsh", "shellscript"], ["sh", "shellscript"], ["shell", "shellscript"],
  ["bash", "shellscript"], ["c++", "cpp"], ["rs", "rust"], ["golang", "go"],
]);

function language(info: string, content: string): Language | undefined {
  if (content.length > 32_768 || content.split("\n").some(line => line.length > 2048)) return;
  const name = info.trim().split(/\s+/, 1)[0]?.toLowerCase() ?? "";
  return aliases.get(name) ?? (Object.hasOwn(grammars, name) ? name as Language : undefined);
}

async function loadHighlighter() {
  const [{ createHighlighterCore }, { createJavaScriptRegexEngine }, light, dark] = await Promise.all([
    import("shiki/core"), import("shiki/engine/javascript"),
    import("@shikijs/themes/github-light"), import("@shikijs/themes/github-dark"),
  ]);
  return createHighlighterCore({ themes: [light.default, dark.default], langs: [], engine: createJavaScriptRegexEngine() });
}
let loading: ReturnType<typeof loadHighlighter> | undefined;
let highlighter: Awaited<ReturnType<typeof loadHighlighter>> | undefined;
const pending = new Map<Language, Promise<void>>();
const loaded = new Set<Language>();
function loadLanguage(lang: Language): Promise<void> {
  if (pending.has(lang)) return pending.get(lang)!;
  const request = (async () => {
    try {
      const engine = await (loading ??= loadHighlighter());
      await engine.loadLanguage(grammars[lang]());
      highlighter = engine;
      loaded.add(lang);
    } catch {
      // A missing grammar must never make the report unprintable.
    }
  })();
  pending.set(lang, request);
  return request;
}

// Editor widgets render synchronously. The caller can invalidate just those
// visible widgets after a local grammar finishes loading.
export async function warmCode(source: string): Promise<boolean> {
  const info = /^[ \t]{0,3}(?:\x60{3,}|~{3,})([^\r\n]+)/.exec(source)?.[1];
  const lang = info && language(info, source);
  if (!lang || loaded.has(lang)) return false;
  await loadLanguage(lang);
  return loaded.has(lang);
}

function sourceLine(token: Token): string {
  return token.map ? ' data-line="' + (token.map[0] + 1) + '"' : "";
}

md.renderer.rules.fence = md.renderer.rules.code_block = (tokens, i) => {
  const token = tokens[i]!;
  const code = token.content.replace(/\n$/, "");
  if (token.type === "fence" && /^mermaid$/i.test(token.info.trim()) && token.map &&
      token.map[1] - token.map[0] === 2 + (token.content ? code.split("\n").length : 0)) {
    return '<template class="sp-diagram-source"' + sourceLine(token) + '>' + escapeHTML(code) + '</template>\n';
  }
  const chart = token.type === "fence" && /^chart(?:\s+([a-z]+))?$/.exec(token.info.trim());
  // markdown-it also accepts an unclosed fence at EOF. Keep the unfinished
  // block readable as code rather than consuming the rest of the report.
  if (chart && token.map && token.map[1] - token.map[0] === 2 +
      (token.content ? code.split("\n").length : 0)) {
    return '<template class="sp-chart-source" data-kind="' + (chart[1] ?? "") + '"' +
      sourceLine(token) + ">" + escapeHTML(code) + "</template>\n";
  }
  const lang = token.type === "fence" ? language(token.info, code) : undefined;
  const plain = () => "<pre><code>" + escapeHTML(code) + "</code></pre>";
  let html: string;
  if (lang && highlighter && loaded.has(lang)) {
    const engine = highlighter;
    html = cached("code:" + lang + ":" + code, () => {
      try {
        // Cached blocks work in both appearances. PDF uses the default light colors.
        return engine.codeToHtml(code, {
          lang, themes: { light: "github-light", dark: "github-dark" }, defaultColor: "light"
        });
      } catch {
        return plain();
      }
    });
  } else {
    html = plain();
  }
  const fence = token.type === "fence" ? " data-fence" : "";
  const unsupported = token.type === "fence" && /^(?:chart|mermaid)\b/i.test(token.info.trim())
    ? ' data-unsupported="图表围栏未闭合或类型写法有误，已保留源码"' : "";
  return html.replace(/^<pre\b/, "<pre" + fence + unsupported + sourceLine(token)) + "\n";
};

md.renderer.rules.task_marker = (tokens, i) =>
  '<input class="task-list-item-checkbox" type="checkbox" disabled' +
  (tokens[i]!.content === " " ? "" : " checked") + "> ";

function plainText(token: Token): string {
  if (!token.children) return token.content;
  return token.children.map(child => {
    if (child.type === "softbreak" || child.type === "hardbreak") return " ";
    if (child.type === "task_marker") return "";
    return child.content;
  }).join("").replace(/\s+/g, " ").trim();
}

// Horizontal rules can surround prose. Only hide a valid, nonempty YAML
// mapping with text keys. Inspect the syntax tree without expanding aliases.
function looksLikeMetadata(block: string): boolean {
  try {
    const { contents, errors, warnings } = parseDocument(block);
    return !errors.length && !warnings.length && isMap(contents) && contents.items.length > 0 &&
      contents.items.every(({ key }) => isScalar(key) && typeof key.value === "string" && key.value.trim().length > 0);
  } catch {
    return false;
  }
}

// Replace metadata with blank lines so all subsequent source positions remain
// valid in the editor, outline, rendered article and print preview.
function withoutFrontMatter(source: string): string {
  const text = source.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (!/^---[ \t]*\n/.test(text)) return text;
  const closing = /^(?:---|\.\.\.)[ \t]*$/gm;
  const start = text.indexOf("\n") + 1;
  closing.lastIndex = start;
  const match = closing.exec(text);
  if (!match || !looksLikeMetadata(text.slice(start, match.index))) return text;
  return text.slice(0, closing.lastIndex).replace(/[^\n]+/g, "") + text.slice(closing.lastIndex);
}

function parse(text: string) {
  const tokens = md.parse(text, {});
  const headings: Heading[] = [];
  const anchors = new Map<string, number>();
  let current: Heading | undefined;
  for (let i = 0; i < tokens.length; ++i) {
    const token = tokens[i]!;
    if (token.map && token.block && token.nesting !== -1 && token.type !== "inline") {
      token.attrSet("data-line", String(token.map[0] + 1));
    }
    if (token.type === "heading_open" && token.map) {
      const inline = tokens[i + 1]!;
      const last = inline.children?.at(-1);
      const explicit = last?.type === "text" && /\s+\{#(sec:[\p{L}\p{N}_.-]{1,112})\}\s*$/u.exec(last.content);
      if (explicit && last) last.content = last.content.slice(0, explicit.index);
      const title = plainText(inline);
      const line = token.map[0] + 1;
      const slug = (explicit && explicit[1]) || title.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, "").replace(/\s+/g, "-") || "section";
      let id = slug, suffix = anchors.get(slug) ?? 0;
      while (anchors.has(id)) id = slug + "-" + ++suffix;
      anchors.set(slug, suffix);
      if (id !== slug) {
        anchors.set(id, 0);
        if (explicit) token.attrSet("data-duplicate-label", explicit[1]);
      }
      token.attrSet("id", id);
      current = { id, line, level: Number(token.tag.slice(1)), title, excerpt: "" };
      headings.push(current);
    }
    if (token.type !== "inline" || tokens[i - 1]?.type !== "paragraph_open") continue;
    const first = token.children?.[0];
    if (tokens[i - 2]?.type === "list_item_open" && first?.type === "text") {
      const match = /^\[([ xX])\](?:[ \t\n]+|$)/.exec(token.content) &&
        /^\[([ xX])\](?:\s+|$)/.exec(first.content);
      if (match) {
        tokens[i - 2]!.attrJoin("class", "task-list-item");
        first.content = first.content.slice(match[0].length);
        const marker = new MarkdownIt.Token("task_marker", "input", 0);
        marker.content = match[1]!;
        token.children!.unshift(marker);
      }
    }
    if (current && !current.excerpt) {
      const text = plainText(token);
      current.excerpt = text.length > 120 ? Array.from(text.slice(0, 121)).slice(0, 119).join("") + "…" : text;
    }
  }
  return { tokens, headings };
}

let previous: { source: string; parsed: ReturnType<typeof parse> } | undefined;
function documentFor(source: string) {
  if (!previous || previous.source !== source) previous = { source, parsed: parse(withoutFrontMatter(source)) };
  return previous.parsed;
}

export function extractHeadings(source: string): Heading[] {
  return documentFor(source).headings;
}

export function plainStats(text: string) {
  let han = 0, words = 0, characters = 0;
  let inWord = false, joined = false;
  for (const ch of text) {
    if (/\s/u.test(ch)) { inWord = false; continue; }
    characters++;
    if (/\p{Script=Han}/u.test(ch)) {
      han++;
      inWord = false;
    } else if (/[\p{L}\p{N}]/u.test(ch)) {
      if (!inWord) words++;
      inWord = true;
      joined = false;
    } else if (inWord && !joined && /['’.-]/u.test(ch)) {
      joined = true; // Keep don't, U.S., and well-known together.
    } else if (!/\p{M}/u.test(ch)) inWord = false;
  }
  return {han, words, characters};
}

export function writingStats(source: string, selection = false) {
  const {tokens} = selection ? parse(withoutFrontMatter(source)) : documentFor(source);
  const parts: string[] = [];
  for (const token of tokens) {
    if (token.type !== "inline" || !token.children) continue;
    let address = false;
    for (const child of token.children) {
      if (child.type === "link_open") address = child.info === "auto";
      else if (child.type === "link_close") address = false;
      else if (!address && (child.type === "text" || child.type === "code_inline")) parts.push(child.content);
      else if (!child.nesting) parts.push(" ");
    }
    parts.push(" "); // Separate paragraphs and table cells, but not inline emphasis.
  }
  return plainStats(parts.join(""));
}

export function renderBlock(source: string): string {
  return md.renderer.render(parse(source).tokens, md.options, {});
}

export async function renderDocument(source: string): Promise<string> {
  const { tokens } = documentFor(source);
  const needed = new Set<Language>();
  for (const token of tokens) {
    if (token.type !== "fence") continue;
    const lang = language(token.info, token.content);
    if (lang) needed.add(lang);
  }
  if (needed.size) await Promise.all(Array.from(needed, loadLanguage));
  return md.renderer.render(tokens, md.options, {});
}

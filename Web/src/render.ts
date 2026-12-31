import MarkdownIt, { type Token } from "markdown-it";
import { isMap, isScalar, parseDocument } from "yaml";
import katex from "katex";
import "katex/dist/katex.min.css";
import footnotes from "markdown-it-footnote";
import definitions from "markdown-it-deflist";
import { compute, sampleText } from "./layoutBridge";
import { sizeCache } from "./sizeCache";
import { formulaLimit } from "./blockSource";

type Delimiter = {open:string; close:string; display:boolean; body:string};
type Grammar = {math:Delimiter[];reference:string;label:string;directive:string;limit:number};
export let equationLabel:RegExp, pageDirective:RegExp;
let reference:RegExp;
let mathRules:(Delimiter & {pattern:RegExp})[];
export async function installGrammar() {
  const rules=await compute<Grammar>("grammar",{});
  if (rules.limit!==formulaLimit) throw Error("公式引擎与编辑器版本不匹配。");
  reference=new RegExp(rules.reference,"u");
  pageDirective=new RegExp(rules.directive);
  equationLabel=new RegExp(rules.label,"u");
  mathRules=rules.math.map(d=>({...d,pattern:new RegExp(d.body)}));
}

export function scanMath(text:string,previousDollar:boolean,inline=false) {
  const rule=mathRules.find(d=>text.startsWith(d.open));
  if (!rule || inline && rule.display || previousDollar && rule.open==="$") return;
  const begin=rule.open.length;
  const match=rule.pattern.exec(text.slice(begin));
  if (!match || match[0].length>=formulaLimit) return;
  return {display:rule.display,body:match[0],begin,length:begin+match[0].length+rule.close.length};
}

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
  const match = reference.exec(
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

type Resource = {
  image?:{label:string;width?:string;align?:string};path?:string;local?:boolean;allowed?:boolean;
  language?:Language;chart?:string;closed?:boolean;diagram?:boolean;unsupported?:boolean;
};
const resources=new WeakMap<Token,Resource>();

async function prepareResources(tokens:Token[]) {
  const input:Token[]=[];
  for (const token of tokens) {
    if (token.type==="fence") input.push(token);
    for (const child of token.children??[]) if (child.type==="image" || child.type==="link_open") input.push(child);
  }
  if (!input.length) return;
  const items=input.map(t=>t.type==="fence" ?
    {kind:t.type,text:t.content,info:t.info,lines:t.map && t.map[1]-t.map[0]} :
    {kind:t.type,text:t.type==="image"?plainText(t):undefined,url:t.attrGet(t.type==="image"?"src":"href")??""});
  const plan=await compute<Resource[]>("resources",{items});
  input.forEach((token,i)=>resources.set(token,plan[i]));
}

md.renderer.rules.image = (tokens, i) => {
  const image = tokens[i]!;
  const {label, width: size, align} = resources.get(image)?.image ?? {label:plainText(image)};
  const alt = escapeHTML(label);
  const path=resources.get(image)?.path;
  const src=path && (/^data:/i.test(path)?path:"sunpig-asset://local/"+encodeURIComponent(path));
  if (!src) return '<span class="image-placeholder">[' + (alt || "图片不可用") + "]</span>";
  const width = size ? ' width="' + size + '"' : "";
  return '<img src="' + escapeHTML(src) + '" alt="' + alt + '"' + width + (align ? ' data-align="' + align + '"' : "") + '>';
};

md.renderer.rules.link_open = (tokens, i, options, _env, renderer) => {
  const href = String(tokens[i]!.attrGet("data-local-link") ?? tokens[i]!.attrGet("href") ?? "");
  if (tokens[i]!.info === "auto") tokens[i]!.attrSet("data-autolink", "");
  const policy=resources.get(tokens[i]);
  if (policy?.local) {
    tokens[i].attrSet("data-local-link",href);
    tokens[i].attrSet("href","#");
  }
  return policy?.allowed ? renderer.renderToken(tokens,i,options) : "<a>";
};

// With raw HTML disabled, the only markup injected into prose is produced by
// these fixed render rules, KaTeX (untrusted mode), and Shiki.
md.inline.ruler.before("escape", "math_inline", (state, silent) => {
  const { src, pos, posMax } = state;
  if (src[pos]!=="$" && src[pos]!=="\\") return false;
  const match=scanMath(src.slice(pos,Math.min(src.length,pos+formulaLimit+5)),src[pos-1]==="$",true);
  if (!match || pos+match.length>posMax) return false;
  if (!silent) {
    const token=state.push("math_inline","span",0);
    token.content=match.body;
    token.meta={begin:pos+match.begin};
  }
  state.pos += match.length;
  return true;
});

md.block.ruler.before("fence", "page_control", (state, start, _end, silent) => {
  if (state.level || state.sCount[start]! >= 4) return false;
  const from = state.bMarks[start]! + state.tShift[start]!;
  if (state.src.charCodeAt(from) !== 60) return false;
  const match = pageDirective.exec(state.src.slice(from, state.eMarks[start]).trimEnd());
  if (!match) return false;
  if (silent) return true;
  const token = state.push("page_control", "div", 0);
  token.content = match[1];
  token.block = true;
  token.map = [start, start + 1];
  state.line = start + 1;
  return true;
}, { alt: ["paragraph"] });
md.renderer.rules.page_control = (tokens, i) =>
  tokens[i].content === "pagebreak" ? '<div class="pdf-break" hidden></div>\n' : "";

md.block.ruler.before("fence", "math_block", (state, start, end, silent) => {
  if (state.sCount[start]! - state.blkIndent >= 4) return false;
  const line = (n: number) => state.src.slice(state.bMarks[n]! + state.tShift[n]!, state.eMarks[n]);
  const first = line(start).trimEnd();
  const closer=mathRules.find(d=>d.display && first.startsWith(d.open))?.close;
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

const fragments = sizeCache<string>({entries: 512, total: 1_000_000, perEntry: 180_000});
function cached(key: string, render: () => string): string {
  const hit = fragments.get(key);
  if (hit !== undefined) return hit;
  const result = render();
  fragments.add(key, result);
  return result;
}

export function renderFormula(source: string, displayMode: boolean): string {
  // Page directives describe the outer alignment, not visible math.
  const input = displayMode ? source.replace(/\\displaybreak(?:\[[0-4]\])?\s*(?=\\\\)/g,"")
    .replace(/\\\\\*/g,"\\\\") : source;
  const html = katex.renderToString(input, {
    displayMode, trust: false, throwOnError: true, strict: "ignore",
    maxExpand: 500, maxSize: 32,
  });
  return input === source ? html : html.replace("<span ", () => '<span data-break-source="' + escapeHTML(source) + '" ');
}

function formula(source: string, displayMode: boolean): string {
  const fallback = () => "<code>" + escapeHTML(source) + "</code>";
  if (source.length > formulaLimit) return fallback();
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
  const key = equationLabel.exec(body);
  return '<div class="math-block"' + md.renderer.renderAttrs(tokens[i]) +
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
function language(token:Token) {
  const name=resources.get(token)?.language;
  return name && Object.hasOwn(grammars,name) ? name : undefined;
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

md.renderer.rules.fence = md.renderer.rules.code_block = (tokens, i) => {
  const token = tokens[i]!;
  const code = token.content.replace(/\n$/, "");
  const attrs = md.renderer.renderAttrs(token);
  const resource=resources.get(token);
  if (resource?.diagram) {
    return '<template class="sp-diagram-source"' + attrs + '>' + escapeHTML(code) + '</template>\n';
  }
  if (resource?.chart!=null) {
    return '<template class="sp-chart-source" data-kind="' + resource.chart + '"' +
      attrs + ">" + escapeHTML(code) + "</template>\n";
  }
  const lang = language(token);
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
  const unsupported = resource?.unsupported
    ? ' data-unsupported="图表围栏未闭合或类型写法有误，已保留源码"' : "";
  return html.replace(/^<pre\b/, "<pre" + fence + unsupported + attrs) + "\n";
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
async function withoutFrontMatter(source:string) {
  const text = source.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (!text.startsWith("---")) return text;
  const span=await compute<{start:number;end:number;after:number;lines:number}|null>("frontSpan",text);
  if (!span) return text;
  const block = text.slice(span.start,span.end);
  let metadata;
  try { metadata = parseDocument(block); } catch { return text; }
  const {contents,errors,warnings} = metadata;
  const keys = isMap(contents) ? contents.items.map(({key})=>
    isScalar(key) && typeof key.value === "string" ? key.value : null) : [];
  const lines = await compute<number>("frontMatter",{keys,valid:!errors.length && !warnings.length,
    lines:span.lines});
  return lines ? "\n".repeat(lines)+text.slice(span.after) : text;
}

type Lines = {first: number; last: number};
type PageBlock = Lines & {figure: boolean; marker?: number; unfinished: boolean};

type Counts = {han:number; words:number; characters:number};
type Analysis = {
  blocks: PageBlock[]; groups: Lines[]; stats: Counts;
  headings: (Heading & {id:string; end:number})[];
  annotations: {index:number; id?:string; duplicate?:string; placement?:string;
    group?:number; trimStart?:number; trimEnd?:number; task?:string}[];
};

async function tokenize(text:string) {
  const tokens = md.parse(text, {});
  for (const token of tokens) {
    if (token.map && token.block && token.nesting !== -1 && token.type !== "inline")
      token.attrSet("data-line", String(token.map[0] + 1));
  }
  await prepareResources(tokens);
  return tokens;
}

async function parse(source:string) {
  const text = await withoutFrontMatter(source);
  const tokens = await tokenize(text), events = [];
  for (const [index, token] of tokens.entries()) {
    const next = tokens[index + 1], kind = token.type;
    const inline = next?.type === "inline" ? next : undefined;
    if (!inline && (!token.map || !token.block || token.nesting < 0 || kind === "inline")) continue;
    events.push({
      index, kind, first:(token.map?.[0] ?? 0)+1, last:token.map?.[1] ?? 0,
      top:!!token.map && token.level === 0,
      level:kind === "heading_open" ? Number(token.tag.slice(1)) : undefined,
      info:kind === "fence" ? token.info : undefined,
      closed:kind === "fence" ? resources.get(token)?.closed : undefined,
      item:kind === "paragraph_open" && tokens[index-1]?.type === "list_item_open",
      content:kind === "page_control" ? token.content : inline ? sampleText(inline.content,4) : undefined,
      runs:inline?.children?.map(t=>({type:t.type, text:t.type==="image" ? plainText(t) : t.content,
        auto:t.info==="auto" || undefined, nesting:!!t.nesting || undefined}))
    });
  }
  const plan = await compute<Analysis>("document", {tokens:events, lines:text.split("\n").length});
  for (const a of plan.annotations) {
    const t = tokens[a.index], children = tokens[a.index+1]?.children;
    if (a.id) t.attrSet("id", a.id);
    if (a.duplicate) t.attrSet("data-duplicate-label", a.duplicate);
    if (a.group) t.attrSet("data-keep-group", String(a.group));
    if (a.placement) t.attrSet("data-placement", a.placement);
    const last = children?.at(-1);
    if (last && a.trimEnd) last.content = last.content.slice(0,-a.trimEnd);
    if (children && a.task) {
      tokens[a.index-1].attrJoin("class","task-list-item");
      children[0].content = children[0].content.slice(a.trimStart);
      const marker = new MarkdownIt.Token("task_marker","input",0);
      marker.content = a.task;
      children.unshift(marker);
    }
  }
  return {tokens,plan};
}

let previous: { source: string; parsed: ReturnType<typeof parse> } | undefined;
function documentFor(source: string) {
  if (!previous || previous.source !== source) previous = { source, parsed: parse(source) };
  return previous.parsed;
}

// The same tokens that produced data-line identify the source range. In
// particular, a table or a fence may span several printed pages.
export async function previewBlock(source: string, line: number, kind: "inline" | "fence" | "math_block" | "table_open") {
  const {tokens} = await documentFor(source);
  const token = tokens.find(t => t.type === kind && t.map?.[0] === line - 1);
  if (!token?.map || kind === "fence" && !resources.get(token)?.closed) return;
  return { last: token.map[1], content: token.content, children: token.children };
}

export async function layoutBlocks(source:string) { return (await documentFor(source)).plan; }
export function plainStats(text:string) { return compute<Counts>("counts",text); }
export async function writingStats(source:string, selection = false) {
  return (await (selection ? parse(source) : documentFor(source))).plan.stats;
}

export async function renderBlock(source:string) {
  return paint(await tokenize(source));
}

export async function renderDocument(source:string) {
  const {tokens, plan} = await documentFor(source);
  return {html: await paint(tokens), headings: plan.headings};
}

async function paint(tokens:Token[]) {
  const needed = new Set<Language>();
  for (const token of tokens) {
    if (token.type !== "fence") continue;
    const lang = language(token);
    if (lang) needed.add(lang);
  }
  if (needed.size) await Promise.all(Array.from(needed, loadLanguage));
  return md.renderer.render(tokens, md.options, {});
}

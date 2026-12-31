import test from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { compute, resetLayout } from "../src/layoutBridge.ts";
import assert from "node:assert/strict";
import { ChangeSet, Text } from "@codemirror/state";
import { parser } from "@lezer/markdown";
import { ChartSources } from "../src/charts/bridge.ts";
import { filterSheet, parseOptions, readSheet } from "../src/charts/data.ts";
import { withPalette } from "../src/charts/paletteEdit.ts";
import { defaultPalette, paletteColors, palettes, segmentText } from "../src/charts/palettes.ts";
import { equationRows, size } from "../src/pageBreaks.ts";

// Independent reference solver for differential tests. Never loaded by the app.
// Printed folios are independent of physical indices used for range export,
// source navigation and PDF destinations. Each front section starts at a cut.
function academicFolios(slices, fronts) {
  let index = 0, roman = 0, body = 0;
  for (const slice of slices) {
    while (fronts[index] && fronts[index].bottom <= slice.top) index++;
    const kind = fronts.at(index)?.kind ?? "body";
    slice.kind = kind;
    slice.label = kind === "cover" ? "" : kind === "body" ? String(++body) : romanNumber(++roman);
    if (kind === "contents") slice.generated = true;
  }
}

function romanNumber(value) {
  let text = "";
  for (const [n, glyph] of [[1000,"M"],[900,"CM"],[500,"D"],[400,"CD"],[100,"C"],[90,"XC"],
      [50,"L"],[40,"XL"],[10,"X"],[9,"IX"],[5,"V"],[4,"IV"],[1,"I"]]) {
    text += glyph.repeat(Math.floor(value / n));
    value %= n;
  }
  return text;
}

const keep = 10_000;
const precision = 100_000;

// Prefer at least three rows on either side of a table break. A single
// row is still legal when the header and the next row cannot fit together.
function tablePenalty(index, count) {
  const shortest = Math.min(index, count - index);
  return shortest === 1 ? 850 : shortest === 2 && count >= 6 ? 180 : 15;
}

function joinGroup(pieces, from, to, height) {
  if (to <= from + 1) return;
  const first = pieces[from];
  if (pieces[to - 1].bottom - first.top + size(first.header) > height) return;
  for (let i = from + 1; i < to; i++) if (pieces[i].force) return;
  for (let i = from + 1; i < to; i++) pieces[i].joined = true;
}

// Find the cheapest route through safe line/row boundaries. For each end
// point only look back one physical page, including on long documents.
// A finite keep cost lets an impossible heading chain still make progress.
// Only retain the last solve, never the source text or a web view. The
// recurrence depends on geometry, boundary penalties and header height. Line
// numbers can shift independently and are always read from the new pieces.

function same(a,b,offset=0) {
  return a.top-b.top===offset && a.bottom-b.bottom===offset && a.force===b.force &&
    a.joined===b.joined && a.penalty===b.penalty && size(a.header)===size(b.header);
}
function pageBreaks(pieces, height, cache, lastFill = 0.36) {
  const n = pieces.length;
  if (!n) {
    if(cache) {cache.last=undefined;cache.reused=0;cache.score=0;}
    return [{top: 0, bottom: 1, line: 1}];
  }
  const cost = new Float64Array(n + 1).fill(Infinity);
  const parent = new Int32Array(n + 1);
  cost[0] = 0;
  const old=cache?.last?.height===height && cache.last.lastFill===lastFill ? cache.last : undefined;
  const previous=old?.pieces ?? [], m=previous.length;
  let prefix=0,suffix=n;
  if(old && m) {
    // The next piece decides whether this end is a forced end.
    while(prefix<Math.min(m,n) && same(pieces[prefix],previous[prefix]) &&
      (prefix+1===m || !!previous[prefix+1]?.force)===(prefix+1===n || !!pieces[prefix+1]?.force))prefix++;
    parent.set(old.parent.subarray(0,prefix+1));
    cost.set(old.cost.subarray(0,prefix+1));
    const offset=pieces[n-1].bottom-previous[m-1].bottom;
    while(suffix>prefix && suffix>n-m && same(pieces[suffix-1],previous[suffix-1+m-n],offset))suffix--;
  }
  let reused=prefix,stable=n+1,delta=NaN;
  for (let end = prefix+1; end <= n; end++) {
    const bottom = pieces[end - 1].bottom;
    const isLast = end === n || pieces[end].force;
    for (let start = end - 1; start >= 0; start--) {
      const first = pieces[start];
      const body = bottom - first.top;
      if (body > height) break;
      const used = body + size(first.header);
      if (used <= height && !first.joined) {
        // Balance consecutive sheets, easing off once the last page has a
        // substantial paragraph. Avoid a nearly full page and a two-line tail.
        const slack = Math.max(0, (isLast ? lastFill : 1) - used / height);
        // Fixed point makes equal-cost comparisons stable across a moved suffix.
        const score = cost[start] + Math.round(precision*(1400 + (isLast ? 2800 : 1100) * slack * slack +
          (first.force || !start ? 0 : first.penalty)));
        if (score < cost[end]) {
          cost[end] = score;
          parent[end] = start;
        }
      }
      if (first.force) break;
    }
    if(old && end>=suffix && end<n && end+m-n>0 && Number.isFinite(cost[end])) {
      const change=cost[end]-old.cost[end+m-n];
      if(change!==delta) {stable=end;delta=change;}
      // Every possible predecessor on the next page must be in the matching
      // window with the SAME cost offset. Only then is reuse exact by induction.
      if(pieces[end].force || (stable<end && pieces[end].bottom-pieces[stable-1].top>height)) {
        for(let j=end+1;j<=n;j++) {
          parent[j]=old.parent[j+m-n]+n-m;
          cost[j]=old.cost[j+m-n]+delta;
        }
        reused+=n-end;
        break;
      }
    }
  }
  if (!Number.isFinite(cost[n])) throw new Error("正文区域过小，请调整纸张、页边距或超高内容。");
  if(cache) {
    cache.last={height,lastFill,pieces,cost,parent};
    cache.reused=reused;
    cache.score=cost[n]/precision;
  }
  const pages = [];
  for (let end = n; end > 0; end = parent[end]) {
    const {top, line, header} = pieces[parent[end]];
    const page = {top, bottom: pieces[end - 1].bottom, line};
    if (header) page.header = header;
    pages.push(page);
  }
  return pages.reverse();
}

// A row is [top, bottom, break-before penalty, optional metadata].
const plan = (rows, height = 100) => pageBreaks(rows.map(([top, bottom, penalty = 0, extra], i) =>
  ({top, bottom, penalty, line: i + 1, ...extra})), height);

test("an empty draft still has one printable page", () => {
  assert.deepEqual(plan([]), [{top: 0, bottom: 1, line: 1}]);
});

test("a heading chain moves with the opening paragraph, dropping the outer gap", () => {
  const pages = plan([[0, 60], [70, 84], [86, 96, keep], [98, 130, keep]]);
  assert.deepEqual(pages, [
    {top: 0, bottom: 60, line: 1},
    {top: 70, bottom: 130, line: 2}
  ]);
});

test("a six-line paragraph leaves two lines together at the end", () => {
  const pages = plan([[0, 20], [20, 40, keep], [40, 60], [60, 80], [80, 100], [100, 120, keep]]);
  assert.deepEqual(pages.map(size), [80, 40]);
});

test("a forced page always wins over a keep preference", () => {
  const pages = plan([[0, 10], [24, 36, keep, {force: true}], [40, 80]]);
  assert.deepEqual(pages.map(p => p.line), [1, 2]);
});

test("a short final page borrows lines without increasing the page count", () => {
  const rows = Array.from({length:11}, (_, i) => [i * 10, (i + 1) * 10]);
  assert.deepEqual(plan(rows).map(size), [80, 30]);
});

test("author groups stay intact if possible, with explicit breaks and oversized groups taking precedence", () => {
  const rows = Array.from({length:7}, (_, i) => ({top:i*20, bottom:(i+1)*20, line:i+1, penalty:0}));
  const cache = {};
  const plain = pageBreaks(rows, 100, cache);
  const grouped = rows.map(r => ({...r}));
  joinGroup(grouped, 3, 7, 100);
  assert.deepEqual(pageBreaks(grouped, 100, cache).map(size), [60,80]);
  assert.deepEqual(pageBreaks(rows, 100, cache), plain);
  joinGroup(rows, 0, 7, 100);
  assert.deepEqual(pageBreaks(rows, 100), plain);
  rows[4].force = true;
  joinGroup(rows, 3, 7, 100);
  assert.deepEqual(pageBreaks(rows, 100).map(size), [80,60]);
});

test("a continuation keeps at least three rows when space permits, paying for its header", () => {
  const header = {top:0, bottom:10};
  const table = Array.from({length:11}, (_, i) => ({
    top: i ? 10 + 10*i : 0, bottom: 20 + 10*i, line:i+1,
    header: i ? header : undefined, penalty: i ? tablePenalty(i, 11) : 0
  }));
  const pages = pageBreaks(table, 100);
  assert.equal(pages.length, 2);
  assert.ok(pages[1].line <= 9);
  assert.equal(size(pages[1].header), 10);
});

test("a continuation pays for its header once, without duplicating body rows", () => {
  const header = {top: 0, bottom: 20};
  const rows = Array.from({length: 4}, (_, i) => [50 + i * 30, 80 + i * 30, 0, {header}]);
  const pages = plan([[0, 50], ...rows]);
  assert.equal(pages.length, 3);
  assert.equal(pages[0].header, undefined);
  assert.equal(pages.reduce((sum, p) => sum + size(p), 0), 170);
  for (const p of pages.slice(1)) {
    assert.deepEqual(p.header, header);
    assert.ok(size(p) + size(header) <= 100);
  }
});

test("an impossible keep chain still makes progress, preserving all the content", () => {
  const pages = plan([[0, 60], [60, 120, keep], [120, 180, keep]]);
  assert.deepEqual(pages.map(p => p.line), [1, 2, 3]);
  assert.throws(() => plan([[0, 101]]), /正文区域过小/);
});

function* revisions() {
  let seed = 2791;
  const random = n => ((seed = (Math.imul(seed,1664525)+1013904223)>>>0)>>>5)%n;
  const build = () => ({h:8+random(30), gap:random(9), force:!random(50),
    header:random(5) ? 0 : random(24), penalty:[0,5,35,keep][random(4)]});
  const doc=Array.from({length:320},build);
  for(let iteration=0;iteration<240;iteration++) {
    const index=random(doc.length+1);
    doc.splice(index,random(5),...Array.from({length:random(5)},build));
    let top=0;
    const pieces=doc.map(({h,gap,force,header,penalty},index)=>{
      const item={line:index+1,top,bottom:top+h,force,penalty};
      if(header)item.header={top:0,bottom:header};
      top+=h+gap;
      return item;
    });
    const height=iteration%41 ? 140 : 175;
    yield {pieces, height, academic: iteration >= 120};
  }
}

test("incremental breaks match a clean solve as edits shift rows, headers and manual breaks", () => {
  const cache = {};
  for (const {pieces,height} of revisions()) {
    assert.deepEqual(pageBreaks(pieces,height,cache), pageBreaks(pieces,height));
  }
});

test("native plans are isolated across changes to source geometry and document reloads", async () => {
  let calls = 0;
  const postMessage=async message=>{
    calls++;
    const input=JSON.parse(message.slice(message.indexOf(":")+1));
    return JSON.stringify({slices:[{line:input.line,header:input.header}]});
  };
  const previous=globalThis.window;
  globalThis.window={webkit:{messageHandlers:{layoutBridge:{postMessage}}}};
  try {
    const row={line:7,header:{top:5,bottom:15}};
    (await compute("pages",row)).slices[0].label="I";
    const again=await compute("pages",row);
    assert.deepEqual(again.slices,[row]);
    assert.equal(calls,1);
    const shifted={line:9,header:{top:10,bottom:20}};
    assert.deepEqual((await compute("pages",shifted)).slices,[shifted]);
    await compute("pages",{...shifted,academic:true});
    resetLayout();
    await compute("pages",shifted);
    assert.equal(calls,4);
  } finally {
    resetLayout();
    if (previous===undefined) delete globalThis.window;
    else globalThis.window=previous;
  }
});

// Reference fixtures preserve the first-generation solver input independently
// of the production protocol, which now accepts raw line and table measurements.
function layoutRequest(pieces,height,academic) {
  return JSON.stringify({height,academic,pieces:pieces.flatMap(p=>[
    p.top,p.bottom,p.penalty,size(p.header),(p.force?1:0)|(p.joined?2:0)
  ])});
}
function layoutResult(pieces,{starts,score}) {
  const slices=starts.map((i,k)=>{
    const {top,line,header}=pieces[i], bottom=pieces[(starts[k+1]??pieces.length)-1].bottom;
    return {top,line,bottom,...(header?{header}:{})};
  });
  if (!slices.length) slices.push({top:0,bottom:1,line:1});
  return {slices,cost:score};
}

// Run the reference revisions in one Swift process so the
// native solver must also handle edits that reuse the previous layout.
test("Swift and WebKit agree on page starts, repeated headers and score", {skip: process.platform !== "darwin"}, () => {
  const requests = [...revisions()];
  const tail = [[0,69],[70,83],[85,107]].map(([top,bottom],i) => ({top,bottom,line:i+1,penalty:0}));
  const group = tail.map(p => ({...p}));
  joinGroup(group, 1, 3, 100);
  requests.push({pieces: tail, height: 100}, {pieces: tail, height: 100, academic: true},
    {pieces: group, height: 100}, {pieces: group.map(p => ({...p,line:p.line+6})), height: 100},
    {pieces: [], height: 100});
  const input = requests.map(({pieces,height,academic=false}) => layoutRequest(pieces,height,academic));
  input.push(layoutRequest([{top:0,bottom:120,penalty:0,line:1}],100,false), '{"height":100,"pieces":[1,2],"academic":false}');
  const solver = readFileSync(new URL("../../App/LayoutEngine/PageSolver.swift", import.meta.url), "utf8");
  const script = solver + `
var engine = PageSolver()
while let message = readLine() {
    do {
        let plan = try engine.solve(PageSolver.Input(message))
        let bytes = try JSONSerialization.data(withJSONObject: ["starts":plan.starts,"score":plan.score])
        print(String(decoding: bytes, as: UTF8.self))
    } catch PageSolver.Failure.noRoom { print("noRoom") }
      catch PageSolver.Failure.invalid { print("invalid") }
}
`;
  const output = execFileSync("swift", ["-D", "SUNPIG_REFERENCE_TESTS", "-e", script], {input: input.join("\n"), encoding: "utf8"}).trim().split("\n");
  assert.deepEqual(output.splice(requests.length), ["noRoom", "invalid"]);
  for (const [index, {pieces,height,academic}] of requests.entries()) {
    const cache = {};
    const slices = pageBreaks(pieces, height, cache, academic ? 0.48 : 0.36);
    assert.deepEqual(layoutResult(pieces, JSON.parse(output[index])), {slices,cost:cache.score}, "pass " + index);
  }
});

test("an early edit can converge and reuse the unaffected tail",()=>{
  const cache={};
  const rows=Array.from({length:900},(_,i)=>({top:i*30,bottom:i*30+28,line:i+1,penalty:0}));
  pageBreaks(rows.slice(),300,cache);
  rows.splice(2,1,{...rows[2],bottom:rows[2].bottom-5});
  assert.deepEqual(pageBreaks(rows,300,cache),pageBreaks(rows,300));
  assert.ok(cache.reused>800);
});

// Exercise the production request protocol against the same Swift worker as Windows.
test.before(()=>{
  globalThis.window={webkit:{messageHandlers:{layoutBridge:{postMessage:async key=>{
    const response=native([key])[0];
    if (typeof response==="string") throw Error(response);
    return JSON.stringify(response);
  }}}}};
});
test.after(()=>{delete globalThis.window;});

test("only Sea Salt Coral and Blue Pink are selectable; the ramp spans every category count",()=>{
  assert.deepEqual(palettes.map(p=>p.id),["sea-salt-coral","blue-pink"]);
  assert.equal(defaultPalette,"sea-salt-coral");
  const stops = ["#1F3B73","#3A5A96","#5C7FB8","#8AA6CE","#B3C4E0","#D4C2D2","#E3AEBE","#EFA5B4"];
  assert.deepEqual(paletteColors("blue-pink",8),stops);
  assert.deepEqual(stops.map(segmentText),["#fff","#fff","#000","#000","#000","#000","#000","#000"]);
  assert.deepEqual(paletteColors("blue-pink",1),[stops[0]]);
  assert.deepEqual(paletteColors("blue-pink",3),[stops[0],"#9FB5D7",stops[7]]);
  for (const count of [2,4,5,8,9,10,24,80]) {
    const colors = paletteColors("blue-pink",count,true);
    assert.equal(colors[0],stops[0]);
    assert.equal(colors.at(-1),stops.at(-1));
    assert.equal(new Set(colors).size,count);
    assert.ok(colors.every(c=>/^#[\dA-F]{6}$/.test(c)));
    assert.deepEqual(paletteColors(defaultPalette,count,true),Array(count).fill("#5878A6"));
  }
  assert.equal(new Set(paletteColors(defaultPalette,9)).size,9);
});

test("chart palette edits preserve literal data, comments, identifiers, source and nested filters", async () => {
  const block = "source: data.csv # keep\nwhere: {palette: 01}\nx: step\ny: value\npanels:\n  - title: 分组一\n  - title: 分组二\n";
  const added = await withPalette(block,"sea-salt-coral");
  assert.equal(added, "palette: sea-salt-coral\n"+block);
  assert.equal((await parseOptions("line",added)).where.palette, "01");
  assert.equal(await withPalette(added,"blue-pink"),"palette: blue-pink\n"+block);
  const annotated = "type: line\npalette: 'google' # 保留注释\ndata: |\n  x,y\n  01,1.200\n  palette: google,0";
  assert.equal(await withPalette(annotated,"blue-pink"),annotated.replace("'google'","'blue-pink'"));
  const json = '{"type":"line","data":[{"x":"01","v":1.1000},{"x":"02","v":null},{"x":"03"}]}';
  const flow = await withPalette(json,"blue-pink");
  assert.equal(JSON.parse(flow).palette, "blue-pink");
  assert.equal(await withPalette(flow,"sea-salt-coral"),flow.replace("blue-pink","sea-salt-coral"));
  assert.equal((await parseOptions("",flow)).data[0].v,"1.1000");
  for (const raw of ["x,y\n01,0\n02,1.00","x\ty\n01\t0\n02\t1.00\n","|x|y|\n|--|--|\n|01|0|\n|02|1.00|",
    '[{"x":1,"y":null},{"x":2,"y":0}]']) {
    const changed = await withPalette(raw,"blue-pink");
    assert.equal((await parseOptions("line",changed)).data,raw);
    assert.equal(await withPalette(changed,"blue-pink"),changed);
    assert.equal((await parseOptions("line",await withPalette(changed,"sea-salt-coral"))).data,raw);
  }
});

test("chart palettes are a closed top-level choice shared by panels and retained in snapshots",async()=>{
  const body = "source: a.csv\nx: x\ny: y\n";
  assert.equal((await parseOptions("column",body)).palette,undefined);
  for(const {id} of palettes)
    assert.equal((await parseOptions("column",body+"palette: "+id)).palette,id);
  for(const id of ["auto","original","academic","google","morandi","morandi-vivid"])
    assert.equal((await parseOptions("column",body+"palette: "+id)).palette,defaultPalette);
  const spec = await parseOptions("column",body+"palette: blue-pink");
  const [snapshot] = native(["snapshot:"+JSON.stringify({spec:JSON.stringify(spec),order:Object.keys(spec),
    data:{fields:["x","y"],rows:[["01","1.00"]],absent:[[]]},panels:[]})]);
  assert.equal((await parseOptions("column",snapshot)).palette,spec.palette);
  await assert.rejects(parseOptions("pie",body+"palette: missing"),/palette/);
  await assert.rejects(parseOptions("table",body+"palette: blue-pink"),/palette/);
  await assert.rejects(parseOptions("line",body+"panels:\n  - palette: blue-pink\n  - title: 第二组"),/palette/);
  await assert.rejects(withPalette(body+"palette: blue-pink\npalette: sea-salt-coral","sea-salt-coral"));
});

test("tables and plots keep distinct zero, null, missing and repeated observations", async () => {
  const settings = await parseOptions("line", "source: log.jsonl\nx: step\ny: value\nwhere: {run: 01}");
  const sheet = await readSheet(settings, [
    '{"step":1,"run":"01","value":0,"id":12345678901234567890}',
    '{"step":1,"run":"01","value":null}',
    '{"step":1,"run":"01","id":3}',
    '{"step":2,"run":"02","value":0.31}',
    '{"step":2,"run":"01","value":0.3100}'
  ].join("\r\n"));
  const [[selection]] = native(["selection:"+JSON.stringify({
    keys:sheet.keys,columns:{run:sheet.rows.map(row=>row[1])},
    specs:[{type:"line",graph:true,filters:settings.where,x:"step",y:["value"],axes:false,lines:false}]
  })]);
  const filtered = filterSheet(sheet, settings, selection.chosen, selection.indices);
  assert.deepEqual(filtered.keys, ["step", "run", "value", "id"]);
  assert.deepEqual(filtered.rows, [
    ["1", "01", "0", "12345678901234567890"],
    ["1", "01", null, undefined],
    ["1", "01", undefined, "3"],
    ["2", "01", "0.3100", undefined]
  ]);
  assert.equal(sheet.rows.length, 5);
});

test("tabular import preserves quoted values and refuses ambiguous columns", async () => {
  const csv = await parseOptions("table", "source: data.csv");
  const table = await readSheet(csv, '\uFEFFid,note,score\r\n01,"A, ""B""\r\nC",0\r\n02,,\r\n');
  assert.deepEqual(table.rows, [["01",'A, "B"\nC',"0"],["02",null,null]]);
  await assert.rejects(() => readSheet(csv, "x,x\n1,2"), /列名/);
  await assert.rejects(() => readSheet(csv, "x,y\n1"), /列/);
  await assert.rejects(() => parseOptions("line", "source: data.csv\ndata: [[x,y],[1,2]]"), /data.*source/);
});

test("one file snapshot survives cache eviction across chart, table and export", async () => {
  const sources = new ChartSources();
  const path = "data/实验.csv";
  const csv = await parseOptions("table", "source: " + path);
  let reads = 0;
  const load = async name => {
    assert.equal(name, path);
    return "x,y\n1," + (++reads === 1 ? "0.71" : "0.35");
  };
  const decode = text => readSheet(csv, text);
  const [chart, table] = await Promise.all([
    sources.read("./" + path, undefined, load, decode),
    sources.read(path, undefined, load, decode)
  ]);
  assert.strictEqual(chart, table);
  for (let i = 0; i < 8; i++) await sources.read("other" + i + ".csv", undefined, async () => "x,y\n1,9", decode);
  assert.equal((await sources.read(path, undefined, load, decode)).rows[0][1], "0.71");
  assert.equal(reads, 1);
  sources.close();
  const refreshed = new ChartSources();
  assert.equal((await refreshed.read(path, undefined, load, decode)).rows[0][1], "0.35");
});

test("late data after refresh cannot overwrite a new document", async () => {
  const stale = new ChartSources();
  const pending = Promise.withResolvers();
  const late = stale.read("runs.csv", undefined, () => pending.promise, () => assert.fail("stale parser"));
  stale.close();
  const active = new ChartSources();
  const latest = await active.read("runs.csv", undefined, async () => "x,y\n1,4", async data =>
    readSheet(await parseOptions("table",data)));
  pending.resolve("x,y\n1,1");
  await assert.rejects(late, { name: "AbortError" });
  assert.deepEqual(latest.rows, [["1", "4"]]);
});

test("academic front sheets and body use separate folios without renumbering physical anchors", () => {
  const sheets = Array.from({length: 8}, (_, i) => ({top: i*100, bottom: i*100+90, line:i+1}));
  academicFolios(sheets, [
    {kind:"cover",bottom:90}, {kind:"abstract",bottom:190}, {kind:"contents",bottom:590}
  ]);
  assert.deepEqual(sheets.map(s => s.label), ["", "I", "II", "III", "IV", "V", "1", "2"]);
  const plain = plan([[0, 50]]);
  academicFolios(plain, []);
  assert.equal(plain[0].label, "1");
});

test("an academic conclusion can borrow a subsection without changing the original layout", () => {
  const pieces = [
    {top:0, bottom:69, penalty:0, line:1},
    {top:70, bottom:83, penalty:0, line:2},
    {top:85, bottom:107, penalty:0, line:3}
  ];
  const cache = {};
  assert.deepEqual(pageBreaks(pieces, 100, cache).map(p => p.line), [1,3]);
  assert.deepEqual(pageBreaks(pieces, 100, cache, .48).map(p => p.line), [1,2]);
});

test("editing a caption or width preserves the image lookup key", {skip:process.platform!=="darwin"}, () => {
  for (const [source, suffix] of [
    ["![图 1][]", "[图 1]"], ["![图 1]", "[图 1]"],
    ["![图 1|right|320][pic]", "[pic]"], ['![图 1|right|320](a.png "A")', '(a.png "A")']
  ]) {
    const doc = Text.of([source]);
    const image = parser.parse(source).topNode.firstChild.getChild("Image");
    const close = image.getChildren("LinkMark")[1];
    const [{caption, width, reference}] = native(["imageMapping:"+JSON.stringify({
      start:image.from,alt:doc.sliceString(image.from+2,close.from),tail:doc.sliceString(close.to,image.to),visible:"图 1"
    })]);
    const edits = [{...caption, insert: "图 2"}, {...width, insert: "|200"}];
    if (reference) edits.push(reference);
    const alignment = source.includes("|right") ? "|right" : "";
    assert.equal(ChangeSet.of(edits, doc.length).apply(doc).toString(), "![图 2" + alignment + "|200]" + suffix);
  }
});

test("an indented fence preserves both new code indentation and unmodified lines", () => {
  const parse = (source,body) => native(["block:"+JSON.stringify({source,kind:"FencedCode",prefix:"",body})])[0];
  const source = "  ~~~python\nif True:\npass\n  ~~~";
  const edited = "if True:\n    pass";
  const markdown = parse(source,edited).insert;
  assert.equal(markdown, "  ~~~python\nif True:\n      pass\n  ~~~");
  assert.equal(parse(markdown).body, edited);
});

let workerPath, workerFolder;
test.after(()=>{if(workerFolder)rmSync(workerFolder,{recursive:true,force:true});});
function nativeWorker(){
  if (workerPath) return workerPath;
  workerFolder=mkdtempSync(join(tmpdir(),"sunpig-layout-"));
  const root=fileURLToPath(new URL("../../",import.meta.url));
  const engine=join(root,"App/LayoutEngine");
  const worker=join(workerFolder,"layout");
  execFileSync("swiftc",["-swift-version","5",...readdirSync(engine).filter(f=>f.endsWith(".swift")).map(f=>join(engine,f)),
    join(root,"Windows/solver/main.swift"),"-o",worker]);
  return workerPath=worker;
}
function native(requests){
  const output=execFileSync(nativeWorker(),[],{input:requests.join("\n")+"\n",encoding:"utf8"});
  return output.trim().split("\n").map(s=>JSON.parse(s)).map(r=>r.result?JSON.parse(r.result):r.error);
}

test("Swift maps source and page order, including floats, continuations and generated sheets", {skip:process.platform!=="darwin"}, ()=>{
  const sheets = Array.from({length: 8}, (_, i) => ({top: i*100, bottom: i*100+90, line:i+1}));
  academicFolios(sheets, [{kind:"cover",bottom:90},{kind:"abstract",bottom:190},{kind:"contents",bottom:590}]);
  const [plan,bottom,front,reading]=native([
    "anchors:"+JSON.stringify({slices:[
      {top:0,line:4,generated:true}, {top:30,line:1}, {top:130,line:4},
      {top:220,line:10,header:{top:180,bottom:192}}
    ],blocks:[
      {line:1,y:30},{line:8,y:70},{line:4,y:129.75},{line:5,y:165},{line:10,y:180},{line:12,y:240}
    ]}),
    "anchors:"+JSON.stringify({slices:[{top:0,line:3}],blocks:[{line:3,y:63}]}),
    "anchors:"+JSON.stringify({slices:sheets,blocks:[]}),
    "reading:"+JSON.stringify([{line:1,top:17},{line:8,top:128},{line:4,top:140},{line:9,top:128},{line:10,top:172}])
  ]);
  assert.deepEqual(plan.anchors.map(a=>a.line),[1,8,4,5,10,10,12]);
  assert.equal(plan.anchors.at(-1).offset,32);
  assert.deepEqual(plan.source.map(i=>[plan.anchors[i].line,plan.anchors[i].page]),
    [[1,1],[4,2],[5,2],[8,1],[10,2],[12,3]]);
  assert.deepEqual(plan.transitions,[0,2,1,4,6]);
  assert.deepEqual(bottom.anchors,[{line:3,page:0,offset:63}]);
  assert.deepEqual(front.anchors.map(a=>a.page),[0,1,6,7]);
  assert.deepEqual(reading,[{line:1,top:0},{line:8,top:100},{line:10,top:144}]);
});

test("Swift resolves protected Markdown fields and makes exact UTF-16 patches", {skip:process.platform!=="darwin"}, ()=>{
  const field=(raw,content,extra={})=>"field:"+JSON.stringify({kind:"text",start:3,raw,content,...extra});
  const [heading,task,abstract,math,inline,invalid,code,duplicate,row]=native([
    field("## 章节 {#sec:一}","章节 {#sec:一}",{heading:true}),
    field("- [x] 开始","[x] 开始",{item:true,task:true}),
    field("**摘要：** 正文","**摘要：** 正文",{abstract:true}),
    field("$$\nx+y \\label{eq:一}\n$$","x+y \\label{eq:一}",{kind:"math"}),
    field("😀 $x$","😀 $x$",{formula:{begin:4,content:"x"}}),
    field("😀 $x$","😀 $x$",{formula:{begin:3,content:"x"}}),
    field("~~~js\nlet x\n~~~","",{kind:"code"}),
    field("相同 **相同** 相同","相同 **相同** 相同",{caret:{runs:["相同 ","相同"],offset:1}}),
    field("|表|","",{kind:"table",line:25,rowLine:140})
  ]);
  assert.deepEqual([heading,task,abstract,math,inline,code].map(f=>[f.from,f.to]),
    [[6,8],[9,11],[11,13],[6,9],[7,8],[9,14]]);
  assert.equal(invalid,null);
  assert.equal(duplicate.offset,6);
  assert.equal(row.row,114);
  const pairs=[["a😀z","a😁z"],["é","e\u0301"],["a🚀b","ab"],["","新文本"],["a\nb","a\n测\nb"]];
  const changes=native(pairs.map(([before,after])=>"edit:"+JSON.stringify({
    before,after,length:before.length+4,from:2,selection:after.length
  })));
  for (const [i,[before,after]] of pairs.entries()){
    const patch=changes[i], doc=Text.of(("**"+before+"**").split("\n"));
    assert.equal(ChangeSet.of(patch.changes,doc.length).apply(doc).toString(),"**"+after+"**");
    assert.equal(patch.anchor,after.length+2);
    assert.equal(patch.length,after.length+4);
  }
  assert.deepEqual(changes[0].changes,[{from:3,to:5,insert:"😁"}]);
  const [caption]=native(["edit:"+JSON.stringify({from:2,before:"图",after:"新图",selection:2,length:6,
    reference:{from:4,to:6,insert:"[图]"}})]);
  assert.equal(ChangeSet.of(caption.changes,6).apply(Text.of(["![图][]"])).toString(),"![新图][图]");
});

test("Swift keeps distinct identical nodes after composed replacements and shifts", {skip:process.platform!=="darwin"}, ()=>{
  const block=(position,line,id=0)=>({position,line,id,anchors:[line,line+1]});
  const previous=[block(0,1),block(3,3),block(6,5),block(9,7,2),block(12,9)];
  const [matches]=native(["reconcile:"+JSON.stringify({previous,changes:[[0,0,3],[3,4,8]],
    next:[block(0,1),block(3,3),block(6,5,1),block(10,7),block(13,9,3),{...block(16,11),anchors:[11,14]}]})]);
  assert.deepEqual(matches,[null,{index:0,shift:2},null,{index:2,shift:2},null,null]);
});

test("Swift reuses only sheets with matching content, relative geometry and style", {skip:process.platform!=="darwin"}, ()=>{
  const sheet=(index,top,id=1)=>({index,top,bottom:top+50,line:7,boxes:[{top:top+3,bottom:top+30,left:2,width:50,id}]});
  const previous={style:1,sheets:[sheet(0,0),sheet(1,100),sheet(2,200),sheet(3,300,null)]};
  const next={style:1,sheets:[sheet(0,0,2),sheet(1,115),sheet(2,218),sheet(3,318,null)]};
  next.sheets[2].boxes[0].top+=1;
  assert.deepEqual(native([next,{...next,style:2}].map(change=>"sheets:"+JSON.stringify({previous,next:change}))),[[1],[]]);
});

const block=(top,bottom,props={})=>({band:{top,bottom},kind:"p",line:top+1,manual:false,keepNext:false,
    movable:true,plain:true,blocked:false,multiline:false,...props});

test("desktop layout protocol handles page constraints, math, figures, statistics and academic numbering", {skip:process.platform!=="darwin"}, ()=>{
  const requests=[];
  function send(key,payload) {requests.push(key+":"+JSON.stringify(payload));}
  const pages={height:100,academic:true,placements:true,compact:false,pass:0,seen:[]};
  send("pages",{...pages,blocks:[block(0,54),block(56,78,{group:"a"}),block(80,112,{group:"a"})]});
  send("pages",{...pages,blocks:[block(0,162,{kind:"table",rows:Array.from({length:10},(_,i)=>({
    band:{top:12+15*i,bottom:27+15*i},line:i+2
  }))})]});
  send("pages",{...pages,blocks:[block(0,50),block(55,132,{kind:"figure",movable:false,plain:false}),block(138,158)]});
  send("winner",{cost:100,pages:2,trials:[
    {cost:10,pages:3,prices:[],edges:[]},{cost:40,pages:2,prices:[5],edges:[[8,9]]},
    {cost:20,pages:2,prices:[1],edges:[[10,9]]}]});
  send("media",[{width:180,height:100,extra:0,zoom:1,room:91,plot:true,fixed:false}]);
  send("equation",{source:String.raw`\begin{aligned}a&=1\\b&=\begin{matrix}1\\2\end{matrix}\\c&=3\\d&=4\end{aligned}\tag{9}`,
    room:120,size:240,height:400,extra:2,zoom:1});
  send("statistics",{kind:"histogram",rows:[[1,2,6],[0,1,3]]});
  send("statistics",{kind:"box",rows:[[1,3,2,4,5]]});
  send("axis",{min:1,max:100,count:5,log:true,exact:true});
  send("plot",{type:"column",xKey:"x",fields:["a","b"],rows:[{x:"A",values:[2,3],absent:[]},
    {x:"B",values:[-1,-2],absent:[]}],stacked:true,interval:false,band:false,markers:[]});
  send("captionScan",{pdf:true,items:[{kind:"caption",text:"图：天光",id:"fig:a"},
    {kind:"caption",text:"图 1 太阳",id:"fig:b"}],links:["fig:a","page:fig:b","missing"]});
  send("academic",{blocks:["标题","摘要","研究","分析"].map((text,i)=>({text,tag:["h1","p","h2","h3"][i],
    emph:false,isBreak:false,empty:false,marker:i===1?"摘要":""})),title:"",author:"",date:"",sample:"",
    cover:true,depth:3,chapter:0,manual:["(2)"],numbered:[false,true,false]});
  send("selection",{keys:["label","value","kind"],columns:{kind:["01","1","01"]},
    specs:[{type:"line",axes:false,lines:false,graph:true,series:"kind",filters:{kind:"01"}}]});
  send("table",{columns:["a","b"],groups:{values:["a","b"]},values:[["01","02"],["0","3"]],best:[null,"max"]});
  const panels=[{top:63,bottom:94},{top:100,bottom:135}];
  const grid=block(62,137,{panels,kind:"figure",movable:false,plain:false});
  send("pages",{...pages,blocks:[block(0,60),grid,block(140,157)]});
  send("pages",{...pages,blocks:[block(0,60),{...grid,group:"pinned"},block(140,157)]});
  send("batch",["axis:"+JSON.stringify({min:0,max:10,count:5,log:false,exact:true}),"axis:{}"]);
  const [group,table,float,choice,media,equation,bins,badBox,axes,plot,refs,academic,selection,columns,split,pinned,batch]=
    native(requests);
  assert.deepEqual(group.slices.map(s=>s.top),[0,56]);
  assert.equal(table.slices.length,2);
  assert.deepEqual(table.slices[1].header,{top:0,bottom:12});
  assert.equal(float.trials[0][0].target,2);
  assert.equal(choice,1);
  assert.equal(media[0],null);
  assert.equal(equation.parts.cuts.length,1);
  assert.equal(equation.parts.tag,"\\tag{9}");
  assert.deepEqual(bins.edges,[0,1,2]);
  assert.match(badBox,/中位数/);
  assert.deepEqual(axes.ticks,[1,2,5,10,20,50,100]);
  assert.deepEqual(plot.series[1].ends,[5,-3]);
  assert.deepEqual(refs.links,["图 2","第 0 页",null]);
  assert.deepEqual(academic.sections.map(s=>s.number),["1","1.1"]);
  assert.deepEqual(academic.equations,[1,null,3]);
  assert.deepEqual(selection,[{indices:[0,2],fields:["value"],chosen:["label","value","kind"]}]);
  assert.deepEqual(columns,[{numeric:false,group:"values"},{numeric:true,group:"values",best:3}]);
  assert.equal(split.slices[1].top,97);
  assert.equal(pinned.slices[1].top,62);
  assert.equal(JSON.parse(batch[0].result).ticks.length,6);
  assert.ok(batch[1].error);
});

test("academic layout evaluates independent moves and preserves figure order",()=>{
  const fig=(top,bottom,props={})=>block(top,bottom,{kind:"figure",movable:false,plain:false,...props});
  const pages=(blocks,placements=true)=>"pages:"+JSON.stringify({height:300,academic:true,placements,compact:false,pass:0,seen:[],blocks});
  const [queue,ref,combo,elastic,pinned,table]=native([
    pages([block(0,180),fig(190,330),fig(335,425),block(430,480)]),
    pages([block(0,180),fig(190,330),block(335,385,{prose:"见图 3 测量结果"})]),
    pages([block(0,180),fig(185,345),block(350,405),fig(410,590),block(595,655)]),
    pages([block(0,80),block(95,155,{plain:false,flex:4}),fig(164,303)]),
    pages([block(0,80),fig(85,200,{placement:"bottom"}),block(205,250,{blocked:true})],false),
    pages([block(0,620,{kind:"table",tableLabel:"表 2（续）",rows:Array.from({length:12},(_,i)=>({
      band:{top:20+50*i,bottom:70+50*i},line:i+2
    }))})])
  ]);
  assert.deepEqual(queue.trials.map(([a])=>[a.index,a.through,a.target]),[[1,2,3]]);
  assert.deepEqual(ref.trials,[]);
  assert.deepEqual(combo.trials.map(t=>t.map(a=>a.index)),[[1],[3],[1,3]]);
  assert.deepEqual(elastic.trials[0][0].gaps,[{index:0,amount:3}]);
  assert.equal(pinned.moves[0].target,2);
  assert.equal(table.slices.length,3);
  for (const [i,s] of table.slices.entries()) {
    assert.equal(s.header?.continuation,i ? "表 2（续）" : undefined);
    assert.equal(s.footer,i<2 ? 20 : undefined);
    assert.ok(s.bottom-s.top+(i?44:0)+(s.footer??0)<=300);
  }
});

test("mixed paper sizes reserve notes on the page containing their first reference",()=>{
  const pages=(blocks,options={})=>"pages:"+JSON.stringify({height:300,academic:true,placements:true,
    compact:false,pass:0,seen:[],blocks,...options});
  const prose=[block(0,150),block(156,272),block(280,386)];
  const wide=block(156,588,{kind:"table",manual:true,plain:false,limit:190,tableLabel:"表 1（续）",
    rows:Array.from({length:10},(_,i)=>({band:{top:188+40*i,bottom:228+40*i},line:i+2}))});
  const float=[block(0,180),block(190,365,{kind:"figure",plain:false,movable:false}),block(374,430)];
  const [mixed,notes,disabled,reference,balanced,compact]=native([
    pages([prose[0],wide,block(590,790,{manual:true})]),
    pages(prose,{notes:[{y:215,height:38},{y:252,height:23}]}),
    pages(float,{floatFigures:false}),
    pages([...float.slice(0,2),{...float[2],prose:"从图中可以判断实验结果。"}]),
    pages([prose[0],block(165,261,{flex:4,plain:false}),block(270,438)],{balancePages:true}),
    pages([prose[0],block(165,261,{flex:4,plain:false}),block(270,438)],{balancePages:true,strategy:"compact"})
  ]);
  assert.equal(mixed.slices[0].limit,undefined);
  assert.equal(mixed.slices.at(-1).limit,undefined);
  assert.ok(mixed.slices.length>=5);
  for (const s of mixed.slices.slice(1,-1)) {
    assert.equal(s.limit,190);
    assert.ok(size(s)+(s.header ? 56 : 0)+(s.footer??0)<=190);
  }
  assert.deepEqual(notes.slices.map(s=>[s.top,s.reserve??0]),[[0,0],[156,61]]);
  assert.deepEqual(disabled.trials,[]);
  assert.deepEqual(reference.trials,[]);
  assert.ok(balanced.stretch.some(s=>s.amount<0));
  assert.deepEqual(compact.stretch,[]);
});

test("equation rows balance measured bases without splitting a fraction",()=>{
  assert.deepEqual(equationRows([30,30,30,30],[],95),[2,4]);
  assert.deepEqual(equationRows([30,30,30,30,30],[false,true],95),[2,5]);
  assert.deepEqual(equationRows([140,15],[],95),[]);
});

test("equation overrides and label size limits survive layout negotiation",()=>{
  const equation=(source,explicitOnly=false)=>"equation:"+JSON.stringify({source,room:120,size:240,height:400,extra:2,zoom:1,explicitOnly});
  const media={width:180,height:100,extra:0,zoom:1,room:96,plot:true,fixed:false};
  const [forced,protectedRows,preferred,images]=native([
    equation(String.raw`\begin{aligned}a&=1\displaybreak[4]\\b&=2\end{aligned}`,true),
    equation(String.raw`\begin{aligned}a&=1\\b&=2\\*c&=3\\d&=4\end{aligned}`),
    equation(String.raw`\begin{aligned}a&=1\\b&=2\displaybreak[2]\\c&=3\\d&=4\\e&=5\end{aligned}`),
    "media:"+JSON.stringify([{...media,minimumScale:0.97},{...media,minimumScale:0.93}])
  ]);
  assert.equal(forced.parts.cuts.length,1);
  assert.equal(protectedRows.parts,undefined);
  assert.deepEqual(preferred.parts.preferred,[0]);
  assert.equal(images[0],null);
  assert.equal(images[1].height,94);
});

test("document analysis preserves UTF-16 positions, fold ends, captions and groups",()=>{
  const events = [
    ["heading_open","引言 {#sec:intro}"],["page_control","sunpig:keep"],["page_control","sunpig:figure top"],
    ["paragraph_open","示例","image"],["paragraph_open","图 1 说明"],["page_control","sunpig:endkeep"],
    ["heading_open","引言 {#sec:intro}"],["paragraph_open","[x] 😀完成"]
  ].map(([kind,text,type="text"],i)=>({index:i,first:i+1,last:i+1,top:true,level:1,kind,
    content:text,item:i===7,runs:kind==="page_control"?[]:[{type,text}]}));
  const [doc,counts,labels,completion] = native([
    "document:"+JSON.stringify({tokens:events,lines:8}),
    "counts:"+JSON.stringify("研究𠀀 don't pre-trained U.S. 42"),
    "resources:"+JSON.stringify({items:["示例|right|250","示例","图|0"].map(text=>({kind:"image",text}))}),
    "completion:"+JSON.stringify({before:"![图](示例/图📷",explicit:false})
  ]);
  assert.deepEqual(doc.headings.map(h=>[h.id,h.end]),[["sec:intro",6],["sec:intro-1",8]]);
  assert.deepEqual(doc.groups,[{first:2,last:6}]);
  assert.equal(doc.blocks[1].marker,3);
  assert.equal(doc.blocks[1].last,5);
  assert.ok(doc.annotations.some(a=>a.placement==="top"));
  assert.ok(doc.annotations.some(a=>a.trimStart===4));
  assert.equal(counts.han,3);
  assert.equal(counts.words,4);
  assert.deepEqual(labels.map(r=>r.image),[{label:"示例",align:"right",width:"250"},{label:"示例"},{label:"图|0"}]);
  assert.deepEqual(completion,{kind:"image",folder:"示例/",count:3});
});

test("native rewrite guards preserve delimiters, escaped pipes and URL identity",()=>{
  const code="~~~swift\nold\n~~~", grid="| A | B |\n| :-- | --: |\n| a\\|b | 值 |";
  const [table,block,formula,match,duplicate,assets] = native([
    "grid:"+JSON.stringify({action:"open",source:grid,prefix:""}),
    "block:"+JSON.stringify({source:code,kind:"FencedCode",prefix:"",body:"~~~\nnew"}),
    "block:"+JSON.stringify({source:"$x$",kind:"InlineMath",prefix:"",adjacent:true,body:"x+1"}),
    "replacement:"+JSON.stringify({url:"sunpig-asset://local/img%2Fa.png",paragraph:"😀 ![A](img/a.png)"}),
    "replacement:"+JSON.stringify({url:"sunpig-asset://local/a.png",paragraph:"![A](a.png) ![B](a.png)"}),
    "manifest:"+JSON.stringify({images:["sunpig-asset://local/img%2Fa.png","sunpig-asset://local/.%2Fimg%2Fa.png"],
      links:["local.md#title","https://example.org"],charts:[],problems:[],offline:true})
  ]);
  assert.equal(native(["tableInsertion:"+JSON.stringify({data:table.data,before:"",after:"",nesting:"",row:1,col:1,from:0,creating:false,live:false})])[0].insert,grid);
  assert.equal(block.insert,"~~~~swift\n~~~\nnew\n~~~~");
  assert.equal(formula.insert,"\\(x+1\\)");
  assert.equal(match.start,8);
  assert.match(duplicate,/重复路径/);
  assert.deepEqual(assets.destinations,["local.md#title",null]);
  assert.deepEqual(assets.slots,[0,1]);
});

test("page preflight, derivation probes and print inspection use measured geometry",()=>{
  const [cover,fit,probe,issues]=native([
    "coverFit:"+JSON.stringify({height:100,measured:130,dense:true,art:true}),
    "printFit:"+JSON.stringify({height:100,elements:[{measured:90,gaps:[12.2,26]},{measured:151,header:10,rows:[10,52,89]}]}),
    "probe:"+JSON.stringify({count:5,room:100,previous:{next:2,lower:0,upper:4},measured:100}),
    "review:"+JSON.stringify({height:100,width:120,starts:[100],ends:[100,200],gaps:[],boxes:[
      {line:8,errors:[],top:50,bottom:150,row:[[98,104]]},
      {line:8,errors:["formula","formula"]},{line:23,errors:[],id:"lost",missing:true}
    ]})
  ]);
  assert.equal(cover.remove,true);
  assert.deepEqual(fit,[{index:0,room:87},{index:1,tall:[2]}]);
  assert.deepEqual(probe,{lower:3,upper:4,next:3,best:2});
  assert.deepEqual(issues.map(i=>i.line),[8,8,23]);
  assert.match(issues[0].message,/穿过文字/);
});

test("plot paths distinguish absent cells from gaps and inspect coincident observations",async()=>{
  const [trace,hit,other,clash]=native([
    "traces:"+JSON.stringify({area:true,scatter:false,series:[{color:0,states:[1,-1,1,0,1]}]}),
    "point:"+JSON.stringify({x:2,y:3,id:"test",geometry:{xs:[10,2,2],ys:[[20],[3],[4]],scatter:true}}),
    "point:"+JSON.stringify({x:10,y:20,id:"test"}),
    "chartLabels:"+JSON.stringify({kind:"values",left:0,right:80,items:[{x:20,width:18,y:9},{x:28,width:15,y:15}]})
  ]);
  assert.deepEqual(trace[0].runs,[[0,2],[4]]);
  assert.deepEqual(trace[0].bands,[[0,2]]);
  assert.deepEqual(hit,{index:1,close:[2]});
  assert.equal(other.index,0);
  assert.match(clash,/重叠/);
  const options=await parseOptions("line","data: [[x, y], [01, 2]]\nphases: [{from: 1, to: 2}]\ny: y");
  await assert.rejects(parseOptions("line","data: a\nphases: [{from: 1, to: 2}]\npanels: [{type: bar}, {type: line}]"),/phases/);
  await assert.rejects(parseOptions("line","data: a\nwhere: {k: a}\npanels: [{where: {k: b}}, {type: line}]"),/冲突/);
  assert.deepEqual(options.phases,[{from:1,to:2}]);
  assert.deepEqual((await readSheet(options)).rows,[["01","2"]]);
  await assert.rejects(parseOptions("line","data: a\nrange: [0, 1.0000000000000001]"),/精度/);
});

test("ratio checks preserve original counts and distinguish zero denominators from missing values",()=>{
  const request=(values,denominators,condition)=>"chartMetrics:"+JSON.stringify({
    formats:{rate:{format:"fraction",numerator:"hits",denominator:"total",undefinedWhenZero:condition}},
    columns:{rate:values,hits:values.map(()=>"1"),total:denominators}
  });
  const [good,mismatch,zero,conflict]=native([
    request(["0.25",null,null],["4","0","1"],"total"),
    request(["0.9"],["4"]),request(["1"],["0"]),request(["0"],["0"],"total")
  ]);
  assert.deepEqual(good.rate,["1/4","N/A",null]);
  assert.match(mismatch,/不一致/);
  assert.match(zero,/分母/);
  assert.match(conflict,/实测值/);
});

test("native writing commands keep UTF-16 positions and Markdown boundaries",()=>{
  const command=(action,source,from,to)=>"write:"+JSON.stringify({action,source,from,to,insertion:from});
  const [note,formula,fence,spans]=native([
    command("footnote","文📚稿[^1]",1,3),command("formula","a+12",0,3),
    command("fenced","a\n\x60\x60\x60\nb",0,7),
    "styleTargets:"+JSON.stringify({action:"bold",selections:[{from:0,to:24,
      lines:[{from:0,text:"# 标题 "},{from:6,text:"> - [x] 观察📚 "},{from:20,text:"  "}]}]})
  ]);
  assert.deepEqual(note.changes,[{from:1,to:3,insert:"[^2]"},{from:8,to:8,insert:"\n\n[^2]: 📚"}]);
  assert.equal(note.anchor,"文[^2]稿[^1]\n\n[^2]: 📚".length);
  assert.equal(formula.changes[0].insert,"\\(a+1\\)");
  assert.equal(fence.changes[0].insert,"\x60".repeat(4)+"\na\n\x60\x60\x60\nb\n"+"\x60".repeat(4)+"\n");
  assert.deepEqual(spans,[[[2,4],[14,18]]]);
});

test("formula hints and rendering agree on math, local resources and fenced charts",()=>{
  const math=source=>"inspectMath:"+JSON.stringify({source,base:2,head:2+source.length});
  const [grammar,incomplete,price,items,resize,file]=native([
    "grammar:{}",math("$x^2"),math("$12"),
    "resources:"+JSON.stringify({items:[{kind:"image",url:"fig/a%20b.png?v=2"},
      {kind:"image",url:"fig/%2e%2e/private.png"},{kind:"link_open",url:"javascript:alert(1)"},
      {kind:"fence",info:"chart line",lines:3,text:"x,y\n"},{kind:"fence",info:"py",lines:2}]}),
    "imageEdit:"+JSON.stringify({width:12450,range:{from:2,to:2},original:""}),
    "files:"+JSON.stringify({entries:[{name:"a[b]",path:"a b(2)"}],images:false,leading:true,trailing:true,atEnd:true})
  ]);
  assert.equal(new RegExp(grammar.math.at(-1).body).exec("x^2$")[0],"x^2");
  assert.equal(incomplete[0].missing,"$");
  assert.equal(incomplete[0].from,3);
  assert.deepEqual(price,[]);
  assert.equal(items[0].path,"fig/a b.png");
  assert.equal(items[1].path,undefined);
  assert.equal(items[2].allowed,false);
  assert.equal(items[3].chart,"line");
  assert.equal(items[4].language,"python");
  assert.equal(resize[0].insert,"|9999");
  assert.equal(file,"[a\\[b\\]](a%20b%282%29)\n");
});

test("timeline values use UTC milliseconds and reject invalid civil dates",()=>{
  const time=a=>"timeline:"+JSON.stringify({formatted:false,records:[{a,b:"2024-02-29T01:00Z"}]});
  const [utc,invalid,unspecified]=native([
    time("2024-02-29T08:01:02.345+08:00"),time("2024-02-30"),time("2024-02-29T01:00")
  ]);
  assert.equal(utc.spans[0].a,Date.parse("2024-02-29T00:01:02.345Z"));
  assert.equal(utc.ticks[0].text,"00:01:02.345");
  assert.match(invalid,/时区/);
  assert.match(unspecified,/时区/);
});

test("native chart labels keep text, identifiers and exact decimal rounding",()=>{
  const [labels,dup,sheet,table,clip]=native([
    "labels:"+JSON.stringify({values:[0.29,0.12445],format:"percent",digits:2,ticks:false}),
    "labels:"+JSON.stringify({values:[1.01,1.02],digits:1,ticks:true}),
    "chartSheet:"+JSON.stringify({text:"x,y\n1,1.0000000000000001"}),
    "chartMetrics:"+JSON.stringify({columns:{a:["杭州"],b:["001"],c:["11.125"]},
      formats:Object.fromEntries(["a","b","c"].map(k=>[k,{inferred:true,digits:2}]))}),
    "tsv:"+JSON.stringify({rows:[["=2+3","01","-0.5","1/4","a\tb"]]})
  ]);
  assert.deepEqual(labels,["29.00%","12.45%"]);
  assert.match(dup,/重复/);
  assert.deepEqual(sheet.imprecise,["1.0000000000000001"]);
  assert.deepEqual(table,{c:["11.13"]});
  assert.equal(clip,"'=2+3\t'01\t-0.5\t'1/4\t\"a\tb\"");
});

test("chart snapshots distinguish absent fields from explicit null on reparse",()=>{
  const initial={fields:["x","y"],rows:[["2",null],["3",null]],absent:[[1],[]]};
  const request=final=>"snapshotEdit:"+JSON.stringify({initial,final,text:"data: []",header:"~~~chart",kind:"line"});
  const [good,bad]=native([request(initial),request({...initial,absent:[[],[]]})]);
  assert.equal(good,"~~~chart line\ndata: []");
  assert.match(bad,/回读结果存在差异/);
});

test("search escapes literal multiline selections and wraps within one revision",()=>{
  const text="X [a+]\\\n乙📚";
  const pos=options=>"findPosition:"+JSON.stringify(options);
  const [query,first,last,stale]=native(["findQuery:"+JSON.stringify(text),
    pos({from:1,to:4,bounds:[1,4,5,8,12,15]}),pos({from:12,to:15,revision:1}),pos({from:5,to:8,revision:2})]);
  assert.equal(new RegExp(query.search,"u").exec(text)[0],text);
  assert.equal(first.previous,2);
  assert.equal(first.next,1);
  assert.equal(last.next,0);
  assert.equal(stale,null);
});

test("table focus and edits follow escaped separators and protect nonempty cells",()=>{
  const data={rows:[["A","B"],["a|b","📚"]],rules:["---","---"]};
  const request=action=>"grid:"+JSON.stringify({action,row:1,col:1,data});
  const [opened,add,drop,align]=native([
    "grid:"+JSON.stringify({action:"open",source:"| A | B |\n| --- | --- |\n| a\\|b | 📚 |",line:2,before:"| a\\|b | "}),
    request("down"),request("dropColumn"),request("right")
  ]);
  assert.equal(opened.col,1);
  assert.equal(add.row,2);
  assert.deepEqual(add.data.rows[2],["",""]);
  assert.equal(drop.confirmation,"列");
  assert.equal(align.data.rules[1],"---:");
  assert.equal(align.alignment[1],"right");
});

test("Swift reads ordered JSON fields, nested paths and original number tokens",async()=>{
  const o=await parseOptions("table","source: data.json\npath: payload.logs");
  const sheet=await readSheet(o,'{"payload":{"logs":[{"z":"\\u6c49","a":12345678901234567890},{"z":"二","a":1.0000000000000001}]}}');
  assert.deepEqual(sheet.keys,["z","a"]);
  assert.deepEqual(sheet.rows,[["汉","12345678901234567890"],["二","1.0000000000000001"]]);
  assert.ok(sheet.imprecise.has("1.0000000000000001"));
  await assert.rejects(readSheet(o,'{"payload":{"logs":[{"x":1,"x":2}]}}'),/重复字段/);
  await assert.rejects(readSheet({source:"d.jsonl"},'{"x":1}\n\n{"x":01}'),/第 3 行/);
});

test("native suggestions, YAML ranges and chart labels preserve Unicode boundaries",()=>{
  const [links,files,header,wrapped]=native([
    "suggestions:"+JSON.stringify({kind:"insert",headings:[{id:"h",title:"A [B]"}]}),
    "suggestions:"+JSON.stringify({kind:"image",labels:["a b(x)#.png"]}),
    "frontSpan:"+JSON.stringify("---\ntitle: 📚\n---\n正文"),
    "wrap:"+JSON.stringify({row:1,room:10,items:[{text:"👩‍💻图",width:20,prefixes:[10,10,10,20]},
      {text:"组12",width:14,prefixes:[6,10,14]}]})
  ]);
  assert.equal(links[0].apply,"[A \\[B\\]](#h)");
  assert.equal(files[0].apply,"a%20b%28x%29%23.png");
  assert.equal(header.after,"---\ntitle: 📚\n---".length);
  assert.deepEqual(wrapped,[{line:"👩‍💻",rest:"图"},{line:"组",rest:"12"}]);
});

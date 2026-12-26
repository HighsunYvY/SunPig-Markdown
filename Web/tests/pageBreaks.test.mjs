import test from "node:test";
import assert from "node:assert/strict";
import { ChartSources } from "../src/charts/bridge.ts";
import { filterSheet, parseOptions, readSheet } from "../src/charts/data.ts";
import { keep, pageBreaks, size } from "../src/pageBreaks.ts";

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

test("incremental breaks match a clean solve as edits shift rows, headers and manual breaks", () => {
  let seed = 2791;
  const random = n => ((seed = (Math.imul(seed,1664525)+1013904223)>>>0)>>>5)%n;
  const build = () => ({h:8+random(30), gap:random(9), force:!random(50),
    header:random(5) ? 0 : random(24), penalty:[0,5,35,keep][random(4)]});
  const doc=Array.from({length:320},build), cache={};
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
    assert.deepEqual(pageBreaks(pieces,height,cache), pageBreaks(pieces,height));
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

test("tables and plots keep distinct zero, null, missing and repeated observations", () => {
  const settings = parseOptions("line", "source: log.jsonl\nx: step\ny: value\nwhere: {run: 01}");
  const sheet = readSheet(settings, [
    '{"step":1,"run":"01","value":0,"id":12345678901234567890}',
    '{"step":1,"run":"01","value":null}',
    '{"step":1,"run":"01","id":3}',
    '{"step":2,"run":"02","value":0.31}',
    '{"step":2,"run":"01","value":0.3100}'
  ].join("\r\n"));
  const filtered = filterSheet(sheet, settings);
  assert.deepEqual(filtered.keys, ["step", "run", "value", "id"]);
  assert.deepEqual(filtered.rows, [
    ["1", "01", "0", "12345678901234567890"],
    ["1", "01", null, undefined],
    ["1", "01", undefined, "3"],
    ["2", "01", "0.3100", undefined]
  ]);
  assert.equal(sheet.rows.length, 5);
});

test("tabular import preserves quoted values and refuses ambiguous columns", () => {
  const csv = parseOptions("table", "source: data.csv");
  const table = readSheet(csv, '\uFEFFid,note,score\r\n01,"A, ""B""\r\nC",0\r\n02,,\r\n');
  assert.deepEqual(table.rows, [["01",'A, "B"\nC',"0"],["02",null,null]]);
  assert.throws(() => readSheet(csv, "x,x\n1,2"), /列名/);
  assert.throws(() => readSheet(csv, "x,y\n1"), /列/);
  assert.throws(() => parseOptions("line", "source: data.csv\ndata: [[x,y],[1,2]]"), /data.*source/);
});

test("one file snapshot survives cache eviction across chart, table and export", async () => {
  const sources = new ChartSources();
  const path = "data/实验.csv";
  const csv = parseOptions("table", "source: " + path);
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
  const latest = await active.read("runs.csv", undefined, async () => "x,y\n1,4", data =>
    readSheet(parseOptions("table",data)));
  pending.resolve("x,y\n1,1");
  await assert.rejects(late, { name: "AbortError" });
  assert.deepEqual(latest.rows, [["1", "4"]]);
});

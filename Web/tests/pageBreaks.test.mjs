import test from "node:test";
import assert from "node:assert/strict";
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
  assert.throws(() => plan([[0, 101]]), /A4/);
});

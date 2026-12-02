import assert from "node:assert/strict";
import { test } from "node:test";
import { parseRange } from "../src/desktop/range.ts";
import { partReads, validManifest, type Manifest } from "../src/desktop/parts.ts";

const m: Manifest = { id: "0123456789ab", size: 2500, partSize: 1000, parts: 3 };

test("a range inside one part", () => {
  assert.deepEqual(partReads(m, 10, 19), [{ name: "disk-0123456789ab.part000", offset: 10, length: 10 }]);
});
test("a range across parts", () => {
  assert.deepEqual(partReads(m, 990, 2009), [
    { name: "disk-0123456789ab.part000", offset: 990, length: 10 },
    { name: "disk-0123456789ab.part001", offset: 0, length: 1000 },
    { name: "disk-0123456789ab.part002", offset: 0, length: 10 },
  ]);
});
test("the whole disk", () => {
  const reads = partReads(m, 0, 2499);
  assert.equal(reads.reduce((n, r) => n + r.length, 0), 2500);
  assert.deepEqual(reads.at(-1), { name: "disk-0123456789ab.part002", offset: 0, length: 500 });
});
test("ranges outside the disk are refused", () => {
  assert.throws(() => partReads(m, 0, 2500));
  assert.throws(() => partReads(m, 5, 4));
});
test("Range headers", () => {
  assert.deepEqual(parseRange("bytes=0-99", 2500), { start: 0, end: 99 });
  assert.deepEqual(parseRange("bytes=2400-", 2500), { start: 2400, end: 2499 });
  assert.deepEqual(parseRange("bytes=-100", 2500), { start: 2400, end: 2499 });
  assert.equal(parseRange("bytes=2500-", 2500), "unsatisfiable");
  assert.equal(parseRange("bytes=0-1,5-6", 2500), null);
});
test("manifests", () => {
  assert.equal(validManifest(m, m.id), true);
  assert.equal(validManifest(m, "ffffffffffff"), false);
  assert.equal(validManifest({ ...m, partSize: 0 }, m.id), false);
  assert.equal(validManifest({ ...m, parts: 2 }, m.id), false);
  assert.equal(validManifest({ ...m, size: 2.5 }, m.id), false);
  assert.equal(validManifest(null, m.id), false);
});

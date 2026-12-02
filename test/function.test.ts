// The website's disk function, against an in-memory R2 that holds a small disk in parts.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { onRequest } from "../desktop/public/functions/disk/[name].ts";
import { manifestName, partName, type Manifest } from "../src/desktop/parts.ts";

const id = "0123456789ab";
const data = randomBytes(2500);
const m: Manifest = { id, size: data.length, partSize: 1000, parts: 3 };
const objects = new Map<string, Buffer>([[manifestName(id), Buffer.from(JSON.stringify(m))]]);
for (let i = 0; i < m.parts; i++) objects.set(partName(id, i), data.subarray(i * 1000, (i + 1) * 1000));
let gets = 0;
const DISK = {
  async get(key: string, o?: { range: { offset: number; length: number } }) {
    const b = objects.get(key);
    if (!b) return null;
    gets++;
    const slice = o ? b.subarray(o.range.offset, o.range.offset + o.range.length) : b;
    return { body: new Blob([new Uint8Array(slice)]).stream(), json: async () => JSON.parse(slice.toString()) as unknown };
  },
};
const call = (headers: Record<string, string> = {}, name = `disk-${id}.img`, method = "GET") =>
  onRequest({ request: new Request(`http://x/disk/${name}`, { method, headers }), env: { DISK }, params: { name } });

test("a range across all three parts", async () => {
  const r = await call({ range: "bytes=990-2009" });
  assert.equal(r.status, 206);
  assert.equal(r.headers.get("content-range"), "bytes 990-2009/2500");
  assert.equal(r.headers.get("content-length"), "1020");
  assert.equal(r.headers.get("etag"), `"${id}"`);
  assert.deepEqual(Buffer.from(await r.arrayBuffer()), data.subarray(990, 2010));
});
test("the whole disk without Range", async () => {
  const r = await call();
  assert.equal(r.status, 200);
  assert.deepEqual(Buffer.from(await r.arrayBuffer()), data);
});
test("HEAD reads no part, and gives the whole size", async () => {
  gets = 0;
  const r = await call({ range: "bytes=0-9" }, undefined, "HEAD");
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("content-length"), "2500");
  assert.equal(r.body, null);
  assert.equal(gets, 0); // the manifest was read before, and is kept
});
test("If-None-Match with a list, a weak tag or *", async () => {
  assert.equal((await call({ "if-none-match": `"x", W/"${id}"` })).status, 304);
  assert.equal((await call({ "if-none-match": "*" })).status, 304);
  assert.equal((await call({ "if-none-match": '"x"', range: "bytes=0-0" })).status, 206);
});
test("a short part ends the response with an error", async () => {
  const good = objects.get(partName(id, 1))!;
  objects.set(partName(id, 1), good.subarray(0, 500));
  try {
    const r = await call({ range: "bytes=900-1999" });
    await assert.rejects(r.arrayBuffer());
  } finally {
    objects.set(partName(id, 1), good);
  }
});
test("a bad manifest is refused", async () => {
  const other = "aaaaaaaaaaaa";
  objects.set(manifestName(other), Buffer.from(JSON.stringify({ id: other, size: 10, partSize: 0, parts: 1 })));
  assert.equal((await call({}, `disk-${other}.img`)).status, 500);
});
test("cached copies, a stale If-Range, and bad requests", async () => {
  assert.equal((await call({ "if-none-match": `"${id}"` })).status, 304);
  const stale = await call({ range: "bytes=0-9", "if-range": '"other"' });
  assert.equal(stale.status, 200);
  assert.equal((await stale.arrayBuffer()).byteLength, 2500);
  assert.equal((await call({ range: "bytes=2500-" })).status, 416);
  assert.equal((await call({}, "disk-ffffffffffff.img")).status, 404);
  assert.equal((await call({}, "../secret")).status, 404);
  assert.equal((await call({}, `disk-${id}.img`, "POST")).status, 405);
});

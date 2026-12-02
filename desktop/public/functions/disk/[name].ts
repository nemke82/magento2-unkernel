// Cloudflare Pages Function: GET /disk/disk-<id>.img, the public store's disk, read with Range. It is kept in
// R2 (binding DISK) as parts, with a manifest. It is on the page's own origin, so no CORS is needed.
// npm run public:site copies it with range.ts and parts.ts, and points these imports at the copies.
import { parseRange } from "../../../../src/desktop/range.ts";
import { manifestName, partReads, validManifest, type Manifest } from "../../../../src/desktop/parts.ts";

interface R2Body { body: ReadableStream<Uint8Array> }
interface Env { DISK: { get(key: string, o?: { range: { offset: number; length: number } }): Promise<(R2Body & { json(): Promise<unknown> }) | null> } }
/** Workers' stream that makes the response carry Content-Length. Node (the preview, the tests) has none. */
declare const FixedLengthStream: (new (length: number) => TransformStream<Uint8Array, Uint8Array>) | undefined;

const ID = /^disk-([0-9a-f]{12})\.img$/;
/** A disk never changes under its name, so a manifest read once is good for this worker's life. */
const manifests = new Map<string, Manifest>();

/** If-None-Match: "*", or a list of entity tags, weak or strong, compared weakly (RFC 9110, 13.1.2). */
function noneMatch(header: string | null, etag: string): boolean {
  if (header === null) return false;
  if (header.trim() === "*") return true;
  return header.split(",").some((t) => t.trim().replace(/^W\//, "") === etag);
}

export async function onRequest(ctx: { request: Request; env: Env; params: { name?: string | string[] } }): Promise<Response> {
  const { request, env } = ctx;
  const id = ID.exec(String(ctx.params.name ?? ""))?.[1];
  if (!id) return new Response("not found\n", { status: 404 });
  if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405, headers: { allow: "GET, HEAD" } });
  let m = manifests.get(id);
  if (!m) {
    const stored = await env.DISK.get(manifestName(id));
    if (!stored) return new Response("not found\n", { status: 404 });
    const read = await stored.json();
    if (!validManifest(read, id)) return new Response("bad manifest\n", { status: 500 });
    manifests.set(id, m = read);
  }

  const etag = `"${id}"`;
  const headers: Record<string, string> = {
    "content-type": "application/octet-stream", "accept-ranges": "bytes", etag,
    "cache-control": "public, max-age=31536000, immutable", // the name is a hash of the content
    "x-content-type-options": "nosniff", "cross-origin-resource-policy": "same-origin",
  };
  if (noneMatch(request.headers.get("if-none-match"), etag)) return new Response(null, { status: 304, headers });
  if (request.method === "HEAD") { // the whole disk, as HEAD needs no Range
    headers["content-length"] = String(m.size);
    return new Response(null, { status: 200, headers });
  }
  // If-Range needs a strong, exact match: anything else gets the whole disk.
  const ifRange = request.headers.get("if-range");
  const range = ifRange === null || ifRange === etag ? parseRange(request.headers.get("range") ?? undefined, m.size) : null;
  if (range === "unsatisfiable") return new Response(null, { status: 416, headers: { ...headers, "content-range": `bytes */${m.size}` } });
  const { start, end } = range ?? { start: 0, end: m.size - 1 };
  const length = end - start + 1;
  headers["content-length"] = String(length);
  if (range) headers["content-range"] = `bytes ${start}-${end}/${m.size}`;

  // One part at a time, streamed, so a large range never sits in memory. A part that gives fewer or more bytes
  // than asked would shift everything after it, so that ends the response with an error.
  const reads = partReads(m, start, end);
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  let left = 0;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    async pull(c) {
      for (;;) {
        if (!reader) {
          const next = reads.shift();
          if (!next) { c.close(); return; }
          const part = await env.DISK.get(next.name, { range: { offset: next.offset, length: next.length } });
          if (cancelled) { void part?.body.cancel(); return; }
          if (!part) { c.error(new Error(`${next.name} is missing`)); return; }
          reader = part.body.getReader();
          left = next.length;
        }
        const { done, value } = await reader.read();
        if (done) {
          if (left !== 0) { c.error(new Error(`a part ended ${left} bytes short`)); return; }
          reader = null;
          continue;
        }
        left -= value.byteLength;
        if (left < 0) { c.error(new Error("a part gave more bytes than asked")); return; }
        c.enqueue(value);
        return;
      }
    },
    cancel() { cancelled = true; void reader?.cancel(); },
  });
  const sized = typeof FixedLengthStream === "function" ? body.pipeThrough(new FixedLengthStream(length)) : body;
  return new Response(sized, { status: range ? 206 : 200, headers });
}

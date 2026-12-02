// npm run public:preview: the public website on this computer, as Cloudflare would serve it, at
// http://localhost:8091. The static files get the headers in site/_headers. /disk/ runs the website's own
// function, with the disk's parts read from disk/ in place of R2. Listens on 127.0.0.1 only.
import { createReadStream, existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join, normalize, sep } from "node:path";
import { pipeline, Readable } from "node:stream";
import { onRequest } from "../../desktop/public/functions/disk/[name].ts";
import { partsDir, siteDir } from "./paths.ts";
import { PREVIEW_PORT, publicDisk, readManifest } from "./site.ts";

if (!existsSync(join(siteDir, "_headers"))) { console.error("there is no website: run npm run public:site"); process.exit(2); }
const { id } = publicDisk();
readManifest(id); // the disk was split
const host = `localhost:${PREVIEW_PORT}`;

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json", ".wasm": "application/wasm", ".svg": "image/svg+xml",
  ".png": "image/png", ".webmanifest": "application/manifest+json", ".md": "text/markdown; charset=utf-8", ".txt": "text/plain; charset=utf-8",
  ".woff2": "font/woff2", ".mp4": "video/mp4", ".jpg": "image/jpeg",
};

/** The site's _headers, read as Cloudflare Pages reads the simple cases used here: a path, or a prefix ending in "*". */
const headerLines = readFileSync(join(siteDir, "_headers"), "utf8").split("\n").filter((l) => l.trim());
function headersFor(path: string): Record<string, string> {
  const out: Record<string, string> = {};
  let match = false;
  for (const line of headerLines) {
    if (!line.startsWith(" ")) {
      const rule = line.trim();
      match = rule.endsWith("*") ? path.startsWith(rule.slice(0, -1)) : path === rule;
    } else if (match) {
      const at = line.indexOf(":");
      out[line.slice(0, at).trim().toLowerCase()] = line.slice(at + 1).trim();
    }
  }
  return out;
}

/** R2's get(), on the parts in disk/. Names are checked, so nothing outside that directory is read. */
const DISK = {
  async get(key: string, o?: { range: { offset: number; length: number } }) {
    if (!/^disk-[0-9a-f]{12}\.(json|part\d{3})$/.test(key)) return null;
    const file = join(partsDir, key);
    if (!existsSync(file) || realpathSync(file) !== join(realpathSync(partsDir), key)) return null; // no links
    const r = o?.range;
    const body = Readable.toWeb(createReadStream(file, r ? { start: r.offset, end: r.offset + r.length - 1 } : {})) as ReadableStream<Uint8Array>;
    return { body, json: async () => JSON.parse(readFileSync(file, "utf8")) as unknown };
  },
};

let bytes = 0, requests = 0;
async function disk(req: IncomingMessage, res: ServerResponse, name: string): Promise<void> {
  const headers = new Headers();
  for (const h of ["range", "if-range", "if-none-match"]) { const v = req.headers[h]; if (typeof v === "string") headers.set(h, v); }
  const r = await onRequest({ request: new Request(`http://${host}${req.url}`, { method: req.method, headers }), env: { DISK }, params: { name } });
  res.writeHead(r.status, Object.fromEntries(r.headers));
  if (!r.body) { res.end(); return; }
  requests++;
  bytes += Number(r.headers.get("content-length") ?? 0);
  pipeline(Readable.fromWeb(r.body as import("node:stream/web").ReadableStream), res, () => {});
}

function site(req: IncomingMessage, res: ServerResponse): void {
  if (req.headers.host !== host) { res.writeHead(421).end(); return; }
  const url = URL.parse(req.url ?? "/", `http://${host}`);
  if (!url) { res.writeHead(400).end(); return; }
  const d = /^\/disk\/([^/]+)$/.exec(url.pathname);
  if (d) { disk(req, res, d[1]!).catch((e: Error) => { if (!res.headersSent) res.writeHead(500); res.end(); console.error(e.message); }); return; }
  if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(405).end(); return; }
  let path: string;
  try { path = decodeURIComponent(url.pathname); } catch { res.writeHead(400).end(); return; }
  if (path.includes("\0") || path.includes("\\")) { res.writeHead(400).end(); return; }
  let target = normalize(join(siteDir, path));
  if (target !== siteDir && !target.startsWith(siteDir + sep)) { res.writeHead(404).end(); return; }
  if (existsSync(target) && statSync(target).isDirectory()) {
    // The still-encoded path, with one leading slash: "//x" would send the browser to another site.
    if (!path.endsWith("/")) { res.writeHead(308, { location: `/${url.pathname.replace(/^\/+/, "")}/${url.search}` }).end(); return; }
    target = join(target, "index.html");
  }
  // Only real files inside the site: a link could point anywhere.
  if (existsSync(target) && !realpathSync(target).startsWith(realpathSync(siteDir) + sep)) { res.writeHead(404).end(); return; }
  if (!existsSync(target) || !statSync(target).isFile() || target === join(siteDir, "_headers")) {
    res.writeHead(404, headersFor(path)).end("not found\n");
    return;
  }
  res.writeHead(200, {
    "content-type": TYPES[extname(target)] ?? "application/octet-stream", "content-length": statSync(target).size,
    "cache-control": "no-cache", ...headersFor(path),
  });
  if (req.method === "HEAD") { res.end(); return; }
  pipeline(createReadStream(target), res, () => {});
}

createServer(site).listen(PREVIEW_PORT, "127.0.0.1", () => {
  console.log(`[preview] open http://${host}/ in Chrome or Edge. Ctrl-C stops this`);
});
// How much of the disk the browser read: what a first visit downloads from the website.
let last = 0;
setInterval(() => {
  if (bytes === last) return;
  last = bytes;
  console.log(`[preview] disk read so far: ${(bytes / 2 ** 20).toFixed(0)} MiB in ${requests} requests`);
}, 15_000).unref();
for (const s of ["SIGINT", "SIGTERM"] as const) process.on(s, () => process.exit(0));

// npm run desktop:linux (--linux): the desktop without a store, at http://localhost:8090. It has an
// empty disk of its own in the browser, and the internet. The store's disk is not even opened.
// npm run desktop: serves the desktop, and the store's disk to it, at http://desktop.localhost:8090.
// The disk holds the store's secrets. So this listens on 127.0.0.1 only, answers only to its own address
// (against DNS rebinding), needs a key that is new on every start (against other local programs and
// users), and lets no other site read anything. Unkernel's preview of guest pages is off, here and in our
// patch: it would show them at this same address, where they could read the disk. Chromium in the guest does not need it.
import { spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { createServer, request, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { pipeline, Readable } from "node:stream";
import { lockStore } from "../store/provision.ts";
import { buildDir, CURRENT_PATH, currentFile, DESKTOP_HOST, DESKTOP_PORT, desktopDir, diskFile, LINUX_HOST } from "./paths.ts";
import { parseRange } from "./range.ts";

const page = join(buildDir, "src/web/.output/server/index.mjs");
if (!existsSync(page)) { console.error("the desktop is not built: run npm run desktop:build"); process.exit(2); }
const linux = process.argv.includes("--linux");
if (!linux && !existsSync(currentFile)) { console.error("there is no desktop disk: run npm run desktop:prepare"); process.exit(2); }

async function openStoreDisk() {
  process.on("exit", lockStore(desktopDir));
  const { id } = JSON.parse(readFileSync(currentFile, "utf8")) as { id: string };
  if (!/^[0-9a-f]{12}$/.test(id)) throw new Error(`bad disk id in ${currentFile}`);
  // Opened once, so every answer comes from the same file.
  const file = await open(diskFile(id), "r");
  return { id, file, size: (await file.stat()).size, path: `/store/disk-${id}.img`, etag: `"${id}"` };
}
type StoreDisk = Awaited<ReturnType<typeof openStoreDisk>>;
const store: StoreDisk | null = linux ? null : await openStoreDisk();

const host = linux ? LINUX_HOST : DESKTOP_HOST;
const origin = `http://${host}`;
const key = randomBytes(32).toString("hex");
const COOKIE = "m2uk_desktop";
const same = (a: string) => /^[0-9a-f]{64}$/.test(a) && timingSafeEqual(Buffer.from(a), Buffer.from(key));
const allowed = (req: IncomingMessage) => (req.headers.cookie ?? "").split(/;\s*/)
  .some((c) => c.startsWith(`${COOKIE}=`) && same(c.slice(COOKIE.length + 1)));

async function* chunks({ file }: StoreDisk, start: number, end: number): AsyncGenerator<Buffer> {
  for (let at = start; at <= end;) {
    const buffer = Buffer.allocUnsafe(Math.min(256 * 1024, end - at + 1));
    const { bytesRead } = await file.read(buffer, 0, buffer.length, at);
    if (bytesRead === 0) throw new Error("the disk file became shorter");
    yield buffer.subarray(0, bytesRead);
    at += bytesRead;
  }
}

function disk(store: StoreDisk, req: IncomingMessage, res: ServerResponse): void {
  const { size, etag } = store;
  const site = req.headers["sec-fetch-site"];
  if (site !== undefined && site !== "same-origin") { res.writeHead(403).end(); return; }
  if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(405, { allow: "GET, HEAD" }).end(); return; }
  const headers = {
    "content-type": "application/octet-stream", "accept-ranges": "bytes", etag, "cache-control": "no-store",
    "cross-origin-resource-policy": "same-origin", "x-content-type-options": "nosniff",
  };
  const usable = req.headers["if-range"] === undefined || req.headers["if-range"] === etag;
  const range = usable ? parseRange(req.headers.range, size) : null;
  if (range === "unsatisfiable") { res.writeHead(416, { ...headers, "content-range": `bytes */${size}` }).end(); return; }
  const { start, end } = range ?? { start: 0, end: size - 1 };
  res.writeHead(range ? 206 : 200, {
    ...headers, "content-length": end - start + 1, ...(range ? { "content-range": `bytes ${start}-${end}/${size}` } : {}),
  });
  if (req.method === "HEAD") { res.end(); return; }
  // Not a stream on the shared file: destroying one closes the file for every later request.
  pipeline(Readable.from(chunks(store, start, end)), res, () => {});
}

// Upstream's built page server, on a port of its own.
const inner = await new Promise<number>((resolve, reject) => {
  const s = createServer().once("error", reject);
  s.listen(0, "127.0.0.1", () => { const { port } = s.address() as { port: number }; s.close(() => resolve(port)); });
});
const child = spawn(process.execPath, [page], {
  stdio: ["ignore", "inherit", "inherit"],
  env: { PATH: process.env.PATH, HOST: "127.0.0.1", NITRO_HOST: "127.0.0.1", PORT: String(inner), NITRO_PORT: String(inner) },
});
child.on("exit", (code) => { console.error(`the page server stopped (${code})`); process.exit(1); });
process.on("exit", () => child.kill());
for (const s of ["SIGINT", "SIGTERM"] as const) process.on(s, () => process.exit(0));

child.on("error", (e) => { console.error(e.message); process.exit(1); });
for (let i = 0; ; i++) {
  const up = await fetch(`http://127.0.0.1:${inner}/`).then((r) => r.ok, () => false);
  if (up) break;
  if (i === 100) { console.error("the page server did not start"); process.exit(1); }
  await new Promise((r) => setTimeout(r, 100));
}

createServer((req, res) => {
  if (req.headers.host !== host) { res.writeHead(421).end("wrong host\n"); return; }
  const url = URL.parse(req.url ?? "/", origin); // null if it is malformed, where new URL() would throw
  if (!url) { res.writeHead(400).end("bad address\n"); return; }
  const given = url.pathname === "/open" ? url.searchParams.get("key") : null;
  if (given !== null && same(given)) {
    res.writeHead(303, {
      location: linux ? "/?distro=debian&mem=2048&cpus=4&worker=1" : "/?distro=debian&mem=3584&cpus=4&worker=1&net=0&autostart=1",
      "cache-control": "no-store", "referrer-policy": "no-referrer",
      "set-cookie": `${COOKIE}=${key}; HttpOnly; SameSite=Strict; Path=/`,
    }).end();
    return;
  }
  if (!allowed(req)) { res.writeHead(403).end("Open the desktop with the link that npm run desktop printed.\n"); return; }
  if (/^\/vm(-sw\.js|-ws\.js|\/|$)/.test(url.pathname)) { res.writeHead(404).end("The preview is off.\n"); return; }
  if (url.pathname === CURRENT_PATH) {
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store", "cross-origin-resource-policy": "same-origin" });
    res.end(JSON.stringify(store ? { url: store.path, persist: `m2uk-store-${store.id}` } : { linux: true }));
    return;
  }
  if (store && url.pathname === store.path) { disk(store, req, res); return; }
  const { cookie: _, ...headers } = req.headers; // the page server does not need the key
  const out = request({ host: "127.0.0.1", port: inner, method: req.method, path: req.url, headers }, (r) => {
    res.writeHead(r.statusCode ?? 502, r.headers);
    r.pipe(res);
  });
  out.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end(); });
  res.on("close", () => out.destroy());
  req.pipe(out);
}).listen(DESKTOP_PORT, "127.0.0.1", () => {
  console.log(`[desktop] open this link in Chrome or Edge${linux ? "" : ". Keep it private, it opens the store's disk"}:\n\n  ${origin}/open?key=${key}\n`);
  console.log(`[desktop] ${linux ? "" : "wait for the desktop, then open Magento > Start store. "}Ctrl-C stops this server`);
});

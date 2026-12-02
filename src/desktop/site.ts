// npm run public:site: makes the public website from the built desktop and the public disk, in deployDir:
//   site/       static files: the landing page, the desktop's page at /desktop/, the licenses, _headers
//   functions/  a Cloudflare Pages Function that serves the disk at /disk/, on the page's own origin
//   disk/       the disk as parts of 256 MiB (Wrangler uploads at most 315 MB per file), and its manifest
// npm run public:preview serves the same, and npm run public:publish uploads it.
import { spawn } from "node:child_process";
import { closeSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { OPENSEARCH_VERSION, PUBLIC_STORE_DIR, STORE_VERSION } from "../store/config.ts";
import { findLeaks } from "./leaks.ts";
import { manifestName, PART_SIZE, partName, validManifest, type Manifest } from "./parts.ts";
import { buildDir, deployDir, partsDir, siteDir } from "./paths.ts";

export const PREVIEW_PORT = 8091;
/** What the local store desktop uses too. */
const DESKTOP_QUERY = "?distro=debian&mem=3584&cpus=4&worker=1&net=0&autostart=1";
const REPO_URL = "https://github.com/nemke82/magento2-unkernel";

export const publicDesktopDir = join(PUBLIC_STORE_DIR, "../desktop");

export function publicDisk(): { id: string; file: string; packages: string } {
  const current = join(publicDesktopDir, "current.json");
  if (!existsSync(current)) throw new Error("there is no public disk: run npm run public:store, then npm run public:prepare");
  const { id } = JSON.parse(readFileSync(current, "utf8")) as { id: string };
  if (!/^[0-9a-f]{12}$/.test(id)) throw new Error(`bad disk id in ${current}`);
  return { id, file: join(publicDesktopDir, `disk-${id}.img`), packages: join(publicDesktopDir, `packages-${id}.txt`) };
}

/** The disk's manifest, after checking it and the size of every part. */
export function readManifest(id: string): Manifest {
  const m = JSON.parse(readFileSync(join(partsDir, manifestName(id)), "utf8")) as unknown;
  if (!validManifest(m, id)) throw new Error(`the manifest of disk ${id} is not valid`);
  for (let i = 0; i < m.parts; i++) {
    const want = Math.min(m.partSize, m.size - i * m.partSize);
    const f = join(partsDir, partName(id, i));
    if (!existsSync(f) || !lstatSync(f).isFile() || lstatSync(f).size !== want) throw new Error(`${partName(id, i)} is missing or has the wrong size`);
  }
  return m;
}

async function main(): Promise<void> {
  const web = join(buildDir, "src/web/.output");
  if (!existsSync(join(web, "server/index.mjs"))) throw new Error("the desktop is not built: run npm run desktop:build");
  const disk = publicDisk();
  if (!existsSync(disk.file) || !existsSync(disk.packages)) throw new Error(`the public disk ${disk.id} is incomplete`);
  // Again, on the exact bytes that get published: public:prepare checked them when it made the disk.
  const leaks = await findLeaks(disk.file);
  if (leaks.length) throw new Error(`the public disk holds ${leaks.join(", ")}. Nothing was made`);
  const repo = join(import.meta.dirname, "../..");

  rmSync(siteDir, { recursive: true, force: true });
  rmSync(join(deployDir, "functions"), { recursive: true, force: true });
  rmSync(join(deployDir, "lib"), { recursive: true, force: true });
  mkdirSync(siteDir, { recursive: true });
  // The page's files. Not the pre-compressed copies (the host compresses), the guest preview (off), or the
  // upstream test pages.
  const skip = /\.(br|gz|zst)$|^(vm-sw\.js|vm-ws\.js|profile\.html|smp-probe\.html|llms\.txt)$/;
  cpSync(join(web, "public"), siteDir, { recursive: true, filter: (src) => {
    if (lstatSync(src).isSymbolicLink()) throw new Error(`${src} is a link: the website takes real files only`);
    return !skip.test(src.split("/").pop()!);
  } });

  // The desktop's own page, as upstream's server renders it, at /desktop/.
  mkdirSync(join(siteDir, "desktop"));
  writeFileSync(join(siteDir, "desktop/index.html"), await renderPage(join(web, "server/index.mjs")));

  mkdirSync(join(siteDir, "store"));
  writeFileSync(join(siteDir, "store/current.json"), JSON.stringify({ url: `/disk/disk-${disk.id}.img`, persist: `m2uk-store-${disk.id}` }) + "\n");

  const fill = (s: string) => s.replace(/^<!-- npm run public:site fills in .*-->\n/m, "").replaceAll("{{STORE_VERSION}}", STORE_VERSION).replaceAll("{{DESKTOP_URL}}", `/desktop/${DESKTOP_QUERY}`)
    .replaceAll("{{REPO_URL}}", REPO_URL).replaceAll("{{DISK_ID}}", disk.id).replaceAll("{{OPENSEARCH_VERSION}}", OPENSEARCH_VERSION);
  const unfilled = (t: string) => { if (/\{\{\w+\}\}/.test(t)) throw new Error("a {{value}} in a page was not filled in"); return t; };
  writeFileSync(join(siteDir, "index.html"), unfilled(fill(readFileSync(join(repo, "desktop/public/index.html"), "utf8"))));
  mkdirSync(join(siteDir, "licenses"));
  writeFileSync(join(siteDir, "licenses/index.html"), unfilled(fill(readFileSync(join(repo, "desktop/public/licenses.html"), "utf8"))));
  copyFileSync(disk.packages, join(siteDir, "licenses/debian-packages.txt"));
  copyFileSync(join(repo, "src/store/composer.lock"), join(siteDir, "licenses/composer.lock.json"));
  copyFileSync(join(repo, "LICENSE"), join(siteDir, "licenses/LICENSE.txt"));
  copyFileSync(join(repo, "THIRD-PARTY-NOTICES.md"), join(siteDir, "licenses/THIRD-PARTY-NOTICES.md"));
  copyFileSync(join(repo, "assets/desktop-cart.png"), join(siteDir, "desktop-cart.png"));
  copyFileSync(join(repo, "assets/magento2-unkernel.mp4"), join(siteDir, "video.mp4"));
  copyFileSync(join(repo, "assets/video-poster.jpg"), join(siteDir, "video-poster.jpg"));
  writeFileSync(join(siteDir, "_headers"), HEADERS);
  // Without it, Cloudflare Pages answers every unknown path with the landing page.
  writeFileSync(join(siteDir, "404.html"), '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
    + '<title>Not found</title><style>body{font:16px/1.6 system-ui,sans-serif;margin:3rem 16px;background:#fbfaf8;color:#1d1b19}'
    + '@media (prefers-color-scheme:dark){body{background:#141312;color:#eeebe7}a{color:#fb923c}}</style>'
    + '<p>Not found. <a href="/">Back to the start</a></p>\n');
  writeFileSync(join(siteDir, "robots.txt"), "User-agent: *\nDisallow: /desktop/\nDisallow: /disk/\n");

  // The function, with its imports pointed at copies of the shared modules.
  mkdirSync(join(deployDir, "functions/disk"), { recursive: true });
  mkdirSync(join(deployDir, "lib"));
  for (const f of ["range.ts", "parts.ts"]) copyFileSync(join(repo, "src/desktop", f), join(deployDir, "lib", f));
  const fn = readFileSync(join(repo, "desktop/public/functions/disk/[name].ts"), "utf8");
  const pointed = fn.replaceAll("../../../../src/desktop/", "../../lib/");
  if (pointed === fn) throw new Error("the function's imports were not found");
  writeFileSync(join(deployDir, "functions/disk/[name].ts"), pointed);

  const m = split(disk.id, disk.file);
  console.log(`[site] ${deployDir}: the website, its function, and the disk in ${m.parts} parts (${(m.size / 2 ** 30).toFixed(1)} GiB)`);
  console.log(`[site] next: npm run public:preview, to try it at http://localhost:${PREVIEW_PORT}/`);
}

/** Splits the disk into parts, once per disk. The manifest is written last, and checked against the parts when read. */
function split(id: string, file: string): Manifest {
  if (existsSync(join(partsDir, manifestName(id)))) return readManifest(id);
  rmSync(partsDir, { recursive: true, force: true }); // parts of an older disk
  mkdirSync(partsDir, { recursive: true });
  const size = statSync(file).size;
  const m: Manifest = { id, size, partSize: PART_SIZE, parts: Math.ceil(size / PART_SIZE) };
  const input = openSync(file, "r");
  const buffer = Buffer.allocUnsafe(8 * 2 ** 20);
  try {
    for (let i = 0; i < m.parts; i++) {
      const out = openSync(join(partsDir, partName(id, i)), "w");
      try {
        const end = Math.min(size, (i + 1) * PART_SIZE);
        for (let at = i * PART_SIZE; at < end;) {
          const n = readSync(input, buffer, 0, Math.min(buffer.length, end - at), at);
          if (n === 0) throw new Error("the disk file became shorter");
          for (let done = 0; done < n;) done += writeSync(out, buffer, done, n - done);
          at += n;
        }
      } finally {
        closeSync(out);
      }
    }
  } finally {
    closeSync(input);
  }
  writeFileSync(join(partsDir, `${manifestName(id)}.part`), JSON.stringify(m) + "\n");
  renameSync(join(partsDir, `${manifestName(id)}.part`), join(partsDir, manifestName(id)));
  return readManifest(id);
}

/**
 * Cloudflare Pages' _headers (they do not apply to the function, which sets its own). Cross-origin isolation,
 * which the desktop needs. No other site may frame it. The hashed assets never change.
 */
const HEADERS = `/*
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Embedder-Policy: require-corp
  Cross-Origin-Resource-Policy: same-origin
  Content-Security-Policy: frame-ancestors 'none'
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
/assets/*
  Cache-Control: public, max-age=31536000, immutable
/store/*
  Cache-Control: no-cache
`;

/** Starts upstream's page server on a free port, only long enough to save its page. */
async function renderPage(server: string): Promise<string> {
  const port = await new Promise<number>((resolve, reject) => {
    const s = createServer().once("error", reject);
    s.listen(0, "127.0.0.1", () => { const { port } = s.address() as { port: number }; s.close(() => resolve(port)); });
  });
  const child = spawn(process.execPath, [server], {
    stdio: "ignore", env: { PATH: process.env.PATH, HOST: "127.0.0.1", NITRO_HOST: "127.0.0.1", PORT: String(port), NITRO_PORT: String(port) },
  });
  try {
    for (let i = 0; i < 100; i++) {
      const r = await fetch(`http://127.0.0.1:${port}/`).catch(() => null);
      if (r?.ok) {
        const html = await r.text();
        if (!html.includes('src="/assets/')) throw new Error("the desktop's page does not look as expected");
        return html;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error("the page server did not start");
  } finally {
    child.kill();
  }
}

if (import.meta.main) await main();

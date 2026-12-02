// npm run desktop:prepare: copies the installed store's disk and adds what the desktop needs. The store
// itself is only read. Every disk gets a new name and is never changed afterwards, because browsers keep
// their changes against exactly these bytes.
// npm run public:prepare (M2UK_PUBLIC=1): the same for the public store, whose disk goes on a website. Its
// demo logins go on the disk, its logs go, and the disk is shrunk and named after its content.
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Guest } from "../runtime/guest.ts";
import { FIXTURES, GUEST_HTTP_PORT, PRIVATE_STORE_DIR, PUBLIC_STORE_DIR, STORE_GUEST, STORE_PORT, STORE_URL, storeDir } from "../store/config.ts";
import { FPM_FILE_CACHE, loadCredentials, lockStore, magento } from "../store/provision.ts";
import { guestScript, startStore, stopStore } from "../store/services.ts";
import { findLeaks } from "./leaks.ts";
import { currentFile, desktopDir, diskFile } from "./paths.ts";

/** What upstream's Chromium app installs (web/src/apps/browsers/chromium.ts). */
const CHROMIUM = ["chromium", "libegl1", "libegl-mesa0", "libva2", "libva-drm2", "fonts-liberation", "dbus-daemon"];

const PUBLIC = process.env.M2UK_PUBLIC === "1";
// storeDir() is the public store's fixed place in public mode. This also makes sure that no link points it,
// or a directory above it, at your own store.
const real = (p: string) => (existsSync(p) ? realpathSync(p) : p);
if (PUBLIC && (storeDir() !== PUBLIC_STORE_DIR || real(PUBLIC_STORE_DIR) === real(PRIVATE_STORE_DIR) || real(PUBLIC_STORE_DIR) !== PUBLIC_STORE_DIR)) {
  console.error("the public disk is made only from the public store, never from your own"); process.exit(2);
}
const source = join(storeDir(), "disk.img");
if (!existsSync(source)) {
  console.error("there is no store yet: run npm run store first, and stop it when it is ready");
  process.exit(2);
}
const log = (s: string) => console.log(`[desktop] ${s}`);
mkdirSync(desktopDir, { recursive: true, mode: 0o700 });
const id = randomBytes(6).toString("hex");
const part = `${diskFile(id)}.part`;

const unlockStore = lockStore(storeDir()); // also makes sure that the store is stopped
process.on("exit", unlockStore);
process.on("exit", lockStore(desktopDir));
log("copying the store's disk");
execFileSync("cp", ["--reflink=auto", "--sparse=always", source, part], { stdio: "inherit" });
unlockStore();

const guest = await Guest.boot({ ...STORE_GUEST, disk: part });
try {
  const done = await guest.try("test -e /srv/m2uk/complete");
  if (done.exitCode !== 0) throw new Error("the store's installation is not complete");
  // Stores from older versions do not have PHP's cache on disk.
  await guest.sh(`install -d -o www-data -g www-data -m 700 /var/cache/m2uk-php
    grep -q '^opcache.file_cache=' /etc/php/8.4/fpm/conf.d/99-m2uk.ini || echo '${FPM_FILE_CACHE}' >> /etc/php/8.4/fpm/conf.d/99-m2uk.ini`);
  // Chromium in the guest opens the same address as a browser outside it, so nginx also listens there.
  await guest.writeFile("/usr/local/sbin/m2uk-store", guestScript());
  await guest.sh(`chmod 755 /usr/local/sbin/m2uk-store
    sh -n /usr/local/sbin/m2uk-store
    grep -q 'listen 127.0.0.1:${STORE_PORT};' /etc/nginx/conf.d/store.conf ||
      sed -i 's/listen 127.0.0.1:${GUEST_HTTP_PORT};/&\\n  listen 127.0.0.1:${STORE_PORT};/' /etc/nginx/conf.d/store.conf
    nginx -t`);

  // The store makes code, styles and scripts when they are first needed, which takes minutes per page in a
  // browser tab. This makes them now, while Chromium is installed.
  log("installing Chromium, and making the store's styles and scripts (about 10 minutes)");
  await startStore(guest, log);
  const work = await Promise.allSettled([
    guest.install(CHROMIUM),
    guest.sh(`${magento("setup:static-content:deploy -f -s quick --jobs=3 --area frontend --theme Magento/luma en_US")} >/var/log/m2uk/static.log 2>&1
      ${magento("setup:static-content:deploy -f -s quick --jobs=3 --area adminhtml --theme Magento/backend en_US")} >>/var/log/m2uk/static.log 2>&1`, 3_600_000),
  ]);
  for (const w of work) if (w.status === "rejected") throw w.reason;

  log("opening the main pages once");
  const pages = ["", `catalogsearch/result/?q=${FIXTURES[0]!.name.split(" ")[1]!.toLowerCase()}`, `${FIXTURES[0]!.sku}.html`,
    "checkout/cart/", "customer/account/login/", "customer/section/load/?sections=cart", "admin/"];
  for (const path of pages) {
    const code = await guest.sh(`curl -sL -o /dev/null -w '%{http_code}' --max-time 900 '${STORE_URL}${path}'`, 960_000);
    if (code !== "200") throw new Error(`${STORE_URL}${path} answered ${code}`);
  }
  await stopStore(guest); // this also keeps OpenSearch's class archive
  if (PUBLIC) await makePublic(guest);
  await guest.sh(`chromium --version
    apt-get clean
    touch /srv/m2uk/desktop
    sync`, 600_000);
  if (!(await guest.vm.sync())) throw new Error("the copy was not confirmed as saved");
  await guest.shutdown(120_000);
} catch (e) {
  console.error((e as Error).message);
  await guest.stop();
  rmSync(part, { force: true });
  process.exit(1);
}
let ready = id;
if (PUBLIC) {
  try {
    ready = await shrinkAndName(part);
    log("checking the disk for anything of your own");
    const leaks = await findLeaks(part);
    if (leaks.length) throw new Error(`the public disk holds ${leaks.join(", ")}. It was deleted, and nothing was published`);
    renameSync(`${part}.packages`, join(desktopDir, `packages-${ready}.txt`));
  } catch (e) {
    console.error((e as Error).message);
    rmSync(part, { force: true });
    rmSync(`${part}.packages`, { force: true });
    process.exit(1);
  }
}
renameSync(part, diskFile(ready));
writeFileSync(`${currentFile}.part`, JSON.stringify({ id: ready }) + "\n", { mode: 0o600 });
renameSync(`${currentFile}.part`, currentFile);
log(PUBLIC ? `ready (${ready}): run npm run public:site` : `ready (${ready}): run npm run desktop. Older disks in ${desktopDir} are kept`);
process.exit(0);

/** The demo logins, shown by the desktop's Admin login app; no logs or histories; the list of packages, for the notices. */
async function makePublic(g: Guest): Promise<void> {
  const c = loadCredentials(storeDir());
  await g.writeFile("/srv/m2uk/admin-login.json", JSON.stringify({ adminUser: c.adminUser, adminPassword: c.adminPassword, totpSecret: c.totpSecret }));
  await g.sh("mkdir -p /usr/local/lib/m2uk");
  await g.writeFile("/usr/local/lib/m2uk/admin-login.php", readFileSync(join(import.meta.dirname, "../store/admin-login.php"), "utf8"));
  await g.writeFile("/usr/local/sbin/m2uk-admin-login", "#!/bin/sh\nexec php /usr/local/lib/m2uk/admin-login.php\n");
  await g.sh(`chmod 600 /srv/m2uk/admin-login.json && chmod 644 /usr/local/lib/m2uk/admin-login.php && chmod 755 /usr/local/sbin/m2uk-admin-login
    /usr/local/sbin/m2uk-admin-login >/dev/null
    rm -rf /var/log/m2uk/* /srv/store/var/log/* /srv/store/var/report/* /root/.bash_history /home/*/.bash_history /var/lib/apt/lists/*
    find /var/log -type f \\( -name '*.gz' -o -name '*.[0-9]' \\) -delete
    find /var/log -type f -exec truncate -s 0 {} +`, 600_000);
  writeFileSync(`${part}.packages`, (await g.sh("dpkg-query -W -f='${Package} ${Version}\\n'")) + "\n");
}

/** The file system's block size and block count, from its superblock. */
function geometry(file: string): { blockSize: number; blocks: number } {
  const out = execFileSync("dumpe2fs", ["-h", file], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const field = (name: string) => Number(new RegExp(`^${name}:\\s+(\\d+)$`, "m").exec(out)?.[1]);
  const g = { blockSize: field("Block size"), blocks: field("Block count") };
  if (!(g.blockSize > 0 && g.blocks > 0)) throw new Error("dumpe2fs gave no block size or count");
  return g;
}

/** Shrinks the file system to what it holds plus room to run, and names the disk after a hash of its bytes. */
async function shrinkAndName(file: string): Promise<string> {
  log("shrinking the disk");
  // -p records the check, which resize2fs asks for. Exit 0 only: a cleanly stopped guest leaves nothing to fix.
  execFileSync("e2fsck", ["-fp", file], { stdio: ["ignore", "ignore", "inherit"] });
  const before = geometry(file);
  const min = Number(/: (\d+)\s*$/.exec(execFileSync("resize2fs", ["-P", file], { encoding: "utf8" }))?.[1]);
  if (!(min > 0)) throw new Error("resize2fs gave no minimum size");
  // 2 GiB to run in, but never larger than it was.
  const blocks = Math.min(before.blocks, min + Math.ceil(2 * 2 ** 30 / before.blockSize));
  execFileSync("resize2fs", [file, String(blocks)], { stdio: ["ignore", "ignore", "inherit"] });
  const after = geometry(file);
  if (after.blocks !== blocks || after.blockSize !== before.blockSize) throw new Error("resize2fs did not give the expected size");
  execFileSync("truncate", ["-s", String(after.blocks * after.blockSize), file]);
  execFileSync("e2fsck", ["-fn", file], { stdio: ["ignore", "ignore", "inherit"] });
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex").slice(0, 12);
}

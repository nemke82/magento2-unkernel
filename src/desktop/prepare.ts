// npm run desktop:prepare: copies the installed store's disk and adds what the desktop needs. The store
// itself is only read. Every disk gets a new name and is never changed afterwards, because browsers keep
// their changes against exactly these bytes.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Guest } from "../runtime/guest.ts";
import { FIXTURES, GUEST_HTTP_PORT, STORE_GUEST, STORE_PORT, STORE_URL, storeDir } from "../store/config.ts";
import { FPM_FILE_CACHE, lockStore, magento } from "../store/provision.ts";
import { guestScript, startStore, stopStore } from "../store/services.ts";
import { currentFile, desktopDir, diskFile } from "./paths.ts";

/** What upstream's Chromium app installs (web/src/apps/browsers/chromium.ts). */
const CHROMIUM = ["chromium", "libegl1", "libegl-mesa0", "libva2", "libva-drm2", "fonts-liberation", "dbus-daemon"];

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
renameSync(part, diskFile(id));
writeFileSync(`${currentFile}.part`, JSON.stringify({ id }) + "\n", { mode: 0o600 });
renameSync(`${currentFile}.part`, currentFile);
log(`ready (${id}): run npm run desktop. Older disks in ${desktopDir} are kept`);
process.exit(0);

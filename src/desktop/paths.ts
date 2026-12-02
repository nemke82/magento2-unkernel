import { homedir } from "node:os";
import { join } from "node:path";
import { storeDir } from "../store/config.ts";

export const desktopDir = join(storeDir(), "../desktop");
/** Names the disk in use: { "id": "..." }. A prepared disk is never changed, and a new one gets a new id. */
export const currentFile = join(desktopDir, "current.json");
export const diskFile = (id: string) => join(desktopDir, `disk-${id}.img`);
const cacheDir = join(process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "magento2-unkernel");
export const buildDir = join(cacheDir, "desktop-build");
/** npm run public:site makes the deployment here: the website in site/, its function in functions/, the disk's parts in disk/. */
export const deployDir = join(cacheDir, "public-deploy");
export const siteDir = join(deployDir, "site");
export const partsDir = join(deployDir, "disk");
/** Not 8089, so the desktop and `npm run store` can both run. */
export const DESKTOP_PORT = 8090;
/**
 * Cookies ignore the port, so on "localhost" the desktop's key would also go to every other local server.
 * Browsers resolve names under .localhost to this computer, and treat them as secure.
 */
export const DESKTOP_HOST = `desktop.localhost:${DESKTOP_PORT}`;
/**
 * The plain Linux desktop. Unkernel's proxy and Debian mirror accept "localhost", but not names under it. This
 * is still another origin than DESKTOP_HOST, so it cannot reach the store data that browsers keep. Its key may
 * go to other local servers, but only opens a page that has no store.
 */
export const LINUX_HOST = `localhost:${DESKTOP_PORT}`;
/** The page asks here which disk to open. */
export const CURRENT_PATH = "/store/current.json";

import { homedir } from "node:os";
import { join } from "node:path";

/** Exact versions. Changing one means running the d1 probe again. */
export const STORE_PACKAGE = "magento/project-community-edition";
export const STORE_VERSION = "2.4.8-p5";
/** Serves the public magento/* packages without Marketplace keys. */
export const STORE_REPOSITORY = "https://mirror.mage-os.org/";
export const OPENSEARCH_VERSION = "2.19.4";
/** The core ("min") build: no plugins, its own arm64 JDK. */
export const OPENSEARCH_URL = `https://artifacts.opensearch.org/releases/core/opensearch/${OPENSEARCH_VERSION}/opensearch-min-${OPENSEARCH_VERSION}-linux-arm64.tar.gz`;
export const OPENSEARCH_SHA512 = "c8e1984351ceae2ae903f45ce4da21c2c4792fbc2c4649156595e190c1f48b0dee7d17561fc7721b8dc7691d5b0ef61c276a02e9972fc5d96e598798f214a3ad";

/** Fixed, because the store saves its own address and refuses the admin on any other. */
export const STORE_PORT = 8089;
export const STORE_URL = `http://localhost:${STORE_PORT}/`;
export const GUEST_HTTP_PORT = 8080;

export const STORE_GUEST = { memoryMiB: 3072, cpus: 4, diskGiB: 20 };
const dataRoot = join(homedir(), ".local/share/magento2-unkernel");
/** The store you use yourself. Its logins are private. */
export const PRIVATE_STORE_DIR = join(dataRoot, "store");
/** The store that goes on a public website. Its logins are published with it, so it is never your own. */
export const PUBLIC_STORE_DIR = join(dataRoot, "public/store");
/** Stores made from your own projects, one directory each, named with --name. */
export const PROJECTS_DIR = join(dataRoot, "projects");
/** Git clones of those projects, made on this computer. */
export const SOURCES_DIR = join(homedir(), ".cache/magento2-unkernel/sources");
/**
 * M2UK_PUBLIC=1 picks the public store, always at its fixed place. M2UK_STORE_DIR picks any other directory,
 * for tests, and never together with M2UK_PUBLIC: then a public disk could be made from some other store.
 */
export function storeDir(): string {
  if (process.env.M2UK_PUBLIC === "1") {
    if (process.env.M2UK_STORE_DIR) throw new Error("M2UK_PUBLIC and M2UK_STORE_DIR cannot be used together");
    return PUBLIC_STORE_DIR;
  }
  return process.env.M2UK_STORE_DIR ?? PRIVATE_STORE_DIR;
}

export const FIXTURES = [
  { sku: "sandbox-duffle", name: "Sandbox Duffle Bag", price: 34 },
  { sku: "sandbox-bottle", name: "Sandbox Water Bottle", price: 12 },
  { sku: "sandbox-watch", name: "Sandbox Field Watch", price: 59 },
];

// Your own Magento project as the store's code: a Git repository, cloned on this computer with your own Git
// login, or a folder on this computer. The guest gets it through a read-only mount and copies it, without
// the parts that are made again (vendor, generated, var, static files) and without any env.php.
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, renameSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join, resolve, sep } from "node:path";
import { SOURCES_DIR } from "./config.ts";

export type Source =
  | { kind: "git"; url: string; ref?: string; subdir?: string }
  | { kind: "path"; path: string; subdir?: string };

/** What the store directory records, so that a later start or an interrupted install uses the same code. */
export interface SourceRecord {
  source: Source; commit?: string; magento: string;
  /** A dump to import, and media, instead of a new database. The crypt key is kept apart, in crypt.key. */
  database?: { file: string; media?: string; allowUpgrade: boolean };
  /** The code is in the guest: from now on the guest has no network. */
  fetched?: boolean;
  installed?: boolean;
}

/** A project ready to copy: the folder to mount, and Composer's logins if the project has them. */
export interface PreparedSource { dir: string; auth?: string; magento: string; commit?: string }

export const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** Looks like a Git URL: a scheme, or scp-style user@host:path. A folder that exists is never one. */
export function isGitUrl(s: string): boolean {
  return /^(https?|ssh|git|file):\/\//.test(s) || /^[\w.-]+@[\w.-]+:/.test(s);
}

/** `--from` value: a Git URL with an optional #ref, or a folder. */
export function parseFrom(from: string, subdir?: string): Source {
  if (subdir !== undefined && (subdir.startsWith("/") || subdir.split("/").includes(".."))) {
    throw new Error("--subdir must be a path inside the project, like magento or src");
  }
  if (isGitUrl(from)) {
    const hash = from.lastIndexOf("#");
    const url = hash > 0 ? from.slice(0, hash) : from;
    const ref = hash > 0 ? from.slice(hash + 1) : undefined;
    if (url.startsWith("-") || (ref !== undefined && !/^[\w./-]+$/.test(ref)) || ref?.startsWith("-")) {
      throw new Error("not a Git URL with a branch, tag or commit after #");
    }
    // A password or token in the URL would be printed and saved. Git's own login (SSH key, credential helper) is used instead.
    if (/^[a-z]+:\/\/[^/@]*:[^/@]*@/i.test(url) || /^[a-z]+:\/\/[^/@]+@/i.test(url) && /^https?:/i.test(url) || url.includes("?")) {
      throw new Error("the Git URL holds a login. Leave it out: Git uses your SSH key or saved credentials");
    }
    return { kind: "git", url, ...(ref ? { ref } : {}), ...(subdir ? { subdir } : {}) };
  }
  const path = resolve(from);
  if (!existsSync(path) || !statSync(path).isDirectory()) throw new Error(`${from} is neither a folder nor a Git URL`);
  return { kind: "path", path: realpathSync(path), ...(subdir ? { subdir } : {}) };
}

/** A name for the project's store, from the repository or folder name. */
export function defaultName(source: Source): string {
  const raw = source.kind === "git" ? source.url.replace(/\/+$/, "").replace(/\.git$/, "").split(/[/:]/).pop()! : basename(source.path);
  const name = raw.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  if (!NAME.test(name)) throw new Error(`cannot make a store name from ${raw}. Give one with --name`);
  return name;
}

export function sameSource(a: Source, b: Source): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Supported: Magento Open Source or Adobe Commerce 2.4.8, which needs PHP 8.4 support, as the guest has. */
export const SUPPORTED = /^2\.4\.8(-p\d+)?$/;

/** The Magento version a composer.lock installs, from the package every edition has. */
export function magentoVersion(lock: string): string {
  const data = JSON.parse(lock) as { packages?: { name: string; version: string }[] };
  const base = data.packages?.find((p) => p.name === "magento/magento2-base" || p.name === "mage-os/magento2-base");
  if (!base) throw new Error("composer.lock installs no magento/magento2-base: this does not look like a Magento project");
  return `${base.name.startsWith("mage-os/") ? "mage-os " : ""}${base.version.replace(/^v/, "")}`;
}

const git = (args: string[], cwd?: string) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }).trim();

/** Clones on this computer, so Git uses your own login and no token goes into the guest. */
function clone(name: string, source: Extract<Source, { kind: "git" }>, log: (s: string) => void, cache: string): { dir: string; commit: string } {
  const dir = join(cache, name);
  mkdirSync(cache, { recursive: true, mode: 0o700 });
  // Cloned next to the last good copy, which is replaced only when this one is complete.
  const fresh = `${dir}.new`;
  rmSync(fresh, { recursive: true, force: true });
  log(`cloning ${source.url}${source.ref ? ` at ${source.ref}` : ""}`);
  try {
    git(["clone", "--quiet", "--filter=blob:none", "--no-checkout", "--", source.url, fresh]);
    // A branch is found as origin/<branch>; a tag or a commit as it is.
    const ref = source.ref ?? "origin/HEAD";
    let target: string;
    try { target = git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], fresh); } catch {
      target = git(["rev-parse", "--verify", "--quiet", `origin/${ref}^{commit}`], fresh);
    }
    git(["-c", "advice.detachedHead=false", "checkout", "--quiet", "--detach", target], fresh);
    rmSync(dir, { recursive: true, force: true });
    renameSync(fresh, dir);
    return { dir, commit: target };
  } catch (e) {
    rmSync(fresh, { recursive: true, force: true });
    const err = e as { stderr?: string; message: string };
    throw new Error(`git could not get ${source.url}${source.ref ? ` at ${source.ref}` : ""}: ${(err.stderr || err.message).trim().slice(-500)}`);
  }
}

/**
 * Gets the project ready on this computer and checks it. `allowVersion` accepts a Magento version that was
 * not tested here.
 */
export function prepareSource(name: string, source: Source, allowVersion: boolean, log: (s: string) => void, cache = SOURCES_DIR): PreparedSource {
  let root: string;
  let commit: string | undefined;
  if (source.kind === "git") ({ dir: root, commit } = clone(name, source, log, cache));
  else root = source.path;
  // Through links too: the folder and its files must be inside the project.
  const realRoot = realpathSync(root);
  const inside = (p: string) => p === realRoot || p.startsWith(realRoot + sep);
  const sub = source.subdir ? join(root, source.subdir) : root;
  if (!existsSync(sub) || !inside(realpathSync(sub))) throw new Error(`${source.subdir} is not a folder in the project`);
  const dir = realpathSync(sub);
  for (const f of ["composer.json", "composer.lock"]) {
    if (!existsSync(join(dir, f))) throw new Error(`the project has no ${f}${source.subdir ? ` in ${source.subdir}` : ""}. If Magento is in a subfolder, give it with --subdir`);
    if (!lstatSync(join(dir, f)).isFile()) throw new Error(`the project's ${f} must be a file, not a link`);
  }
  const magento = magentoVersion(readFileSync(join(dir, "composer.lock"), "utf8"));
  if (!SUPPORTED.test(magento) && !allowVersion) {
    throw new Error(`the project installs Magento ${magento}. Only 2.4.8 is supported, because the guest has PHP 8.4. --allow-untested-version tries anyway`);
  }
  // Composer's logins for repo.magento.com or private packages: the project's own auth.json, else COMPOSER_AUTH.
  const authFile = join(dir, "auth.json");
  if (existsSync(authFile) && !lstatSync(authFile).isFile()) throw new Error("the project's auth.json must be a file, not a link");
  const auth = existsSync(authFile) ? readFileSync(authFile, "utf8") : process.env.COMPOSER_AUTH;
  // A clear error now, rather than Composer's later. Not the parser's message: it can quote the logins.
  if (auth !== undefined) {
    try { JSON.parse(auth); } catch { throw new Error(`${existsSync(authFile) ? "the project's auth.json" : "COMPOSER_AUTH"} is not valid JSON`); }
  }
  return { dir, magento, ...(auth ? { auth } : {}), ...(commit ? { commit } : {}) };
}

export function readRecord(storeDir: string): SourceRecord | undefined {
  const file = join(storeDir, "source.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) as SourceRecord : undefined;
}

/** Written whole or not at all: an interrupted write cannot leave half a file. */
export function writeRecord(storeDir: string, record: SourceRecord): void {
  const tmp = join(storeDir, "source.json.tmp");
  writeFileSync(tmp, JSON.stringify(record, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, join(storeDir, "source.json"));
}

/** Tables whose rows are people's data. A dump for a sandbox should leave them out (n98-magerun2 --strip=@development). */
export const PERSONAL_TABLES = ["customer_entity", "customer_address_entity", "sales_order", "sales_order_address", "quote",
  "quote_address", "newsletter_subscriber", "customer_grid_flat", "sales_order_grid"] as const;

/** The personal-data tables that the dump fills with rows. Reads all of it, gzipped or not. */
export async function personalData(file: string): Promise<string[]> {
  const { createReadStream } = await import("node:fs");
  const { createGunzip } = await import("node:zlib");
  const raw = createReadStream(file);
  let stream: NodeJS.ReadableStream = raw;
  if (file.endsWith(".gz")) {
    const gunzip = createGunzip();
    raw.on("error", (e) => gunzip.destroy(e)); // a read error ends the loop below with it
    stream = raw.pipe(gunzip);
  }
  const found = new Set<string>();
  // A check, not a guarantee: data can also be in other tables, or loaded in other ways.
  const pattern = new RegExp(`INSERT\\s+(?:IGNORE\\s+)?INTO\\s+[\`"]?(${PERSONAL_TABLES.join("|")})[\`"]?[\\s(]`, "gi");
  let tail = "";
  for await (const chunk of stream as AsyncIterable<Buffer>) {
    const text = tail + chunk.toString("latin1");
    for (const m of text.matchAll(pattern)) found.add(m[1]!.toLowerCase());
    tail = text.slice(-64); // a name cut between two chunks
  }
  return [...found].sort();
}

/** The crypt key from a file: the store's own app/etc/env.php, or a file with only the key. */
export function readCryptKey(file: string): string {
  const text = readFileSync(file, "utf8");
  const fromEnv = /'crypt'\s*=>\s*\[\s*'key'\s*=>\s*'([^']+)'/.exec(text);
  const key = (fromEnv ? fromEnv[1]! : text).trim();
  if (!/^[A-Za-z0-9+/=\n]{32,}$/.test(key)) throw new Error(`${file} holds no crypt key that the sandbox can use`);
  return key;
}

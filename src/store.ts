// npm run store: installs the store on first use, starts it and serves it at http://localhost:8089.
//   npm run store                                   the demo store
//   npm run store -- --from <git URL[#ref] | folder> your own Magento project, with a fresh database
//   npm run store -- --project <name>               that project's store again
// Options for --from: --name <name>, --subdir <folder in the project>, --allow-untested-version, and to import
// a database instead of making a new one: --database <dump.sql[.gz]>, --media <folder>, --crypt-key-file <file>,
// --allow-upgrade, --allow-personal-data.
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { Guest } from "./runtime/guest.ts";
import { GUEST_HTTP_PORT, PROJECTS_DIR, STORE_GUEST, STORE_PORT, STORE_URL, storeDir } from "./store/config.ts";
import { loadCredentials, lockStore, provision, type Project } from "./store/provision.ts";
import { startStore, stopStore } from "./store/services.ts";
import {
  defaultName, NAME, parseFrom, personalData, prepareSource, readCryptKey, readRecord, sameSource, writeRecord,
  type PreparedSource, type SourceRecord,
} from "./store/source.ts";

const log = (s: string) => console.log(`[store] ${s}`);
const { values: args } = parseArgs({
  options: {
    from: { type: "string" }, name: { type: "string" }, project: { type: "string" },
    subdir: { type: "string" }, "allow-untested-version": { type: "boolean", default: false },
    database: { type: "string" }, media: { type: "string" }, "crypt-key-file": { type: "string" },
    "allow-upgrade": { type: "boolean", default: false }, "allow-personal-data": { type: "boolean", default: false },
  },
});
const IMPORT_OPTIONS = ["database", "media", "crypt-key-file", "allow-upgrade", "allow-personal-data"] as const;

/** The store's directory, and for a project, how to get its code. Checks everything before a guest boots. */
async function choose(): Promise<{ dir: string; record?: SourceRecord; project?: Project }> {
  // --allow-upgrade may also come later, to finish an import that stopped before setup:upgrade.
  const importing = IMPORT_OPTIONS.filter((o) => args[o] && !(o === "allow-upgrade" && args.project));
  if (importing.length && !args.from) throw new Error(`--${importing[0]} goes with --from, when a project's store is made`);
  if (importing.length && !args.database) throw new Error("--media, --crypt-key-file, --allow-upgrade and --allow-personal-data go with --database");
  if (!args.from && !args.project) {
    if (args.name || args.subdir || args["allow-untested-version"]) throw new Error("--name, --subdir and --allow-untested-version go with --from");
    return { dir: storeDir() };
  }
  if (process.env.M2UK_PUBLIC === "1" || process.env.M2UK_STORE_DIR) {
    throw new Error("a project's store cannot be the public one or use M2UK_STORE_DIR");
  }
  if (args.from && args.project) throw new Error("use --from for a new project, or --project for one you made");
  const wanted = args.from ? parseFrom(args.from, args.subdir) : undefined;
  const name = args.project ?? args.name ?? defaultName(wanted!);
  if (!NAME.test(name)) throw new Error(`a name is lower-case letters, digits and -, at most 40: ${name}`);
  const dir = join(PROJECTS_DIR, name);
  if (!wanted && !existsSync(join(dir, "source.json"))) throw new Error(`there is no project ${name}. Make it with --from`);
  // Locked before anything is read or changed, so two starts of one project cannot mix.
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  process.on("exit", lockStore(dir));
  let record = readRecord(dir);
  if (!record && !wanted) throw new Error(`there is no project ${name}. Make it with --from`);
  if (record && wanted && !sameSource(record.source, wanted)) {
    throw new Error(`the store ${name} was made from another source. Choose another --name, or use --project ${name}`);
  }
  if (!record && existsSync(join(dir, "disk.img"))) throw new Error(`${dir} has a disk but no source.json. Nothing was changed`);
  if (record && importing.length) throw new Error(`the store ${name} is already made. A database is imported only into a new one: choose another --name`);
  const hasDisk = existsSync(join(dir, "disk.img"));
  if (record?.fetched && !hasDisk) throw new Error(`the disk of ${name} is missing. To start over, delete ${dir}`);
  if (args["allow-upgrade"] && args.project) {
    if (!record?.database || record.installed) throw new Error("--allow-upgrade with --project finishes an unfinished import, and there is none");
    record = { ...record, database: { ...record.database, allowUpgrade: true } };
    writeRecord(dir, record);
  }
  let prepared: PreparedSource | undefined;
  const allow = args["allow-untested-version"] || false;
  if (!record) try {
    // A new project: get it and check it now, before anything is made.
    let database: SourceRecord["database"];
    let key: string | undefined;
    if (args.database) {
      const given = realpathSync(args.database);
      if (!/\.sql(\.gz)?$/.test(given) || !statSync(given).isFile()) throw new Error("--database is a .sql or .sql.gz file");
      // A copy of its own, checked and then imported: the guest sees only this folder, and the file cannot change in between.
      const staged = join(dir, "import");
      rmSync(staged, { recursive: true, force: true });
      mkdirSync(staged, { mode: 0o700 });
      const file = join(staged, given.endsWith(".gz") ? "dump.sql.gz" : "dump.sql");
      log(`copying ${given}`);
      copyFileSync(given, file);
      const media = args.media ? realpathSync(args.media) : undefined;
      if (media && !statSync(media).isDirectory()) throw new Error("--media is a folder: the store's pub/media");
      key = args["crypt-key-file"] ? readCryptKey(args["crypt-key-file"]) : undefined;
      log(`checking ${file} for people's data`);
      const personal = await personalData(file);
      if (personal.length && !args["allow-personal-data"]) {
        throw new Error(`the dump has rows in ${personal.join(", ")}: customers, orders or carts. Make it without them, for example with
  n98-magerun2 db:dump --strip=@development, or run again with --allow-personal-data. The store runs with no network either way`);
      }
      database = { file, ...(media ? { media } : {}), allowUpgrade: args["allow-upgrade"] || false };
    }
    prepared = prepareSource(name, wanted!, allow, log);
    record = { source: wanted!, magento: prepared.magento, ...(prepared.commit ? { commit: prepared.commit } : {}), ...(database ? { database } : {}) };
    if (key) writeFileSync(join(dir, "crypt.key"), key, { mode: 0o600, flag: "wx" });
    writeRecord(dir, record);
  } catch (e) {
    cleanUp(dir); // a refused dump's copy, and the key
    throw e;
  }
  const r = record;
  log(`project ${name}: Magento ${r.magento}, from ${r.source.kind === "git" ? `${r.source.url}${r.commit ? ` at ${r.commit.slice(0, 12)}` : ""}` : r.source.path}`);
  // An interrupted install continues from the same commit.
  const source = () => prepared ??= prepareSource(name,
    r.source.kind === "git" && r.commit ? { ...r.source, ref: r.commit } : r.source, true, log);
  const keyFile = join(dir, "crypt.key");
  if (r.installed) cleanUp(dir);
  const database = r.database && !r.installed ? { ...r.database, ...(existsSync(keyFile) ? { cryptKey: readFileSync(keyFile, "utf8") } : {}) } : undefined;
  return { dir, record: r, project: { source, ...(database ? { database } : {}) } };
}

/** After an install: the crypt key is in the store's env.php, and the dump in its database. */
function cleanUp(d: string): void {
  rmSync(join(d, "crypt.key"), { force: true });
  rmSync(join(d, "import"), { recursive: true, force: true });
}

let chosen: Awaited<ReturnType<typeof choose>>;
try {
  chosen = await choose();
} catch (e) {
  console.error(`[store] ${(e as Error).message}`);
  process.exit(1);
}
const dir = chosen.dir;
if (!chosen.record) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  process.on("exit", lockStore(dir));
}

let stopping = false;
let guest: Guest | undefined;
let work: Promise<void> = Promise.resolve();

async function stop(code: number): Promise<void> {
  if (stopping) return;
  stopping = true;
  log("stopping (please wait, so the database is saved)");
  try {
    guest?.closePorts();
    // End whatever is still installing or starting, so it cannot start a service again. A guest that is
    // still booting finishes first.
    guest?.interrupt();
    await work;
    if (guest) {
      await stopStore(guest);
      await guest.shutdown(120_000);
    }
    log("stopped");
  } catch (e) {
    console.error((e as Error).message);
    await guest?.stop();
    code = 1;
  }
  process.exit(code);
}
process.on("SIGINT", () => void stop(0));
process.on("SIGTERM", () => void stop(0));

const check = () => { if (stopping) throw new Error("stopping"); };

async function run(): Promise<void> {
  const credentials = loadCredentials(dir);
  const around = async (name: string, install: () => Promise<void>) => {
    check();
    const t = Date.now();
    log(`installing: ${name}`);
    await install();
    log(`installed: ${name} (${Math.round((Date.now() - t) / 1000)} s)`);
  };
  let record = chosen.record;
  // A project's code is fetched with the network on. Then the guest starts again with no network, before any
  // of the project's code or data runs: nothing in them can reach anything outside.
  if (record && !record.fetched) {
    log("starting the guest, with network, to fetch the project's code");
    const g = await boot(true);
    await provision(g, credentials, around, chosen.project, "code");
    check();
    await stopStore(g);
    retired.add(g);
    await g.shutdown(120_000);
    guest = undefined;
    record = { ...record, fetched: true };
    writeRecord(dir, record);
  }
  log(record ? "starting the guest, with no network" : "starting the guest");
  const g = await boot(!record);
  await provision(g, credentials, around, chosen.project);
  if (record && !record.installed) {
    writeRecord(dir, { ...record, installed: true });
    cleanUp(dir);
  }
  await startStore(g, (s) => { check(); log(s); });
  check();
  await g.forward(STORE_PORT, GUEST_HTTP_PORT);
  log(`store: ${STORE_URL}`);
  log(`admin: ${STORE_URL}admin/ (user, password and two-factor secret: ${join(dir, "credentials.json")})`);
  log("the first pages are slow. Ctrl-C saves everything and stops the store");
}

/** Guests stopped on purpose, between the two starts. */
const retired = new WeakSet<Guest>();
async function boot(network: boolean): Promise<Guest> {
  const g = await Guest.boot({ ...STORE_GUEST, disk: join(dir, "disk.img"), ...(network ? {} : { network: false }) });
  guest = g;
  check();
  void g.vm.exited.then((e) => {
    if (stopping || retired.has(g)) return;
    console.error(`the guest stopped by itself: ${e.kind} ${e.reason}`);
    process.exit(1);
  });
  return g;
}

let failure: Error | undefined;
work = run().catch((e: Error) => { failure = e; });
await work;
if (failure && !stopping) {
  console.error(failure.message);
  await stop(1);
}

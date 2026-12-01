// npm run store: installs the store on first use, starts it and serves it at http://localhost:8089.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { Guest } from "./runtime/guest.ts";
import { GUEST_HTTP_PORT, STORE_GUEST, STORE_PORT, STORE_URL, storeDir } from "./store/config.ts";
import { loadCredentials, lockStore, provision } from "./store/provision.ts";
import { startStore, stopStore } from "./store/services.ts";

const dir = storeDir();
const log = (s: string) => console.log(`[store] ${s}`);
mkdirSync(dir, { recursive: true, mode: 0o700 });
const unlock = lockStore(dir);
process.on("exit", unlock);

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
  log("starting the guest");
  const credentials = loadCredentials(dir);
  const g = await Guest.boot({ ...STORE_GUEST, disk: join(dir, "disk.img") });
  guest = g;
  check();
  void g.vm.exited.then((e) => {
    if (stopping) return;
    console.error(`the guest stopped by itself: ${e.kind} ${e.reason}`);
    process.exit(1);
  });
  await provision(g, credentials, async (name, install) => {
    check();
    const t = Date.now();
    log(`installing: ${name}`);
    await install();
    log(`installed: ${name} (${Math.round((Date.now() - t) / 1000)} s)`);
  });
  await startStore(g, (s) => { check(); log(s); });
  check();
  await g.forward(STORE_PORT, GUEST_HTTP_PORT);
  log(`store: ${STORE_URL}`);
  log(`admin: ${STORE_URL}admin/ (user, password and two-factor secret: ${join(dir, "credentials.json")})`);
  log("the first pages are slow. Ctrl-C saves everything and stops the store");
}

let failure: Error | undefined;
work = run().catch((e: Error) => { failure = e; });
await work;
if (failure && !stopping) {
  console.error(failure.message);
  await stop(1);
}

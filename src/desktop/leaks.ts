// Checks a public disk for what must never be on it: the logins of your own store, and your user name and home
// directory. The public store is a separate install, so none of these should be there; this proves it for the
// exact bytes that get published.
import { createReadStream, existsSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { PRIVATE_STORE_DIR } from "../store/config.ts";
import { loadCredentials } from "../store/provision.ts";

/** What to look for. Values of your own store only if you have one. */
export function privateNeedles(): { label: string; value: Buffer }[] {
  const out = [
    { label: "your home directory", value: Buffer.from(homedir()) },
    { label: "your user name", value: Buffer.from(userInfo().username) },
  ];
  if (existsSync(join(PRIVATE_STORE_DIR, "credentials.json"))) {
    const c = loadCredentials(PRIVATE_STORE_DIR);
    for (const k of ["adminPassword", "totpSecret", "dbPassword"] as const) out.push({ label: `your store's ${k}`, value: Buffer.from(c[k]) });
  }
  // Too short to search for without false alarms, or names and paths the guest has itself.
  const guest = new Set(["root", "user", "debian", "www-data", "mysql", "nginx", "/root", "/home/user"]);
  return out.filter((n) => n.value.length >= 4 && !guest.has(n.value.toString()));
}

/** The labels of the needles found in the file. Reads it once, in chunks that overlap by the longest needle. */
export async function findLeaks(file: string, needles = privateNeedles()): Promise<string[]> {
  const found = new Set<string>();
  const keep = Math.max(...needles.map((n) => n.value.length)) - 1;
  let tail = Buffer.alloc(0);
  for await (const chunk of createReadStream(file, { highWaterMark: 16 * 2 ** 20 })) {
    const window = Buffer.concat([tail, chunk as Buffer]);
    for (const n of needles) if (!found.has(n.label) && window.includes(n.value)) found.add(n.label);
    tail = window.subarray(Math.max(0, window.length - keep));
  }
  return [...found];
}

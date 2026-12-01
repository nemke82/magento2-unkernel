// node probes/run.ts ID...   (or "all"). Each probe runs in its own process, so peak RSS is per probe.
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { runProbe, type Probe } from "../src/compat/probe.ts";

const dir = import.meta.dirname;
const ids = readdirSync(dir).filter((f) => /^[a-d]\d-.*\.ts$/.test(f)).map((f) => f.slice(0, -3)).sort();
const args = process.argv.slice(2);

if (args.length === 0) {
  console.log(`usage: npm run probe -- all | ID...\n\n${ids.map((i) => `  ${i}`).join("\n")}`);
  process.exit(2);
}
const wanted = args.includes("all") ? ids : args.map((a) => {
  const id = ids.find((i) => i === a || i.startsWith(`${a}-`));
  if (!id) { console.error(`unknown probe: ${a}`); process.exit(2); }
  return id;
});

if (wanted.length > 1) {
  const failed = wanted.filter((id) => spawnSync(process.execPath, [join(dir, "run.ts"), id], { stdio: "inherit" }).status !== 0);
  console.log(failed.length ? `\nfailed: ${failed.join(", ")}` : `\nall ${wanted.length} probes passed`);
  process.exit(failed.length ? 1 : 0);
}
const { default: probe } = (await import(join(dir, `${wanted[0]}.ts`))) as { default: Probe };
const { status } = await runProbe(probe);
process.exit(status === "pass" ? 0 : 1);

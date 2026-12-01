// A probe boots its own guest, checks one capability, and writes what happened to docs/evidence/<id>.json.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, cpus, homedir, release, totalmem } from "node:os";
import { join } from "node:path";
import { Guest, type GuestOptions } from "../runtime/guest.ts";

export interface Step { name: string; status: "pass" | "fail" | "skipped"; ms: number; detail: string }

export interface Evidence {
  id: string;
  title: string;
  status: "pass" | "fail";
  ranAt: string;
  sdk: string;
  guest: Pick<GuestOptions, "distro" | "memoryMiB" | "cpus" | "diskGiB">;
  memory64: boolean | null;
  host: { os: string; arch: string; cpu: string; threads: number; memoryMiB: number; node: string };
  hostPeakRssMiB: number;
  steps: Step[];
}

export interface Context {
  /** Scratch directory on the host, removed after the probe. */
  dir: string;
  boot(extra?: GuestOptions): Promise<Guest>;
  /** Runs one check. The returned text is its evidence. A throw fails the probe. */
  step(name: string, fn: () => Promise<string>): Promise<void>;
  /** These values never reach the evidence or the terminal. */
  hide(...secrets: string[]): void;
  /** Records something that was not tested. A skip is never a pass. */
  skip(name: string, why: string): void;
}

export interface Probe {
  id: string;
  title: string;
  guest: GuestOptions;
  run(ctx: Context): Promise<void>;
}

export function assert(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

const root = join(import.meta.dirname, "../..");
export const evidenceDir = join(root, "docs/evidence");

/** fetch() with a deadline, so a hung service fails its probe. */
export const get = (url: string) => fetch(url, { signal: AbortSignal.timeout(30_000) });

export async function runProbe(probe: Probe): Promise<Evidence> {
  const steps: Step[] = [];
  const guests: Guest[] = [];
  // Not in /tmp, which is often in memory: a disk image there would use the RAM the guest needs.
  const scratch = join(process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "magento2-unkernel");
  mkdirSync(scratch, { recursive: true });
  const dir = mkdtempSync(join(scratch, "probe-"));
  let memory64: boolean | null = null;
  /** Evidence is published, so host paths are replaced before they are saved. */
  const secrets: string[] = [];
  const redact = (s: string) => secrets.reduce((t, x) => t.replaceAll(x, "<secret>"), s).replaceAll(dir, "<tmp>").replaceAll(root, "<repo>")
    .replaceAll(scratch, "<cache>").replaceAll(homedir(), "<home>");
  const ctx: Context = {
    dir,
    async boot(extra = {}) {
      const g = await Guest.boot({ ...probe.guest, ...extra });
      guests.push(g);
      memory64 = (g.vm as { memory64?: boolean }).memory64 ?? null;
      return g;
    },
    async step(name, fn) {
      const t = performance.now();
      const done = (status: Step["status"], detail: string) => {
        steps.push({ name, status, ms: Math.round(performance.now() - t), detail: redact(detail).trim().slice(-1500) });
        console.log(`  ${status.padEnd(7)} ${name} (${steps.at(-1)!.ms} ms)`);
      };
      try {
        done("pass", await fn());
      } catch (e) {
        done("fail", (e as Error).message);
        throw e;
      }
    },
    hide(...values) { secrets.push(...values); },
    skip(name, why) {
      steps.push({ name, status: "skipped", ms: 0, detail: why });
      console.log(`  skipped ${name}: ${why}`);
    },
  };

  console.log(`${probe.id}: ${probe.title}`);
  try {
    await probe.run(ctx);
  } catch (e) {
    // A throw outside step() (a failed boot, say) must not look like a pass.
    if (!steps.some((s) => s.status === "fail")) {
      steps.push({ name: "harness", status: "fail", ms: 0, detail: redact((e as Error).message) });
    }
    console.error(redact((e as Error).message));
  } finally {
    // A cleanup error is a failed result, never a reason to leave an older pass on disk.
    for (const clean of [...guests.map((g) => () => g.stop()), async () => rmSync(dir, { recursive: true, force: true })]) {
      try {
        await clean();
      } catch (e) {
        steps.push({ name: "cleanup", status: "fail", ms: 0, detail: redact((e as Error).message) });
      }
    }
  }

  const failed = steps.some((s) => s.status === "fail");
  const passed = steps.some((s) => s.status === "pass");
  const { distro = "debian", memoryMiB = 1024, cpus: guestCpus = 1, diskGiB } = probe.guest;
  const evidence: Evidence = {
    id: probe.id,
    title: probe.title,
    status: passed && !failed ? "pass" : "fail",
    ranAt: new Date().toISOString(),
    sdk: JSON.parse(readFileSync(join(root, "package.json"), "utf8")).dependencies.unkernel,
    guest: { distro, memoryMiB, cpus: guestCpus, ...(diskGiB ? { diskGiB } : {}) },
    memory64,
    host: {
      os: `${process.platform} ${release()}`, arch: process.arch, cpu: cpus()[0]?.model ?? "unknown",
      threads: availableParallelism(), memoryMiB: Math.round(totalmem() / 1024 ** 2), node: process.version,
    },
    hostPeakRssMiB: Math.round(process.resourceUsage().maxRSS / 1024),
    steps,
  };
  mkdirSync(evidenceDir, { recursive: true });
  writeFileSync(join(evidenceDir, `${probe.id}.json`), JSON.stringify(evidence, null, 2) + "\n");
  return evidence;
}

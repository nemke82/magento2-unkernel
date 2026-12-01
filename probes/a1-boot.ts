import { assert, type Probe } from "../src/compat/probe.ts";

export default {
  id: "a1-boot",
  title: "Boot Debian, run a program, power off cleanly",
  guest: { memoryMiB: 512, network: false },
  async run({ boot, step }) {
    let g!: Awaited<ReturnType<typeof boot>>;
    await step("boot", async () => { g = await boot(); return "kernel started"; });
    await step("exec", () => g.sh(". /etc/os-release; echo \"$PRETTY_NAME\"; uname -srm; nproc; grep MemTotal /proc/meminfo"));
    await step("exit codes reach the host", async () => {
      const r = await g.try("echo out; echo err >&2; exit 7");
      assert(r.exitCode === 7 && r.stdout === "out\n" && r.stderr === "err\n", JSON.stringify(r));
      return "exit 7, stdout and stderr separate";
    });
    await step("guest clock matches the host (±5 s)", async () => {
      const skew = Math.abs(Number(await g.sh("date +%s")) - Date.now() / 1000);
      assert(skew < 5, `skew ${skew.toFixed(1)} s`);
      return `skew ${skew.toFixed(1)} s`;
    });
    await step("clean power-off", async () => {
      await g.shutdown();
      return "guest powered off by itself";
    });
  },
} satisfies Probe;

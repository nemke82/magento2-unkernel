import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { nodeFs } from "unkernel/node";
import { assert, type Probe } from "../src/compat/probe.ts";

export default {
  id: "a5-mounts",
  title: "Host directories mounted in the guest, read-write and read-only",
  guest: { memoryMiB: 512, network: false },
  async run({ dir, boot, step }) {
    const work = join(dir, "work");
    mkdirSync(work);
    writeFileSync(join(work, "from-host"), "host\n");
    const g = await boot();
    await step("read-write mount, both directions", async () => {
      const m = await g.vm.mount("/mnt/rw", nodeFs(work));
      assert((await g.sh("cat /mnt/rw/from-host")) === "host", "guest could not read the host's file");
      await g.sh("su user -c 'echo guest > /mnt/rw/from-guest'");
      assert(readFileSync(join(work, "from-guest"), "utf8") === "guest\n", "host did not see the guest's file");
      await m.unmount();
      return "ok";
    });
    await step("read-only mount refuses writes", async () => {
      await g.vm.mount("/mnt/ro", nodeFs(work), { readOnly: true });
      const r = await g.try("echo x > /mnt/ro/nope");
      assert((await g.sh("cat /mnt/ro/from-host")) === "host", "the mount is not there");
      assert(r.exitCode !== 0 && /read-only file system/i.test(r.stderr), `exit ${r.exitCode}: ${r.stderr}`);
      return r.stderr;
    });
  },
} satisfies Probe;

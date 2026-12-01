import { join } from "node:path";
import { assert, type Probe } from "../src/compat/probe.ts";

export default {
  id: "a4-persistence",
  title: "A file written to the root file system survives a reboot",
  guest: { memoryMiB: 512, diskGiB: 8, network: false },
  async run({ dir, boot, step }) {
    const disk = join(dir, "disk.img");
    let sum = "";
    let g = await boot({ disk });
    await step("disk grows to the requested size", async () => {
      const gib = Number(await g.sh("df -BM --output=size / | tail -1 | tr -dc 0-9")) / 1024;
      assert(gib > 7, `${gib.toFixed(1)} GiB`);
      return `${gib.toFixed(1)} GiB usable`;
    });
    await step("write 64 MiB, power off", async () => {
      sum = await g.sh("head -c 67108864 /dev/urandom > /srv/blob; sha256sum < /srv/blob");
      await g.shutdown();
      return sum;
    });
    await step("same checksum after a cold boot", async () => {
      g = await boot({ disk });
      const again = await g.sh("sha256sum < /srv/blob");
      assert(again === sum, again);
      return again;
    });
  },
} satisfies Probe;

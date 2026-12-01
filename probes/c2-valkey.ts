import { join } from "node:path";
import { assert, type Probe } from "../src/compat/probe.ts";

const START = `mkdir -p /srv/valkey
  valkey-server --bind 127.0.0.1 --daemonize yes --dir /srv/valkey --appendonly yes --maxmemory 64mb --maxmemory-policy allkeys-lru >/dev/null
  for i in $(seq 30); do [ "$(valkey-cli ping 2>/dev/null)" = PONG ] && exit 0; sleep 1; done; exit 1`;

export default {
  id: "c2-valkey",
  title: "Valkey (guest package): commands, expiry, append-only file, reboot",
  guest: { memoryMiB: 512, diskGiB: 4 },
  async run({ dir, boot, step }) {
    const disk = join(dir, "disk.img");
    let g = await boot({ disk });
    await step("install", async () => {
      await g.install(["valkey-server", "valkey-tools"], ["valkey-server"]);
      return g.sh("valkey-server --version");
    });
    await step("start", () => g.sh(START));
    await step("SET, GET, Lua and expiry", async () => {
      const out = await g.sh(`valkey-cli set k v >/dev/null; valkey-cli get k
        valkey-cli eval 'return redis.call("INCRBY", KEYS[1], 41) + 1' 1 n
        valkey-cli set e 1 EX 5; valkey-cli exists e; sleep 6; valkey-cli exists e`);
      assert(out === "v\n42\nOK\n1\n0", out);
      return out.replaceAll("\n", " ");
    });
    await step("key survives a guest reboot", async () => {
      await g.sh("valkey-cli shutdown; while pgrep -x valkey-server >/dev/null; do sleep 1; done");
      await g.shutdown();
      g = await boot({ disk });
      await g.sh(START);
      const out = await g.sh("valkey-cli get k");
      assert(out === "v", out);
      return out;
    });
  },
} satisfies Probe;

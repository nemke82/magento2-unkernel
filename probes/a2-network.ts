import { assert, type Probe } from "../src/compat/probe.ts";

export default {
  id: "a2-network",
  title: "DNS, HTTPS and apt from the guest",
  guest: { memoryMiB: 512 },
  async run({ boot, step }) {
    const g = await boot();
    await step("dns", () => g.sh("getent hosts deb.debian.org"));
    await step("https", async () => {
      const code = await g.sh("curl -fsSI -o /dev/null -w '%{http_code}' --max-time 30 https://repo.packagist.org/packages.json");
      assert(code === "200", code);
      return code;
    });
    await step("apt-get update", async () => {
      await g.sh("apt-get update -qq --error-on=any", 300_000);
      const wanted = ["nginx", "php8.4-fpm", "mariadb-server", "valkey-server"];
      const policy = await g.sh(`apt-cache policy ${wanted.join(" ")}`);
      const found = [...policy.matchAll(/^(\S+):\n.*\n\s+Candidate: (?!\(none\))(\S+)/gm)].map((m) => `${m[1]} ${m[2]}`);
      assert(found.length === wanted.length, policy);
      return found.join(", ");
    });
  },
} satisfies Probe;

import { join } from "node:path";
import { assert, get, type Probe } from "../src/compat/probe.ts";

// The multi-arch index of busybox:1.37, pinned by digest.
const IMAGE = "busybox@sha256:a7dbc319b1438115a207e11930dc4bb3e643dcb3ec0bdd694bb36cd8fad289ec";

export default {
  id: "b1-docker",
  title: "Docker Engine in the guest: run, publish, network, volume, reboot",
  guest: { memoryMiB: 1536, diskGiB: 10 },
  async run({ dir, boot, step, skip }) {
    const disk = join(dir, "disk.img");
    let g = await boot({ disk });
    // Upstream's shim (/usr/local/bin/docker) installs and configures Docker on first use.
    await step("install and start dockerd", () => g.sh("docker version --format 'server {{.Server.Version}} {{.Server.Arch}}'", 1_200_000));
    await step("docker info", async () => {
      const info = await g.sh("docker info --format 'driver={{.Driver}} runtime={{.DefaultRuntime}} cgroup={{.CgroupVersion}} memlimit={{.MemoryLimit}}'; uname -r");
      assert(info.includes("driver=overlay2"), info);
      return info;
    });
    await step("pull and run a pinned arm64 image", async () => {
      const out = await g.sh(`docker run --rm ${IMAGE} uname -m`, 300_000);
      assert(out.endsWith("aarch64"), out);
      return out;
    });
    await step("container exit code", async () => {
      const r = await g.try(`docker run --rm ${IMAGE} sh -c 'exit 42'`);
      assert(r.exitCode === 42, `exit ${r.exitCode}`);
      return "42";
    });
    let port = 0;
    await step("published port reachable from the host", async () => {
      await g.sh(`docker volume create data
        docker network create app
        docker run -d --name web --network app -p 127.0.0.1:8081:80 -v data:/www ${IMAGE} sh -c 'echo persisted > /www/index.html; exec httpd -f -p 80 -h /www'`);
      port = await g.forward(0, 8081);
      const r = await get(`http://127.0.0.1:${port}/`);
      const body = await r.text();
      assert(r.status === 200 && body === "persisted\n", `${r.status} ${body}`);
      return `${r.status} ${body}`;
    });
    await step("container DNS on a user-defined network", async () => {
      const out = await g.sh(`docker run --rm --network app ${IMAGE} wget -T 20 -qO- http://web/`);
      assert(out === "persisted", out);
      return out;
    });
    await step("another network cannot reach the container over HTTP", async () => {
      const ip = await g.sh("docker inspect -f '{{(index .NetworkSettings.Networks \"app\").IPAddress}}' web");
      assert(/^\d+(\.\d+){3}$/.test(ip), `no address: ${ip}`);
      // The same address must answer from its own network, or the check below proves nothing.
      const same = await g.sh(`docker run --rm --network app ${IMAGE} wget -T 20 -qO- http://${ip}/`);
      assert(same === "persisted", same);
      await g.sh("docker network create other");
      const r = await g.try(`docker run --rm --network other ${IMAGE} wget -T 5 -qO- http://${ip}/`);
      assert(r.exitCode === 1 && /timed out|can't connect|unreachable/i.test(r.stderr), `exit ${r.exitCode}: ${r.stdout}${r.stderr}`);
      return `exit ${r.exitCode}: ${r.stderr}`;
    });
    await step("logs, stop and start", async () => {
      await g.sh("docker logs web; docker stop -t 2 web; docker start web");
      await g.sh("sleep 2");
      const r = await get(`http://127.0.0.1:${port}/`);
      assert(r.status === 200 && (await r.text()) === "persisted\n", `${r.status} after restart`);
      return g.sh("docker ps --filter name=web --format '{{.Names}} {{.Status}}'");
    });
    await step("volume survives a guest reboot", async () => {
      await g.sh("docker stop -t 2 web");
      await g.shutdown();
      g = await boot({ disk });
      const out = await g.sh(`docker run --rm -v data:/www ${IMAGE} cat /www/index.html`, 300_000);
      assert(out === "persisted", out);
      return out;
    });
    skip("memory limits", "upstream documents them as unavailable on the single-CPU kernel");
    skip("Docker Compose", "not in upstream's Debian image and not tested yet");
  },
} satisfies Probe;

import { join } from "node:path";
import { assert, type Probe } from "../src/compat/probe.ts";
import { OPENSEARCH_SHA512 as SHA512, OPENSEARCH_URL as URL } from "../src/store/config.ts";

const START = `sysctl -qw vm.max_map_count=262144
  su user -s /bin/sh -c 'cd /opt/opensearch && OPENSEARCH_JAVA_OPTS="-Xms512m -Xmx512m" nohup bin/opensearch >/opt/opensearch/logs/stdout.log 2>&1 &'
  for i in $(seq 300); do curl -fs --max-time 5 "http://127.0.0.1:9200/_cluster/health?wait_for_status=yellow&timeout=4s" && exit 0; sleep 2; done
  tail -40 /opt/opensearch/logs/stdout.log >&2; exit 1`;
const CURL = `curl -fsS --max-time 60 -H 'Content-Type: application/json'`;

export default {
  id: "c3-opensearch",
  title: "OpenSearch (arm64 tarball, bundled JDK): index, search, reboot",
  guest: { memoryMiB: 2048, diskGiB: 8 },
  async run({ dir, boot, step }) {
    const disk = join(dir, "disk.img");
    let g = await boot({ disk });
    const start = async () => {
      const health = JSON.parse(await g.sh(START, 1_800_000)) as { status: string; timed_out: boolean };
      assert(!health.timed_out && ["yellow", "green"].includes(health.status), JSON.stringify(health));
      return JSON.stringify(health);
    };
    await step("download, verify, unpack", () => g.sh(`cd /srv
      curl -fsSL -o os.tgz ${URL}
      echo "${SHA512}  os.tgz" | sha512sum -c --quiet
      mkdir -p /opt/opensearch && tar -xzf os.tgz -C /opt/opensearch --strip-components=1 && rm os.tgz
      printf 'discovery.type: single-node\nnetwork.host: 127.0.0.1\n' >> /opt/opensearch/config/opensearch.yml
      chown -R user:user /opt/opensearch; du -sh /opt/opensearch`, 1_200_000));
    await step("java -version", () => g.sh("/opt/opensearch/jdk/bin/java -version 2>&1", 300_000));
    await step("start, cluster health yellow or better", start);
    await step("index a document, refresh, search for it", async () => {
      const out = await g.sh(`${CURL} -XPUT 127.0.0.1:9200/probe -d '{"settings":{"number_of_replicas":0}}' >/dev/null
        ${CURL} -XPOST '127.0.0.1:9200/probe/_doc?refresh=true' -d '{"name":"Joust Duffle Bag"}' >/dev/null
        ${CURL} '127.0.0.1:9200/probe/_search?q=name:duffle&filter_path=hits.total.value,hits.hits._source'`, 300_000);
      assert(out.includes('"value":1') && out.includes("Joust"), out);
      return out;
    });
    await step("memory in use", () => g.sh("free -m | sed -n 2p"));
    await step("document survives a guest reboot", async () => {
      await g.sh("pkill -TERM -x java; while pgrep -x java >/dev/null; do sleep 1; done", 120_000);
      await g.shutdown();
      g = await boot({ disk });
      await start();
      const out = await g.sh(`${CURL} '127.0.0.1:9200/probe/_search?q=name:duffle&filter_path=hits.total.value'`);
      assert(out.includes('"value":1'), out);
      return out;
    });
  },
} satisfies Probe;

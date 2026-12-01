// Starts and stops the store's services in the guest. Starting twice is harmless.
import type { Guest } from "../runtime/guest.ts";

/** Parts of OpenSearch that the store does not use. It needs lang-painless, to sort search results. */
const UNUSED_MODULES = ["aggs-matrix-stats", "cache-common", "geo", "ingest-common", "ingest-geoip", "ingest-user-agent",
  "lang-expression", "lang-mustache", "opensearch-dashboards", "parent-join", "percolator", "rank-eval", "repository-url",
  "search-pipeline-common", "systemd"];

/** The options bin/opensearch would use, except for the first line. */
const JAVA_OPTIONS = [
  "-Xshare:auto -Xms512m -Xmx512m -Xss1m -XX:+UseSerialGC -XX:TieredStopAtLevel=1 -XX:-UsePerfData",
  "-XX:-OmitStackTraceInFastThrow -XX:MaxDirectMemorySize=268435456 -Djava.awt.headless=true -Dfile.encoding=UTF-8",
  "-Djna.nosys=true -Dio.netty.noUnsafe=true -Dio.netty.noKeySetOptimization=true",
  "-Dio.netty.recycler.maxCapacityPerThread=0 -Dio.netty.allocator.numDirectArenas=0",
  "-Dlog4j.shutdownHookEnabled=false -Dlog4j2.disable.jmx=true -Djava.security.manager=allow",
  "-Djava.locale.providers=SPI,COMPAT -Dopensearch.networkaddress.cache.ttl=60",
  "-Dopensearch.networkaddress.cache.negative.ttl=10 -Djava.io.tmpdir=/opt/opensearch/tmp",
  "-Djava.util.concurrent.ForkJoinPool.common.threadFactory=org.opensearch.secure_sm.SecuredForkJoinWorkerThreadFactory",
  "-Dopensearch.path.home=/opt/opensearch -Dopensearch.path.conf=/opt/opensearch/config",
  "-Dopensearch.distribution.type=tar -Dopensearch.bundled_jdk=true",
].join(" ");

/**
 * Starts OpenSearch without waiting for it. Its start is the slowest part of the store's, so this:
 * - runs Java directly, because bin/opensearch first runs other Java programs to work out the options
 * - compiles less and collects garbage more simply, because compiling costs more on an emulated CPU than it saves
 * - keeps the loaded classes in an archive (Java's AppCDS). A start without one makes it when OpenSearch stops,
 *   and STOP puts it in place. An unfinished one is never used.
 */
const LAUNCH_OPENSEARCH = `sysctl -qw vm.max_map_count=262144
    if ! pgrep -x java >/dev/null; then
      cd /opt/opensearch
      for m in ${UNUSED_MODULES.join(" ")}; do rm -rf "modules/$m"; done
      install -d -o user -g user tmp logs
      rm -f app.jsa.new
      if [ -s app.jsa ]; then cds=-XX:SharedArchiveFile=/opt/opensearch/app.jsa; else cds=-XX:ArchiveClassesAtExit=/opt/opensearch/app.jsa.new; fi
      su user -s /bin/sh -c "cd /opt/opensearch && OPENSEARCH_HOME=/opt/opensearch nohup jdk/bin/java $cds ${JAVA_OPTIONS} -cp '/opt/opensearch/lib/*' org.opensearch.bootstrap.OpenSearch >logs/stdout.log 2>&1 </dev/null &"
    fi`;

const WAIT_OPENSEARCH = `for i in $(seq 450); do
      h=$(curl -fs --max-time 5 "http://127.0.0.1:9200/_cluster/health?wait_for_status=yellow&timeout=3s") &&
        case "$h" in *'"timed_out":true'*) ;; *'"status":"green"'*|*'"status":"yellow"'*) exit 0 ;; esac
      [ $i -lt 30 ] || pgrep -x java >/dev/null || break
      sleep 2
    done
    tail -40 /opt/opensearch/logs/stdout.log >&2; exit 1`;

const START = {
  mariadb: `mkdir -p /run/mysqld && chown mysql:mysql /run/mysqld
    pgrep -x mariadbd >/dev/null || { nohup mariadbd --user=mysql --bind-address=127.0.0.1 --innodb-buffer-pool-size=256M --log-bin-trust-function-creators=1 >/var/log/m2uk/mariadb.log 2>&1 & }
    for i in $(seq 120); do mariadb-admin ping --silent 2>/dev/null && exit 0; sleep 1; done
    tail -20 /var/log/m2uk/mariadb.log >&2; exit 1`,
  valkey: `mkdir -p /srv/valkey
    [ "$(valkey-cli ping 2>/dev/null)" = PONG ] || valkey-server --bind 127.0.0.1 --daemonize yes --dir /srv/valkey --appendonly yes --maxmemory 128mb --maxmemory-policy volatile-lru >/dev/null
    for i in $(seq 60); do [ "$(valkey-cli ping 2>/dev/null)" = PONG ] && exit 0; sleep 1; done; exit 1`,
  opensearch: `${LAUNCH_OPENSEARCH}
    ${WAIT_OPENSEARCH}`,
  web: `mkdir -p /run/php
    pgrep -x php-fpm8.4 >/dev/null || php-fpm8.4 --daemonize
    pgrep -x nginx >/dev/null || nginx`,
} as const;

export type Service = keyof typeof START;

export async function startService(g: Guest, name: Service): Promise<void> {
  await g.sh(`mkdir -p /var/log/m2uk\n${START[name]}`, 3_600_000);
}

/** OpenSearch takes minutes, so it starts while other work goes on. startService() waits for it. */
export async function launchOpensearch(g: Guest): Promise<void> {
  await g.sh(LAUNCH_OPENSEARCH);
}

/** OpenSearch starts first, in the background, and is waited for last. */
export async function startStore(g: Guest, log: (s: string) => void = () => {}): Promise<void> {
  log("starting opensearch in the background");
  await launchOpensearch(g);
  for (const s of ["mariadb", "valkey", "web"] as const) {
    log(`starting ${s}`);
    await startService(g, s);
  }
  log("waiting for opensearch (a few minutes)");
  await startService(g, "opensearch");
}

const STOP = `set +e
    gone() { for i in $(seq $2); do pgrep -x "$1" >/dev/null || return 0; sleep 1; done; return 1; }
    for p in nginx php-fpm8.4; do
      pkill -QUIT -x $p; gone $p 60 || { pkill -TERM -x $p; gone $p 20; } || { echo "killing $p"; pkill -KILL -x $p; gone $p 10; } ||
        { echo "$p did not stop" >&2; exit 1; }
    done
    for p in php php8.4; do
      pkill -TERM -x $p; gone $p 20 || { echo "killing $p"; pkill -KILL -x $p; gone $p 10; } ||
        { echo "$p did not stop" >&2; exit 1; }
    done
    pkill -TERM -x java
    [ "$(valkey-cli ping 2>/dev/null)" = PONG ] && valkey-cli shutdown
    mariadb-admin ping --silent 2>/dev/null && mariadb-admin shutdown
    for p in java valkey-server mariadbd; do
      gone $p 300 || { echo "$p did not stop" >&2; exit 1; }
    done
    if [ -s /opt/opensearch/app.jsa.new ]; then mv /opt/opensearch/app.jsa.new /opt/opensearch/app.jsa; fi`;

/**
 * Stops the services so that their data is complete on disk. The web servers finish their requests first,
 * then anything still running the store's PHP goes, and only then what they depend on. The caller then
 * shuts the guest down.
 */
export async function stopStore(g: Guest): Promise<void> {
  await g.sh(STOP, 1_200_000);
}

/** The same commands as a script for the guest, for when no host is there to run them. */
export function guestScript(): string {
  const steps: [string, string][] = [
    ["starting opensearch in the background", LAUNCH_OPENSEARCH], ["starting mariadb", START.mariadb],
    ["starting valkey", START.valkey], ["starting web", START.web],
    ["waiting for opensearch (a few minutes)", WAIT_OPENSEARCH],
  ];
  // Each one runs in its own shell, because they end with "exit" and need set -e to work.
  const start = steps.map(([name, script]) =>
    `echo "${name}"\nsh -e <<'M2UK' || { echo "failed: ${name}" >&2; exit 1; }\n${script}\nM2UK`).join("\n");
  return `#!/bin/sh
# Generated by magento2-unkernel. Starts and stops the store's services.
mkdir -p /var/log/m2uk
# One at a time. /run is empty after a boot. Not flock, because the services would inherit its lock.
mkdir /run/m2uk-store.lock 2>/dev/null || { echo "the store is already being started or stopped" >&2; exit 1; }
trap 'rmdir /run/m2uk-store.lock' EXIT
trap 'exit 1' HUP INT TERM
case "$1" in
start)
${start}
echo "The store is ready. Open Storefront or Store admin."
;;
stop)
(
${STOP}
) || exit 1
sync || { echo "the data could not be saved" >&2; exit 1; }
echo "The store is stopped."
;;
*) echo "usage: m2uk-store start|stop" >&2; exit 2 ;;
esac
`;
}

// Installs the store in stages. A finished stage leaves a marker on the guest's disk, so an interrupted
// install continues with the stage it was in.
import { randomBytes } from "node:crypto";
import { closeSync, constants, existsSync, fstatSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Guest } from "../runtime/guest.ts";
import { FIXTURES, GUEST_HTTP_PORT, OPENSEARCH_SHA512, OPENSEARCH_URL, STORE_PACKAGE, STORE_PORT, STORE_REPOSITORY, STORE_URL, STORE_VERSION } from "./config.ts";
import { launchOpensearch, startService } from "./services.ts";
import { base32 } from "./totp.ts";

export interface Credentials { adminUser: string; adminPassword: string; totpSecret: string; dbPassword: string }

/** Generated once, kept on the host, readable only by the owner. */
export function loadCredentials(dir: string): Credentials {
  const file = join(dir, "credentials.json");
  if (!existsSync(file)) {
    if (existsSync(join(dir, "disk.img"))) throw new Error(`${file} is missing, but there is a store that uses it`);
    const created: Credentials = {
      adminUser: "admin",
      adminPassword: `A1${randomBytes(12).toString("hex")}`, // the store wants letters and digits
      totpSecret: base32(randomBytes(20)),
      dbPassword: randomBytes(16).toString("hex"),
    };
    writeFileSync(file, JSON.stringify(created, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  }
  // Not through a link, and checked on the opened file, so it cannot be swapped in between.
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  let text: string;
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0) {
      throw new Error(`${file} must be a regular file of yours that only you can read (mode 600)`);
    }
    text = readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
  const c = JSON.parse(text) as Credentials;
  // These go into shell and SQL text, so only the formats made above are accepted.
  const ok = c.adminUser === "admin" && /^A1[0-9a-f]{24}$/.test(c.adminPassword)
    && /^[A-Z2-7]{32}$/.test(c.totpSecret) && /^[0-9a-f]{32}$/.test(c.dbPassword);
  if (!ok) throw new Error(`${file} was changed: expected the generated values`);
  return c;
}

/**
 * Opening one disk image twice would corrupt it. A lock left by a crash is not removed automatically: two
 * processes that both found it stale could both go on. Returns the unlock function.
 */
export function lockStore(dir: string): () => void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lock = join(dir, "lock");
  try {
    writeFileSync(lock, String(process.pid), { flag: "wx" });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    throw new Error(`the store is locked by process ${readFileSync(lock, "utf8")}. If that process is gone, for example after a crash, delete ${lock}`);
  }
  let held = true;
  return () => {
    if (held) rmSync(lock, { force: true });
    held = false;
  };
}

const PHP = ["fpm", "cli", "bcmath", "curl", "gd", "intl", "mbstring", "mysql", "soap", "xml", "zip"];
/** Runs as www-data from a directory it can enter, or PHP cannot start child processes. */
export const asWeb = (command: string) => `su www-data -s /bin/sh -c 'cd /srv/store && ${command}'`;
/** PHP that keeps its compiled code on disk. Otherwise every command compiles thousands of files again. */
export const PHP_CLI = "php -d opcache.enable_cli=1 -d opcache.file_cache=/var/cache/m2uk-php -d opcache.file_cache_only=1 -d opcache.max_accelerated_files=60000";
/** The same for PHP-FPM, so that it does not compile everything again after each start of the store. */
export const FPM_FILE_CACHE = "opcache.file_cache=/var/cache/m2uk-php";
export const magento = (args: string) => asWeb(`${PHP_CLI} bin/magento --no-ansi --no-interaction ${args}`);

interface Stage { name: string; run(g: Guest, c: Credentials): Promise<void> }

const STAGES: Stage[] = [
  {
    // OpenSearch needs none of the packages, so both are installed at once.
    name: "packages",
    async run(g) {
      const results = await Promise.allSettled([
        g.install(["nginx", "composer", "unzip", "mariadb-server", "valkey-server", "valkey-tools", ...PHP.map((x) => `php8.4-${x}`)],
          ["nginx", "php8.4-fpm", "mariadb", "valkey-server"]),
        g.sh(`rm -rf /opt/opensearch /srv/os.tgz && mkdir -p /opt/opensearch
          curl -fsSL -o /srv/os.tgz ${OPENSEARCH_URL}
          echo "${OPENSEARCH_SHA512}  /srv/os.tgz" | sha512sum -c --quiet
          tar -xzf /srv/os.tgz -C /opt/opensearch --strip-components=1
          rm /srv/os.tgz
          printf 'discovery.type: single-node\\nnetwork.host: 127.0.0.1\\n' >> /opt/opensearch/config/opensearch.yml
          chown -R user:user /opt/opensearch`, 1_800_000),
      ]);
      for (const r of results) if (r.status === "rejected") throw r.reason;
      await g.sh("apt-get clean && install -d -o www-data -g www-data -m 700 /var/cache/m2uk-php");
    },
  },
  {
    name: "configure",
    async run(g) {
      const ini = "realpath_cache_size=10M\nrealpath_cache_ttl=7200\n";
      const site = `upstream fastcgi_backend { server unix:/run/php/php8.4-fpm.sock; }
server {
  listen 127.0.0.1:${GUEST_HTTP_PORT};
  server_name localhost;
  set $MAGE_ROOT /srv/store;
  fastcgi_read_timeout 1800s;
  include /srv/store/nginx.conf.sample;
}
`;
      await g.writeFile("/etc/php/8.4/cli/conf.d/99-m2uk.ini", `memory_limit=2G\n${ini}`);
      await g.writeFile("/etc/php/8.4/fpm/conf.d/99-m2uk.ini",
        `memory_limit=756M\n${ini}opcache.memory_consumption=256\nopcache.max_accelerated_files=60000\nopcache.interned_strings_buffer=16\n${FPM_FILE_CACHE}\n`);
      await g.writeFile("/etc/nginx/conf.d/store.conf", site);
      // Debian's nginx passes HTTP_HOST without the port, to keep the client's Host header out of PHP. The
      // store needs the port to recognise its admin address, so this sends its one fixed address instead.
      await g.sh(`rm -f /etc/nginx/sites-enabled/default
        sed -i 's/^\\(fastcgi_param *HTTP_HOST *\\).*;/\\1localhost:${STORE_PORT};/' /etc/nginx/fastcgi_params
        grep -q '^fastcgi_param *HTTP_HOST *localhost:${STORE_PORT};' /etc/nginx/fastcgi_params
        sed -i 's/^pm.max_children.*/pm.max_children = 4/; s/^;*request_terminate_timeout.*/request_terminate_timeout = 1800/' /etc/php/8.4/fpm/pool.d/www.conf`);
    },
  },
  {
    name: "code",
    async run(g) {
      // Only an installed store has this file, and this stage comes before the install.
      await g.sh(`if [ -e /srv/store/app/etc/env.php ]; then echo "there is already a store. Nothing was changed" >&2; exit 1; fi`);
      // It starts while the code downloads, so that the install does not have to wait for it.
      await launchOpensearch(g);
      // The lock file names every package's exact version, so Composer neither chooses versions nor takes new ones.
      await g.writeFile("/srv/m2uk/composer.lock", readFileSync(join(import.meta.dirname, "composer.lock"), "utf8"));
      // Composer gives each connection 10 s. Through the guest's network some GitHub downloads sometimes do not
      // connect in time, so it opens fewer at once, and a failed install is tried again: it keeps what it has.
      const composer = "COMPOSER_HOME=/var/cache/composer COMPOSER_MEMORY_LIMIT=-1 COMPOSER_MAX_PARALLEL_HTTP=6 composer";
      await g.sh(`exec 3>&2 >/var/log/m2uk/composer.log 2>&1
        trap '[ $? -eq 0 ] || tail -20 /var/log/m2uk/composer.log >&3' EXIT
        rm -rf /srv/store && mkdir -p /srv/store /var/cache/composer && chown www-data:www-data /srv/store /var/cache/composer
        ${asWeb(`${composer} create-project --no-install --no-interaction --no-progress --repository-url=${STORE_REPOSITORY} ${STORE_PACKAGE}=${STORE_VERSION} /srv/store`)}
        install -o www-data -g www-data -m 644 /srv/m2uk/composer.lock /srv/store/composer.lock
        ${asWeb(`${composer} validate --no-interaction --no-check-all --no-check-publish`)}
        for try in 1 2 3; do
          ${asWeb(`${composer} install --no-interaction --no-progress --no-dev --prefer-dist`)} && break
          [ "$try" -lt 3 ] || exit 1
          echo "composer install failed, trying again ($try of 2)"
          sleep 30
        done
        rm -rf /var/cache/composer`, 7_200_000);
    },
  },
  {
    name: "install",
    async run(g, c) {
      // This stage deletes the database, so it only follows its own earlier attempt, or no install at all.
      await g.sh(`if [ -e /srv/store/app/etc/env.php ] && [ ! -e /srv/m2uk/install.started ]; then
          echo "there is already a store, but not from this installer. Nothing was changed" >&2; exit 1
        fi
        touch /srv/m2uk/install.started && sync`);
      for (const s of ["mariadb", "valkey", "opensearch"] as const) await startService(g, s);
      // An interrupted install leaves half a database, so this stage always starts from an empty one.
      await g.sh(`mariadb -e "DROP DATABASE IF EXISTS magento; CREATE DATABASE magento;
          CREATE OR REPLACE USER 'magento'@'127.0.0.1' IDENTIFIED BY '${c.dbPassword}'; GRANT ALL ON magento.* TO 'magento'@'127.0.0.1'"
        valkey-cli flushall >/dev/null
        curl -fs -XDELETE 'http://127.0.0.1:9200/store*' >/dev/null
        rm -f /srv/store/app/etc/env.php /srv/store/app/etc/config.php
        # A crash here only means starting this stage again, so the database need not save every change at once.
        # It goes back to normal however this ends.
        trap 'mariadb -e "SET GLOBAL innodb_flush_log_at_trx_commit=1; FLUSH LOGS"' EXIT
        mariadb -e "SET GLOBAL innodb_flush_log_at_trx_commit=0"
        ${magento(["setup:install", `--base-url=${STORE_URL}`, "--backend-frontname=admin",
          "--db-host=127.0.0.1", "--db-name=magento", "--db-user=magento", `--db-password=${c.dbPassword}`,
          "--admin-firstname=Sandbox", "--admin-lastname=Admin", "--admin-email=admin@example.com",
          `--admin-user=${c.adminUser}`, `--admin-password=${c.adminPassword}`,
          "--language=en_US", "--currency=USD", "--timezone=UTC", "--use-rewrites=1",
          "--search-engine=opensearch", "--opensearch-host=127.0.0.1", "--opensearch-port=9200", "--opensearch-index-prefix=store",
          "--session-save=redis", "--session-save-redis-host=127.0.0.1", "--session-save-redis-db=2",
          "--cache-backend=redis", "--cache-backend-redis-server=127.0.0.1", "--cache-backend-redis-db=0",
          "--page-cache=redis", "--page-cache-redis-server=127.0.0.1", "--page-cache-redis-db=1"].join(" "))} >/var/log/m2uk/install.log 2>&1 ||
          { tail -20 /var/log/m2uk/install.log >&2; exit 1; }`, 7_200_000);
    },
  },
  {
    name: "products",
    async run(g, c) {
      for (const s of ["mariadb", "valkey", "opensearch"] as const) await startService(g, s);
      await g.writeFile("/srv/m2uk/setup.php", readFileSync(join(import.meta.dirname, "setup.php"), "utf8"));
      const input = JSON.stringify({ adminUser: c.adminUser, totpSecret: c.totpSecret, products: FIXTURES });
      const out = await g.sh(asWeb(`${PHP_CLI} /srv/m2uk/setup.php`), 3_600_000, input);
      if (!out.endsWith("done")) throw new Error(`the store's setup did not finish: ${out.slice(-500)}`);
    },
  },
];

export const stageNames = STAGES.map((s) => s.name);

/** Runs the stages that are not done yet. `around` wraps each one, for progress or for a probe's steps. */
export async function provision(
  g: Guest, c: Credentials,
  around: (name: string, run: () => Promise<void>) => Promise<void> = (_, run) => run(),
): Promise<void> {
  await g.sh("mkdir -p /srv/m2uk /var/log/m2uk");
  const done = new Set((await g.sh("ls /srv/m2uk")).split("\n"));
  // Some stages start by deleting. They must never run on a finished store whose markers were lost.
  if (done.has("complete") && STAGES.some((s) => !done.has(`${s.name}.done`))) {
    throw new Error("the store is complete, but the marker of a stage is missing. Nothing was changed");
  }
  // The stages run in order, so a finished one after an unfinished one means that markers were lost.
  const firstOpen = STAGES.findIndex((s) => !done.has(`${s.name}.done`));
  if (firstOpen >= 0 && STAGES.slice(firstOpen).some((s) => done.has(`${s.name}.done`))) {
    throw new Error(`the marker of stage ${STAGES[firstOpen]!.name} is missing, but a later stage is done. Nothing was changed`);
  }
  for (const stage of STAGES) {
    const marker = `/srv/m2uk/${stage.name}.done`;
    if (done.has(`${stage.name}.done`)) continue;
    await around(stage.name, async () => {
      await stage.run(g, c);
      // Without its "started" file, the install stage refuses to replace a finished store.
      await g.sh(`touch ${marker} && rm -f /srv/m2uk/${stage.name}.started && sync`);
    });
  }
  await g.sh("touch /srv/m2uk/complete && sync");
}

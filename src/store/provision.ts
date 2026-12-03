// Installs the store in stages. A finished stage leaves a marker on the guest's disk, so an interrupted
// install continues with the stage it was in.
import { randomBytes } from "node:crypto";
import { closeSync, constants, existsSync, fstatSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { nodeFs } from "unkernel/node";
import type { Guest } from "../runtime/guest.ts";
import { FIXTURES, GUEST_HTTP_PORT, OPENSEARCH_SHA512, OPENSEARCH_URL, STORE_PACKAGE, STORE_PORT, STORE_REPOSITORY, STORE_URL, STORE_VERSION } from "./config.ts";
import { launchOpensearch, startService } from "./services.ts";
import type { PreparedSource } from "./source.ts";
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

/** Your own project, made ready only when the code stage needs it. */
export type SourceProvider = () => PreparedSource;

/** A database dump to import instead of a new database, and optionally the store's media. On this computer. */
export interface DatabaseImport {
  file: string;
  media?: string;
  /** The store's crypt key, so encrypted settings can be read. Without it a new one is made. */
  cryptKey?: string;
  /** Runs setup:upgrade when the dump's schema is older than the code. Otherwise the install stops. */
  allowUpgrade: boolean;
}

export interface Project { source: SourceProvider; database?: DatabaseImport }
interface Stage { name: string; run(g: Guest, c: Credentials, project?: Project): Promise<void> }

/** Not copied from a project: made again here, or secret (env.php is written by the install). */
const NOT_COPIED = ["./vendor", "./generated", "./var", "./pub/static", "./pub/media", "./app/etc/env.php", "./.git", "./node_modules", "auth.json"];

const SERVICES = ["--session-save=redis", "--session-save-redis-host=127.0.0.1", "--session-save-redis-db=2",
  "--cache-backend=redis", "--cache-backend-redis-server=127.0.0.1", "--cache-backend-redis-db=0",
  "--page-cache=redis", "--page-cache-redis-server=127.0.0.1", "--page-cache-redis-db=1"];

/** Settings an imported store gets from the sandbox: its address, its search, and no mail. */
const IMPORT_SETTINGS: [string, string][] = [
  ["web/unsecure/base_url", STORE_URL], ["web/secure/base_url", STORE_URL],
  ["web/secure/use_in_frontend", "0"], ["web/secure/use_in_adminhtml", "0"],
  ["catalog/search/engine", "opensearch"], ["catalog/search/opensearch_server_hostname", "127.0.0.1"],
  ["catalog/search/opensearch_server_port", "9200"], ["catalog/search/opensearch_index_prefix", "store"],
  ["catalog/search/opensearch_enable_auth", "0"], ["system/smtp/disable", "1"],
];
/** Removed in every scope, so no website or store view keeps its live address, HTTPS, cookie domain or admin path. */
const IMPORT_REMOVED = ["web/%secure/base%url", "web/secure/use_in_frontend", "web/secure/use_in_adminhtml", "web/cookie/cookie_domain",
  "web/cookie/cookie_path", "admin/url/%", "web/secure/enable_hsts", "web/secure/enable_upgrade_insecure", "catalog/search/opensearch%",
  "catalog/search/elasticsearch%", "catalog/search/engine", "system/smtp/disable"];

/**
 * Finishes env.php after setup:config:set: the install date, without which Magento counts as not installed, and
 * the crypt key from /srv/m2uk/crypt.key, if there is one, so it is never on a command line.
 */
const FINISH_ENV = `<?php
$file = '/srv/store/app/etc/env.php';
$env = include $file;
$env['install']['date'] ??= date('D, d M Y H:i:s O');
if (($argv[1] ?? '') === 'key') {
    $key = trim((string)@file_get_contents('/srv/m2uk/crypt.key'));
    if ($key === '') {
        fwrite(STDERR, "the crypt key could not be read\n");
        exit(1);
    }
    $env['crypt']['key'] = $key;
}
if (file_put_contents($file, "<?php\nreturn " . var_export($env, true) . ";\n", LOCK_EX) === false) {
    fwrite(STDERR, "env.php could not be written\n");
    exit(1);
}
`;

/**
 * The shell that imports a dump in place of setup:install, with the guest's network off. The dump goes in as the
 * store's own database user, with the client's commands off (--sandbox). Stops before setup:upgrade unless that
 * is allowed. The crypt key, if any, is in /srv/m2uk/crypt.key.
 */
function importDatabase(db: DatabaseImport, c: Credentials): string {
  const file = `/mnt/m2uk-db/${basename(db.file)}`.replace(/'/g, "'\\''");
  const sql = `DELETE FROM core_config_data WHERE ${IMPORT_REMOVED.map((p) => `path LIKE '${p}'`).join(" OR ")};
    INSERT INTO core_config_data (scope, scope_id, path, value) VALUES ${IMPORT_SETTINGS.map(([p, v]) => `('default', 0, '${p}', '${v}')`).join(", ")};`;
  const client = `MYSQL_PWD=${c.dbPassword} mariadb --sandbox --local-infile=0 -h 127.0.0.1 -u magento magento`;
  // A pipe's status is its last command's: a failure earlier in it leaves a mark instead.
  return `echo "importing the database" >/var/log/m2uk/install.log
        rm -f /tmp/m2uk-pipe.failed
        { case '${file}' in *.gz) gzip -dc '${file}' ;; *) cat '${file}' ;; esac || touch /tmp/m2uk-pipe.failed; } |
          sed -E '/^(\\/\\*!50|CREATE)/ s/DEFINER=\`[^\`]+\`@\`[^\`]+\`//g' | ${client} >>/var/log/m2uk/install.log 2>&1 ||
          { tail -20 /var/log/m2uk/install.log >&2; exit 1; }
        if [ -e /tmp/m2uk-pipe.failed ]; then echo "the dump could not be read to its end" >&2; exit 1; fi
        ${client} -e "${sql.replace(/"/g, '\\"')}"
        ${db.media ? `{ tar -C /mnt/m2uk-media --exclude=./catalog/product/cache --exclude=./tmp -cf - . || touch /tmp/m2uk-pipe.failed; } |
          tar -C /srv/store/pub/media --no-same-owner -xf -
        if [ -e /tmp/m2uk-pipe.failed ]; then echo "the media folder could not be copied" >&2; exit 1; fi
        chown -R www-data:www-data /srv/store/pub/media` : ""}
        ${magento(["setup:config:set", "--backend-frontname=admin", "--db-host=127.0.0.1", "--db-name=magento", "--db-user=magento",
          `--db-password=${c.dbPassword}`, ...SERVICES].join(" "))} >>/var/log/m2uk/install.log 2>&1 ||
          { tail -20 /var/log/m2uk/install.log >&2; exit 1; }
        ${db.cryptKey ? "chown www-data /srv/m2uk/crypt.key" : "rm -f /srv/m2uk/crypt.key"}
        if ! ${asWeb(`php /srv/m2uk/finish-env.php${db.cryptKey ? " key" : ""}`)}; then exit 1; fi
        rm -f /srv/m2uk/crypt.key
        # Schema changes are never made without being asked: the dump may be from an older version of the code.
        if ! ${magento("setup:db:status")} >/var/log/m2uk/db-status.log 2>&1; then
          if ! grep -q 'setup:upgrade' /var/log/m2uk/db-status.log; then tail -15 /var/log/m2uk/db-status.log >&2; exit 1; fi
          ${db.allowUpgrade ? `${magento("setup:upgrade --keep-generated")} >>/var/log/m2uk/install.log 2>&1 || { tail -20 /var/log/m2uk/install.log >&2; exit 1; }`
            : `tail -15 /var/log/m2uk/db-status.log >&2
          echo "the database needs setup:upgrade, which changes its schema. To do it: npm run store -- --project <name> --allow-upgrade" >&2; exit 1`}
        fi`;
}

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
    async run(g, _c, own) {
      // Only an installed store has this file, and this stage comes before the install.
      await g.sh(`if [ -e /srv/store/app/etc/env.php ]; then echo "there is already a store. Nothing was changed" >&2; exit 1; fi`);
      const project = own?.source();
      // It starts while the code downloads, so that the install does not have to wait for it.
      await launchOpensearch(g);
      // Composer gives each connection 10 s. Through the guest's network some GitHub downloads sometimes do not
      // connect in time, so it opens fewer at once, and a failed install is tried again: it keeps what it has.
      // A project's Composer logins come on standard input, so they are never on a command line or the disk.
      const composer = `COMPOSER_HOME=/var/cache/composer COMPOSER_MEMORY_LIMIT=-1 COMPOSER_MAX_PARALLEL_HTTP=6 ${project?.auth ? 'COMPOSER_AUTH="$COMPOSER_AUTH" ' : ""}composer`;
      let get: string;
      if (project) {
        // Your project, through a read-only mount, without what is made again here. Its own composer.lock decides.
        const mount = await g.vm.mount("/mnt/m2uk-source", nodeFs(project.dir), { readOnly: true });
        try {
          await g.sh(`rm -rf /srv/store && mkdir -p /srv/store
            rm -f /tmp/m2uk-pipe.failed
            { tar -C /mnt/m2uk-source ${NOT_COPIED.map((x) => `--exclude=${x}`).join(" ")} -cf - . || touch /tmp/m2uk-pipe.failed; } |
              tar -C /srv/store --no-same-owner -xf -
            if [ -e /tmp/m2uk-pipe.failed ]; then echo "the project could not be copied" >&2; exit 1; fi
            chown -R www-data:www-data /srv/store
            # The project's module list. The install stage puts it back each time it starts again.
            rm -f /srv/m2uk/project-config.php
            if [ -f /srv/store/app/etc/config.php ] && [ ! -L /srv/store/app/etc/config.php ]; then cp /srv/store/app/etc/config.php /srv/m2uk/project-config.php; fi`, 3_600_000);
        } finally {
          await mount.unmount();
        }
        get = `mkdir -p /var/cache/composer && chown www-data:www-data /var/cache/composer`;
      } else {
        // The lock file names every package's exact version, so Composer neither chooses versions nor takes new ones.
        await g.writeFile("/srv/m2uk/composer.lock", readFileSync(join(import.meta.dirname, "composer.lock"), "utf8"));
        get = `rm -rf /srv/store && mkdir -p /srv/store /var/cache/composer && chown www-data:www-data /srv/store /var/cache/composer
        ${asWeb(`${composer} create-project --no-install --no-interaction --no-progress --repository-url=${STORE_REPOSITORY} ${STORE_PACKAGE}=${STORE_VERSION} /srv/store`)}
        install -o www-data -g www-data -m 644 /srv/m2uk/composer.lock /srv/store/composer.lock
        ${asWeb(`${composer} validate --no-interaction --no-check-all --no-check-publish`)}`;
      }
      await g.sh(`${project?.auth ? 'COMPOSER_AUTH="$(cat)"; export COMPOSER_AUTH; ' : ""}exec 3>&2 >/var/log/m2uk/composer.log 2>&1
        trap '[ $? -eq 0 ] || tail -20 /var/log/m2uk/composer.log >&3' EXIT
        ${get}
        for try in 1 2 3; do
          ${asWeb(`${composer} install --no-interaction --no-progress --no-dev --prefer-dist`)} && break
          [ "$try" -lt 3 ] || exit 1
          echo "composer install failed, trying again ($try of 2)"
          sleep 30
        done
        rm -rf /var/cache/composer`, 7_200_000, project?.auth ?? "");
    },
  },
  {
    name: "install",
    async run(g, c, project) {
      // This stage deletes the database, so it only follows its own earlier attempt, or no install at all.
      await g.sh(`if [ -e /srv/store/app/etc/env.php ] && [ ! -e /srv/m2uk/install.started ]; then
          echo "there is already a store, but not from this installer. Nothing was changed" >&2; exit 1
        fi
        touch /srv/m2uk/install.started && sync`);
      for (const s of ["mariadb", "valkey", "opensearch"] as const) await startService(g, s);
      // A dump and media come through read-only mounts of their folders.
      const db = project?.database;
      const mounts: { unmount(): Promise<void> }[] = [];
      try {
        if (db) {
          mounts.push(await g.vm.mount("/mnt/m2uk-db", nodeFs(dirname(db.file)), { readOnly: true }));
          if (db.media) mounts.push(await g.vm.mount("/mnt/m2uk-media", nodeFs(db.media), { readOnly: true }));
        }
        // An interrupted install leaves half a database, so this stage always starts from an empty one.
        if (db) await g.writeFile("/srv/m2uk/finish-env.php", FINISH_ENV);
        // On the guest's disk only until it is in env.php, which is on the same disk.
        if (db?.cryptKey) await g.sh("umask 077 && cat > /srv/m2uk/crypt.key", 60_000, db.cryptKey);
        await g.sh(`mariadb -e "DROP DATABASE IF EXISTS magento; CREATE DATABASE magento;
          CREATE OR REPLACE USER 'magento'@'127.0.0.1' IDENTIFIED BY '${c.dbPassword}'; GRANT ALL ON magento.* TO 'magento'@'127.0.0.1'"
        valkey-cli flushall >/dev/null
        curl -fs -XDELETE 'http://127.0.0.1:9200/store*' >/dev/null
        rm -f /srv/store/app/etc/env.php /srv/store/app/etc/config.php
        if [ -f /srv/m2uk/project-config.php ]; then install -o www-data -g www-data -m 644 /srv/m2uk/project-config.php /srv/store/app/etc/config.php; fi
        # A crash here only means starting this stage again, so the database need not save every change at once.
        # It goes back to normal however this ends.
        trap 'mariadb -e "SET GLOBAL innodb_flush_log_at_trx_commit=1; FLUSH LOGS"' EXIT
        mariadb -e "SET GLOBAL innodb_flush_log_at_trx_commit=0"
        ${project?.database ? importDatabase(project.database, c) : `${magento(["setup:install", `--base-url=${STORE_URL}`, "--backend-frontname=admin",
          "--db-host=127.0.0.1", "--db-name=magento", "--db-user=magento", `--db-password=${c.dbPassword}`,
          "--admin-firstname=Sandbox", "--admin-lastname=Admin", "--admin-email=admin@example.com",
          `--admin-user=${c.adminUser}`, `--admin-password=${c.adminPassword}`,
          "--language=en_US", "--currency=USD", "--timezone=UTC", "--use-rewrites=1",
          "--search-engine=opensearch", "--opensearch-host=127.0.0.1", "--opensearch-port=9200", "--opensearch-index-prefix=store",
          ...SERVICES].join(" "))} >/var/log/m2uk/install.log 2>&1 ||
          { tail -20 /var/log/m2uk/install.log >&2; exit 1; }`}`, 7_200_000);
      } finally {
        for (const m of mounts) await m.unmount();
      }
    },
  },
  {
    name: "products",
    async run(g, c, project) {
      for (const s of ["mariadb", "valkey", "opensearch"] as const) await startService(g, s);
      await g.writeFile("/srv/m2uk/setup.php", readFileSync(join(import.meta.dirname, "setup.php"), "utf8"));
      // An imported store keeps its own catalog, and gets the sandbox's admin, made or reset.
      const imported = project?.database !== undefined;
      const input = JSON.stringify({ adminUser: c.adminUser, totpSecret: c.totpSecret, products: imported ? [] : FIXTURES,
        ...(imported ? { adminPassword: c.adminPassword } : {}) });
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
  project?: Project,
  /** Stops after this stage, without marking the store complete. */
  stopAfter?: string,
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
    if (done.has(`${stage.name}.done`)) {
      if (stage.name === stopAfter) return;
      continue;
    }
    await around(stage.name, async () => {
      await stage.run(g, c, project);
      // Without its "started" file, the install stage refuses to replace a finished store.
      await g.sh(`touch ${marker} && rm -f /srv/m2uk/${stage.name}.started && sync`);
    });
    if (stage.name === stopAfter) return;
  }
  await g.sh("touch /srv/m2uk/complete && sync");
}

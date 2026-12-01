import { assert, get, type Probe } from "../src/compat/probe.ts";

// The PHP extensions Magento Open Source 2.4.8 needs, as Debian packages them.
const PHP = ["fpm", "cli", "bcmath", "curl", "gd", "intl", "mbstring", "mysql", "soap", "xml", "zip"];
const REQUIRED = ["bcmath", "ctype", "curl", "dom", "fileinfo", "ftp", "gd", "hash", "iconv", "intl", "json", "libxml",
  "mbstring", "openssl", "pcre", "pdo_mysql", "simplexml", "soap", "sockets", "sodium", "spl", "tokenizer", "xmlwriter", "xsl", "zip", "zlib"];

export default {
  id: "a3-web",
  title: "nginx and PHP-FPM in the guest, reached from the host",
  guest: { memoryMiB: 1024 },
  async run({ boot, step }) {
    const g = await boot();
    await step("install nginx and PHP 8.4", async () => {
      await g.install(["nginx", "composer", ...PHP.map((x) => `php8.4-${x}`)], ["nginx", "php8.4-fpm"]);
      return g.sh("nginx -v 2>&1; php -v | head -1; composer --version --no-ansi 2>/dev/null | head -1");
    });
    await step("required PHP extensions", async () => {
      const have = (await g.sh("php -m")).toLowerCase().split("\n");
      const missing = REQUIRED.filter((x) => !have.includes(x));
      assert(missing.length === 0, `missing: ${missing.join(", ")}`);
      return `${REQUIRED.length} present`;
    });
    await step("start both services", () =>
      g.sh(`mkdir -p /srv/www /run/php
        echo '<?php header("Content-Type: text/plain"); echo PHP_SAPI, " ", PHP_VERSION, " ", $_GET["q"] ?? "";' > /srv/www/index.php
        echo static-ok > /srv/www/file.txt
        rm -f /etc/nginx/sites-enabled/default
        cat > /etc/nginx/conf.d/probe.conf <<'EOF'
server {
  listen 127.0.0.1:8080;
  root /srv/www;
  location ~ \\.php$ { include fastcgi_params; fastcgi_param SCRIPT_FILENAME $document_root$fastcgi_script_name; fastcgi_pass unix:/run/php/php8.4-fpm.sock; }
}
EOF
        php-fpm8.4 --daemonize
        nginx -t 2>&1
        nginx`));
    const port = await g.forward(0, 8080);
    await step("static file from the host", async () => {
      const r = await get(`http://127.0.0.1:${port}/file.txt`);
      assert(r.status === 200 && (await r.text()) === "static-ok\n", `status ${r.status}`);
      return "200";
    });
    await step("PHP-FPM response from the host", async () => {
      const body = await (await get(`http://127.0.0.1:${port}/index.php?q=hello`)).text();
      assert(/^fpm-fcgi 8\.4\.\d+\S* hello$/.test(body), body);
      return body;
    });
    await step("20 parallel requests", async () => {
      const all = await Promise.all(Array.from({ length: 20 }, async (_, i) =>
        (await (await get(`http://127.0.0.1:${port}/index.php?q=${i}`)).text()).endsWith(` ${i}`)));
      assert(all.every(Boolean), "a response was wrong");
      return "all correct";
    });
  },
} satisfies Probe;

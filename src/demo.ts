// npm run demo: boots a guest with nginx and PHP-FPM and serves a page at http://localhost:8088.
import { Guest } from "./runtime/guest.ts";

const wanted = Number(process.env.PORT ?? 8088);
if (!Number.isInteger(wanted) || wanted < 0 || wanted > 65535) {
  console.error("PORT must be a number from 0 to 65535 (0 picks a free port)");
  process.exit(2);
}
const step = (s: string) => console.log(`[demo] ${s}`);

const page = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>magento2-unkernel demo</title>
<style>:root{color-scheme:light dark}body{font:16px/1.6 system-ui,sans-serif;max-width:40rem;margin:10vh auto;padding:0 1rem}
dt{opacity:.65}dd{margin:0 0 .8rem;font-family:ui-monospace,monospace}</style>
<h1>Served from Linux in WebAssembly</h1>
<p>nginx and PHP-FPM made this page inside an Unkernel guest. This is a stack check, not a store.</p>
<dl><dt>Kernel</dt><dd><?= htmlspecialchars(php_uname()) ?></dd>
<dt>PHP</dt><dd><?= PHP_VERSION, " (", PHP_SAPI, ")" ?></dd>
<dt>Web server</dt><dd><?= htmlspecialchars($_SERVER["SERVER_SOFTWARE"]) ?></dd>
<dt>Visits in this browser (cookie)</dt><dd><?= $visits ?></dd></dl></html>`;
const php = `<?php $visits = (int)($_COOKIE["visits"] ?? 0) + 1; setcookie("visits", (string)$visits, ["httponly" => true, "samesite" => "Lax"]); ?>${page}`;
const site = `server {
  listen 127.0.0.1:8080;
  root /srv/www;
  index index.php;
  location / { try_files $uri /index.php; }
  location ~ \\.php$ { include fastcgi_params; fastcgi_param SCRIPT_FILENAME $document_root$fastcgi_script_name; fastcgi_pass unix:/run/php/php8.4-fpm.sock; }
}`;

step("booting Debian (the first run downloads about 60 MB)");
const guest = await Guest.boot({ memoryMiB: 768 });
let stopping = false;
const stop = async () => {
  if (stopping) process.exit(1); // a second Ctrl-C
  stopping = true;
  step("stopping the guest");
  await guest.shutdown(15_000).catch((e: Error) => console.error(e.message));
  process.exit(0);
};
process.on("SIGINT", () => void stop());
process.on("SIGTERM", () => void stop());

try {
  step("installing nginx and PHP-FPM in the guest (a few minutes)");
  await guest.install(["nginx", "php8.4-fpm"], ["nginx", "php8.4-fpm"]);
  const b64 = (s: string) => Buffer.from(s).toString("base64");
  await guest.sh(`mkdir -p /srv/www /run/php && rm -f /etc/nginx/sites-enabled/default
    echo ${b64(php)} | base64 -d > /srv/www/index.php
    echo ${b64(site)} | base64 -d > /etc/nginx/conf.d/demo.conf
    php-fpm8.4 --daemonize && nginx`);
  const port = await guest.forward(wanted, 8080);
  const r = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(30_000) });
  if (r.status !== 200) throw new Error(`the page answered ${r.status}`);
  step(`ready: open http://localhost:${port} in a new tab (Ctrl-C stops it)`);
} catch (e) {
  if (!stopping) {
    console.error((e as Error).message);
    await guest.stop();
    process.exit(1);
  }
}

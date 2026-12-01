import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { assert, type Probe } from "../src/compat/probe.ts";
import { adminLogin, decode, StoreClient, title } from "../src/store/client.ts";
import { FIXTURES, GUEST_HTTP_PORT, STORE_GUEST, STORE_PORT, STORE_URL } from "../src/store/config.ts";
import { loadCredentials, lockStore, provision, stageNames } from "../src/store/provision.ts";
import { startStore, stopStore } from "../src/store/services.ts";
import { totp } from "../src/store/totp.ts";

// Always installs from scratch, so allow an hour or two. It never touches an existing store. With
// M2UK_STORE_DIR set to a new directory, the installed store, with its test order, is kept there.
export default {
  id: "d1-store",
  title: "Magento Open Source 2.4.8-p5, every service in one guest: install, shop, admin, restart",
  guest: STORE_GUEST,
  async run({ dir: scratch, boot, step, skip, hide }) {
    const dir = process.env.M2UK_STORE_DIR ?? join(scratch, "store");
    assert(!existsSync(dir), "M2UK_STORE_DIR already exists: this probe only installs into a new directory");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const unlock = lockStore(dir);
    process.on("exit", unlock);
    const credentials = loadCredentials(dir);
    hide(credentials.adminPassword, credentials.totpSecret, credentials.dbPassword);
    const disk = join(dir, "disk.img");
    const fixture = FIXTURES[0]!;

    let g = await boot({ disk });
    const free = async () => g.sh("free -m | awk 'NR==2 {print \"guest memory: \" $3 \" MiB used, \" $7 \" MiB available\"}'");
    const installed: string[] = [];
    await provision(g, credentials, (name, run) => step(`install: ${name}`, async () => { await run(); installed.push(name); return free(); }));
    assert(installed.join() === stageNames.join(), `only installed: ${installed.join(", ")}`);
    await step("every service runs in one guest", async () => {
      await startStore(g);
      await g.forward(STORE_PORT, GUEST_HTTP_PORT);
      const versions = await g.sh(`nginx -v 2>&1; php -r 'echo "PHP ", PHP_VERSION, "\\n";'; mariadb -N -e 'SELECT VERSION()'
        valkey-cli info server | grep -E '^(valkey|redis)_version'; curl -fs 127.0.0.1:9200 | grep '"number"'
        su www-data -s /bin/sh -c 'cd /srv/store && php bin/magento --version --no-ansi'`, 300_000);
      assert(versions.includes("2.4.8-p5"), versions);
      return `${versions}; ${await free()}`;
    });

    const shop = new StoreClient();
    const home = async () => {
      const r = await shop.request("");
      assert(r.status === 200 && title(r.text) === "Home page", `${r.status} ${title(r.text)}`);
      return r;
    };
    await step("home page, first visit", async () => { await home(); return "200"; });
    await step("home page, second visit", async () => { await home(); return "200"; });
    await step("a stylesheet and a script load", async () => {
      const { text } = await home();
      const found = [/<link[^>]*href="([^"]+\.css)"/, /<script[^>]*src="([^"]+\.js)"/].map((re) => re.exec(text)?.[1]);
      for (const url of found) {
        assert(url, "the page names no stylesheet or no script");
        const r = await shop.request(url);
        assert(r.status === 200 && r.text.length > 100, `${r.status} ${url}`);
      }
      return found.join(" ");
    });
    const search = async () => {
      const r = await shop.request("catalogsearch/result/?q=duffle");
      // The links in the result list, not any mention on the page.
      const found = [...r.text.matchAll(/class="product-item-link"[^>]*>([^<]+)</g)]
        .map((m) => decode(m[1]!).trim()).filter(Boolean); // the page also has an empty link in a script template
      assert(r.status === 200 && found.length === 1 && found[0] === fixture.name, `${r.status} results: ${found.join(", ")}`);
      return `one result: ${found[0]}`;
    };
    await step("search finds the right product", search);
    await step("add to cart through the product page", async () => {
      const before = await shop.request("checkout/cart/");
      assert(before.text.includes("You have no items in your shopping cart"), "the cart was not empty to begin with");
      const product = await shop.request(`${fixture.sku}.html`);
      const action = /action="([^"]*checkout\/cart\/add[^"]*)"/.exec(product.text)?.[1];
      const id = /name="product" value="(\d+)"/.exec(product.text)?.[1];
      assert(product.status === 200 && action && id, `${product.status} ${title(product.text)}`);
      // The store's script makes this cookie in a browser.
      const key = "sandboxFormKey01";
      shop.setCookie("form_key", key);
      const added = await shop.request(new URL(decode(action), product.url).href, { form: { form_key: key, product: id, qty: "2" } });
      const cart = await shop.request("checkout/cart/");
      const lines = [...cart.text.matchAll(/<input[^>]*name="cart\[\d+\]\[qty\]"[^>]*>/g)].map((m) => m[0]);
      assert(added.status === 200 && cart.status === 200 && lines.length === 1, `add: ${added.status}, cart: ${cart.status}, lines: ${lines.length}`);
      assert(/\bvalue="2"/.test(lines[0]!) && lines[0]!.includes(`data-cart-item-id="${fixture.sku}"`), lines[0]!);
      return "one cart line with the right SKU and quantity 2";
    });
    let order = "";
    await step("guest checkout over the REST API, paid by check", async () => {
      const api = new StoreClient();
      const call = async (path: string, json: unknown, method = "POST") => {
        const r = await api.request(`rest/V1/${path}`, { json, method });
        assert(r.status === 200, `${path}: ${r.status} ${r.text.slice(0, 300)}`);
        return JSON.parse(r.text) as unknown;
      };
      const cart = String(await call("guest-carts", {}));
      await call(`guest-carts/${cart}/items`, { cartItem: { quote_id: cart, sku: fixture.sku, qty: 1 } });
      const address = {
        firstname: "Sandbox", lastname: "Shopper", street: ["1 Example Street"], city: "Austin", region: "Texas",
        region_id: 57, region_code: "TX", country_id: "US", postcode: "78701", telephone: "5550100", email: "shopper@example.com",
      };
      await call(`guest-carts/${cart}/shipping-information`, {
        addressInformation: { shipping_address: address, billing_address: address, shipping_carrier_code: "flatrate", shipping_method_code: "flatrate" },
      });
      order = String(await call(`guest-carts/${cart}/payment-information`, {
        email: "shopper@example.com", paymentMethod: { method: "checkmo" }, billing_address: address,
      }));
      assert(/^\d+$/.test(order), order);
      return `order ${order}`;
    });
    const orderRow = async () => {
      const row = await g.sh(`mariadb -N magento -e "SELECT status, grand_total FROM sales_order WHERE entity_id=${Number(order)}"`);
      assert(/^pending\t39\.0+$/.test(row), row); // 34 + 5 flat-rate shipping
      return row;
    };
    await step("the order is in the database with the right total", orderRow);
    await step("admin login needs the password and a one-time code", async () => {
      const r = await adminLogin(new StoreClient(), credentials);
      assert(r.at === "dashboard", JSON.stringify(r));
      return `${r.title}. The password alone led back to the second factor`;
    });
    await step("a wrong password is refused", async () => {
      const r = await adminLogin(new StoreClient(), { ...credentials, adminPassword: "Wrong1password" });
      assert(r.at === "password", JSON.stringify(r));
      return r.message;
    });
    await step("the right password with a wrong code is refused", async () => {
      // Any fixed code could be right by chance, so pick one that is not valid around the time it is sent.
      const wrong = () => {
        const valid = new Set([-2, -1, 0, 1, 2].map((n) => totp(credentials.totpSecret, Date.now() + n * 30_000)));
        return ["000000", "111111", "222222", "333333", "444444", "555555"].find((x) => !valid.has(x))!;
      };
      const r = await adminLogin(new StoreClient(), credentials, wrong);
      assert(r.at === "code", JSON.stringify(r));
      return r.message;
    });
    await step("cron runs jobs", async () => {
      // The first run only schedules the jobs.
      const run = "su www-data -s /bin/sh -c 'cd /srv/store && php bin/magento cron:run --no-ansi'";
      await g.sh(`${run}; sleep 61; ${run}`, 1_800_000);
      const done = await g.sh("for i in $(seq 60); do n=$(mariadb -N magento -e \"SELECT COUNT(*) FROM cron_schedule WHERE status='success'\"); [ \"$n\" -gt 0 ] && break; sleep 5; done; echo $n", 600_000);
      assert(Number(done) > 0, "no job finished");
      return `${done} jobs finished`;
    });
    await step("cache, page cache and sessions are in Valkey", async () => {
      const sizes = (await g.sh("for d in 0 1 2; do valkey-cli -n $d dbsize; done")).split("\n").map(Number);
      assert(sizes.length === 3 && sizes.every((n) => n > 0), sizes.join(" "));
      return `keys: ${sizes.join(", ")}`;
    });
    await step("no critical errors in the store's logs", async () => {
      const out = await g.sh(`cd /srv/store/var
        ls log/*.log >/dev/null
        rc=0; grep -hE '\\.(CRITICAL|ALERT|EMERGENCY):' log/*.log > /tmp/critical || rc=$?
        [ $rc -le 1 ] || { echo "could not read the logs" >&2; exit 1; }
        reports=0; if [ -d report ]; then find report -type f > /tmp/reports; reports=$(wc -l < /tmp/reports); fi
        echo "$(wc -l < /tmp/critical) critical, $reports error reports"
        tail -2 /tmp/critical | cut -c1-500`);
      assert(out === "0 critical, 0 error reports", out);
      return out;
    });

    await step("stop every service and power off", async () => {
      await stopStore(g);
      await g.shutdown(120_000);
      return "clean";
    });
    await step("cold start after the restart", async () => {
      g = await boot({ disk });
      await startStore(g);
      await g.forward(STORE_PORT, GUEST_HTTP_PORT);
      return free();
    });
    await step("the store, search, order and admin login survived", async () => {
      await home();
      await search();
      await orderRow();
      const r = await adminLogin(new StoreClient(), credentials);
      assert(r.at === "dashboard", JSON.stringify(r));
      return "all four";
    });
    await step("final clean shutdown", async () => {
      await stopStore(g);
      await g.shutdown(120_000);
      return `clean, ${STORE_URL} stopped`;
    });
    unlock();
    skip("checkout in a browser", "checkout was tested through the REST API, not by clicking through its pages");
    skip("full sample data", "three small test products are used instead");
    skip("production mode", "the store runs in its default mode");
  },
} satisfies Probe;

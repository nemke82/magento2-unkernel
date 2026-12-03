import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { gzipSync } from "node:zlib";
import { defaultName, isGitUrl, magentoVersion, parseFrom, personalData, prepareSource, readCryptKey, SUPPORTED } from "../src/store/source.ts";

const work = mkdtempSync(join(tmpdir(), "m2uk-source-"));
after(() => rmSync(work, { recursive: true, force: true }));
const quiet = () => {};
const lock = (name: string, version: string) => JSON.stringify({ packages: [{ name: "x/y", version: "1.0.0" }, { name, version }] });

function project(dir: string, version = "2.4.8-p3"): string {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "composer.json"), "{}");
  writeFileSync(join(dir, "composer.lock"), lock("magento/magento2-base", version));
  return dir;
}

test("Git URLs and folders", () => {
  for (const u of ["https://github.com/a/b.git", "git@github.com:a/b.git", "ssh://git@host/a/b", "file:///srv/x"]) assert.ok(isGitUrl(u), u);
  for (const p of ["./shop", "/home/me/shop", "shop"]) assert.ok(!isGitUrl(p), p);
});

test("a Git URL with a ref", () => {
  assert.deepEqual(parseFrom("git@github.com:me/shop.git#release/1.2"), { kind: "git", url: "git@github.com:me/shop.git", ref: "release/1.2" });
  assert.deepEqual(parseFrom("https://github.com/me/shop", "magento"), { kind: "git", url: "https://github.com/me/shop", subdir: "magento" });
});

test("refuses refs, subfolders and folders that could do harm", () => {
  assert.throws(() => parseFrom("https://github.com/me/shop#--upload-pack=x"));
  assert.throws(() => parseFrom("https://github.com/me/shop#a;rm"));
  assert.throws(() => parseFrom("https://github.com/me/shop", "../etc"));
  assert.throws(() => parseFrom("https://github.com/me/shop", "/etc"));
  assert.throws(() => parseFrom("https://user:token@github.com/me/shop.git"), /holds a login/);
  assert.throws(() => parseFrom("https://token@github.com/me/shop.git"), /holds a login/);
  assert.throws(() => parseFrom("https://github.com/me/shop.git?access_token=x"), /holds a login/);
  assert.ok(parseFrom("ssh://git@github.com/me/shop.git"));
  assert.throws(() => parseFrom(join(work, "missing")));
});

test("names from the source", () => {
  assert.equal(defaultName({ kind: "git", url: "git@github.com:me/My_Shop.git" }), "my-shop");
  assert.equal(defaultName({ kind: "path", path: "/home/me/work/shop2" }), "shop2");
  assert.throws(() => defaultName({ kind: "path", path: "/home/me/___" }));
});

test("the Magento version from composer.lock", () => {
  assert.equal(magentoVersion(lock("magento/magento2-base", "2.4.8-p5")), "2.4.8-p5");
  assert.equal(magentoVersion(lock("mage-os/magento2-base", "2.0.0")), "mage-os 2.0.0");
  assert.throws(() => magentoVersion(JSON.stringify({ packages: [] })), /not look like a Magento project/);
  assert.ok(SUPPORTED.test("2.4.8") && SUPPORTED.test("2.4.8-p5"));
  assert.ok(!SUPPORTED.test("2.4.7-p3") && !SUPPORTED.test("2.4.80") && !SUPPORTED.test("mage-os 2.0.0"));
});

test("a folder: checked, with its auth.json", () => {
  const dir = project(join(work, "shop"));
  assert.deepEqual(prepareSource("shop", parseFrom(dir), false, quiet), { dir, magento: "2.4.8-p3" });
  writeFileSync(join(dir, "auth.json"), '{"http-basic":{}}');
  assert.equal(prepareSource("shop", parseFrom(dir), false, quiet).auth, '{"http-basic":{}}');
  writeFileSync(join(dir, "auth.json"), "not json");
  assert.throws(() => prepareSource("shop", parseFrom(dir), false, quiet));
});

test("an older Magento needs --allow-untested-version", () => {
  const dir = project(join(work, "old"), "2.4.7-p3");
  assert.throws(() => prepareSource("old", parseFrom(dir), false, quiet), /Only 2.4.8/);
  assert.equal(prepareSource("old", parseFrom(dir), true, quiet).magento, "2.4.7-p3");
});

test("a project in a subfolder", () => {
  const root = join(work, "mono");
  project(join(root, "magento"));
  assert.throws(() => prepareSource("mono", parseFrom(root), false, quiet), /--subdir/);
  assert.equal(prepareSource("mono", parseFrom(root, "magento"), false, quiet).dir, join(root, "magento"));
});

test("a Git repository: a branch, a tag and a commit", () => {
  const repo = project(join(work, "repo"));
  const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { cwd: repo, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main"); git("add", "."); git("commit", "-qm", "one"); git("tag", "v1");
  const first = git("rev-parse", "HEAD");
  writeFileSync(join(repo, "composer.lock"), lock("magento/magento2-base", "2.4.8-p5"));
  git("commit", "-qam", "two");
  const cache = join(work, "cache");
  const url = `file://${repo}`;
  const head = prepareSource("r", parseFrom(url), false, quiet, cache);
  assert.equal(head.magento, "2.4.8-p5");
  assert.equal(head.commit, git("rev-parse", "HEAD"));
  assert.equal(prepareSource("r", parseFrom(`${url}#main`), false, quiet, cache).magento, "2.4.8-p5");
  assert.equal(prepareSource("r", parseFrom(`${url}#v1`), false, quiet, cache).magento, "2.4.8-p3");
  assert.equal(prepareSource("r", parseFrom(`${url}#${first}`), false, quiet, cache).commit, first);
  assert.throws(() => prepareSource("r", parseFrom(`${url}#nope`), false, quiet, cache), /git could not get/);
  // A failed fetch keeps the last good copy.
  assert.equal(git("-C", join(cache, "r"), "rev-parse", "HEAD"), first);
});

test("finds people's data in a dump, gzipped or not, also across chunks", async () => {
  const clean = "CREATE TABLE `customer_entity` (id int);\nINSERT INTO `catalog_product_entity` VALUES (1);\n";
  const dirty = clean + "x".repeat(70_000) + "INSERT INTO `customer_entity` VALUES (1,'a@b.c');\nINSERT INTO `sales_order` VALUES (1);\n";
  writeFileSync(join(work, "clean.sql"), clean);
  writeFileSync(join(work, "dirty.sql.gz"), gzipSync(dirty));
  assert.deepEqual(await personalData(join(work, "clean.sql")), []);
  assert.deepEqual(await personalData(join(work, "dirty.sql.gz")), ["customer_entity", "sales_order"]);
});

test("the crypt key from env.php or a plain file", () => {
  const key = "0123456789abcdef0123456789abcdef";
  writeFileSync(join(work, "env.php"), `<?php return ['crypt' => [\n  'key' => '${key}'\n], 'db' => ['password' => 'secret']];`);
  writeFileSync(join(work, "key.txt"), `base64${Buffer.alloc(32, 7).toString("base64")}\n`);
  writeFileSync(join(work, "bad.txt"), "short'; rm -rf /");
  assert.equal(readCryptKey(join(work, "env.php")), key);
  assert.match(readCryptKey(join(work, "key.txt")), /^base64[A-Za-z0-9+/=]+$/);
  assert.throws(() => readCryptKey(join(work, "bad.txt")));
});

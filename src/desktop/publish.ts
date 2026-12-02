// npm run public:publish -- --project <name> [--bucket <name>]: puts the website made by npm run public:site
// on Cloudflare. The disk's parts go to an R2 bucket, then the site and its function to a Pages project, at
// https://<project>.pages.dev. Needs `npx wrangler login` first. Everything uploaded is public.
// Parts already uploaded to the same bucket of the same account (recorded in deployDir) are not sent again.
// --fresh sends them all, for example after the bucket was emptied.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { manifestName, partName } from "./parts.ts";
import { deployDir, partsDir, siteDir } from "./paths.ts";
import { publicDisk, readManifest } from "./site.ts";

/** Over two weeks old when chosen, as every pinned tool here. */
const WRANGLER = "wrangler@4.163.0";

const arg = (name: string) => { const at = process.argv.indexOf(`--${name}`); return at > 0 ? process.argv[at + 1] : undefined; };
const project = arg("project");
const bucket = arg("bucket") ?? project;
const NAME = /^[a-z0-9][a-z0-9-]{1,56}[a-z0-9]$/;
if (!project || !NAME.test(project) || !bucket || !NAME.test(bucket)) {
  console.error("usage: npm run public:publish -- --project <name> [--bucket <name>]  (lower-case letters, digits and -)");
  process.exit(2);
}
if (!existsSync(join(siteDir, "_headers"))) { console.error("there is no website: run npm run public:site"); process.exit(2); }
const { id } = publicDisk();
const m = readManifest(id); // also checks every part's size
// The website must be for this disk, or it would ask for a disk that is not uploaded.
const site = JSON.parse(readFileSync(join(siteDir, "store/current.json"), "utf8")) as { url: string };
if (site.url !== `/disk/disk-${id}.img`) { console.error("the website is for another disk: run npm run public:site again"); process.exit(2); }
const log = (s: string) => console.log(`[publish] ${s}`);

/** Runs Wrangler, without its usage reports. tries > 1: again after a failure, for network errors. */
const wrangler = (args: string[], o: { quiet?: boolean; mayFail?: RegExp; tries?: number } = {}) => {
  let r = run(args);
  for (let i = 1; i < (o.tries ?? 1) && r.status !== 0 && !(o.mayFail?.test(`${r.stdout}${r.stderr}`)); i++) {
    log(`wrangler ${args.slice(0, 3).join(" ")} failed, trying again (${i} of ${(o.tries ?? 1) - 1})`);
    spawnSync("sleep", ["10"]);
    r = run(args);
  }
  const out = `${r.stdout}${r.stderr}`;
  if (r.status !== 0 && !(o.mayFail?.test(out))) throw new Error(`wrangler ${args.slice(0, 3).join(" ")} failed:\n${out.slice(-1500)}`);
  if (!o.quiet) process.stdout.write(r.stdout);
  return out;
};

function run(args: string[]) {
  const r = spawnSync("npx", ["--yes", WRANGLER, ...args], {
    cwd: deployDir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
  });
  if (r.error) throw r.error;
  return r;
}

let account: string;
try {
  const who = wrangler(["whoami"], { quiet: true });
  if (/not authenticated|not logged in/i.test(who) || !/logged in/i.test(who)) throw new Error("not logged in");
  // One account: with several, Wrangler would ask which, and there is no one to answer.
  const ids = process.env.CLOUDFLARE_ACCOUNT_ID ? [process.env.CLOUDFLARE_ACCOUNT_ID] : [...new Set(who.match(/\b[0-9a-f]{32}\b/g) ?? [])];
  if (ids.length !== 1) throw new Error(`expected one Cloudflare account, found ${ids.length}. Set CLOUDFLARE_ACCOUNT_ID`);
  account = ids[0]!;
} catch (e) {
  console.error(`${(e as Error).message}. Log in to Cloudflare first: npx ${WRANGLER} login`);
  process.exit(2);
}

wrangler(["r2", "bucket", "create", bucket], { quiet: true, mayFail: /already exists|already own/i });

// Which parts this bucket has, so that an interrupted upload goes on where it stopped.
const record = join(deployDir, `uploaded-${account}-${bucket}.json`);
const fresh = process.argv.includes("--fresh");
const done = new Set<string>(!fresh && existsSync(record) ? JSON.parse(readFileSync(record, "utf8")) as string[] : []);
for (let i = 0; i < m.parts; i++) {
  const key = partName(id, i);
  if (done.has(key)) continue;
  const file = join(partsDir, key);
  log(`uploading ${key} (${i + 1} of ${m.parts}, ${(statSync(file).size / 2 ** 20).toFixed(0)} MiB)`);
  wrangler(["r2", "object", "put", `${bucket}/${key}`, "--file", file, "--remote", "--content-type", "application/octet-stream"], { quiet: true, tries: 3 });
  done.add(key);
  writeFileSync(record, JSON.stringify([...done]));
}
// Last: the function serves the disk only once its manifest is there.
wrangler(["r2", "object", "put", `${bucket}/${manifestName(id)}`, "--file", join(partsDir, manifestName(id)), "--remote",
  "--content-type", "application/json"], { quiet: true, tries: 3 });

writeFileSync(join(deployDir, "wrangler.toml"), `name = "${project}"
pages_build_output_dir = "site"
compatibility_date = "2026-11-01"

[[r2_buckets]]
binding = "DISK"
bucket_name = "${bucket}"
`);
wrangler(["pages", "project", "create", project, "--production-branch", "main"], { quiet: true, mayFail: /already exists/i });
log("deploying the website");
wrangler(["pages", "deploy", "site", "--project-name", project, "--branch", "main", "--commit-dirty=true"], { tries: 3 });
log(`done: https://${project}.pages.dev/ (a new project's address can take a few minutes to work)`);

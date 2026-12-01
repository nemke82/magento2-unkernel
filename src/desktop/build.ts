// npm run desktop:build: gets the pinned Unkernel source, adds our apps and patch, and builds its page.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { buildDir, CURRENT_PATH } from "./paths.ts";

const here = join(import.meta.dirname, "../../desktop");
const pin = JSON.parse(readFileSync(join(here, "upstream.json"), "utf8")) as { repository: string; tag: string; commit: string };
const sdk = (JSON.parse(readFileSync(join(here, "../package.json"), "utf8")) as { dependencies: { unkernel: string } }).dependencies.unkernel;
if (pin.tag !== `v${sdk}`) throw new Error(`the desktop is pinned to ${pin.tag}, but the SDK to v${sdk}: they must match, or the store's disk may not start`);

const src = join(buildDir, "src");
const run = (cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = {}) =>
  execFileSync(cmd, args, { cwd, stdio: "inherit", env: { ...process.env, ...env } });

mkdirSync(buildDir, { recursive: true });
if (!existsSync(join(src, ".git"))) {
  rmSync(src, { recursive: true, force: true });
  run("git", ["clone", "--quiet", "--depth", "1", "--branch", pin.tag, pin.repository, src], buildDir);
}
const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: src, encoding: "utf8" }).trim();
if (head !== pin.commit) throw new Error(`${pin.tag} is now ${head}, not the pinned ${pin.commit}. Nothing was built`);
run("git", ["reset", "--quiet", "--hard", pin.commit], src);
run("git", ["clean", "--quiet", "-fd", "web/src"], src);
run("git", ["apply", join(here, "unkernel-web.patch")], src);
cpSync(join(here, "overlay"), src, { recursive: true });

// The versions in upstream's lockfile, without running packages' install scripts.
run("npx", ["--yes", "pnpm@12.14.0", "install", "--frozen-lockfile", "--ignore-scripts", "--filter", "unkernel-web..."], src);
run("npx", ["--yes", "pnpm@12.14.0", "-C", "web", "build"], src, {
  KW_LOCAL: "0", KW_KERNEL_RELEASE: pin.tag, VITE_M2UK_STORE: CURRENT_PATH,
});
console.log("[desktop] built");

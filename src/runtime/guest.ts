// Thin adapter over the pinned Unkernel SDK. Everything that boots a guest goes through here.
import { existsSync, readFileSync, statSync, truncateSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { Readable, Writable } from "node:stream";
import {
  bundledBoot, bundledKernelUrl, createImageFromKwsparse, createKernel, fetchDistro,
  loadKernelModule, type KernelHandle, type MountsOption,
} from "unkernel/node";

export interface GuestOptions {
  distro?: "debian" | "alpine";
  memoryMiB?: number;
  cpus?: number;
  /** Persistent disk image on the host. Created when missing. Without it, guest changes are lost at exit. */
  disk?: string;
  /** Size of a newly created disk image. The file is sparse. */
  diskGiB?: number;
  network?: boolean;
  mounts?: MountsOption;
}

export interface RunResult { stdout: string; stderr: string; exitCode: number | null }

export class GuestCommandError extends Error {
  readonly result: RunResult;
  constructor(script: string, result: RunResult) {
    super(`guest command failed (exit ${result.exitCode}): ${script.trim().split("\n")[0]}\n${(result.stderr || result.stdout).slice(-2000)}`);
    this.result = result;
  }
}

/** Upstream's data disk template is 4 GiB. The file is grown here, the file system in the guest. */
async function ensureDisk(path: string, sizeGiB: number): Promise<void> {
  if (existsSync(path)) return;
  const { datadisk } = bundledBoot(await loadKernelModule(new Uint8Array(readFileSync(bundledKernelUrl))));
  if (!datadisk) throw new Error("this unkernel build carries no data disk template");
  await createImageFromKwsparse(path, datadisk);
  const bytes = sizeGiB * 1024 ** 3;
  if (bytes > statSync(path).size) truncateSync(path, bytes);
}

export class Guest {
  readonly vm: KernelHandle;
  #servers: Server[] = [];
  #sockets = new Set<Socket>();
  #running = new AbortController();
  private constructor(vm: KernelHandle) { this.vm = vm; }

  static async boot(opts: GuestOptions = {}): Promise<Guest> {
    if (opts.disk) await ensureDisk(opts.disk, opts.diskGiB ?? 4);
    const cpus = opts.cpus ?? 1;
    const vm = await createKernel({
      distro: await fetchDistro(opts.distro ?? "debian"),
      memoryMiB: opts.memoryMiB ?? 1024,
      cpus,
      // Always in a worker, so the host's event loop stays free to serve forwarded ports.
      worker: true,
      disks: opts.disk ? [{ kind: "file", path: opts.disk }] : [],
      ...(opts.network === false ? {} : { net: { kind: "net" as const, backend: { kind: "direct" as const } } }),
      ...(opts.mounts ? { mounts: opts.mounts } : {}),
    });
    return new Guest(vm);
  }

  /** Runs a shell script as root. Never throws for a non-zero exit. */
  async try(script: string, timeoutMs = 120_000, input = ""): Promise<RunResult> {
    const r = await this.vm.exec("sh", ["-c", script], {
      user: "root", signal: AbortSignal.any([AbortSignal.timeout(timeoutMs), this.#running.signal]),
      input,
      env: { DEBIAN_FRONTEND: "noninteractive", LC_ALL: "C.UTF-8" },
    });
    return { stdout: r.stdout, stderr: r.stderr, exitCode: r.exitCode };
  }

  /** Writes a root-owned file. The content goes over stdin, so it is not on any command line. */
  async writeFile(path: string, content: string): Promise<void> {
    const r = await this.vm.exec("sh", ["-c", 'umask 077 && cat > "$1" && chmod 644 "$1"', "sh", path], {
      user: "root", input: content, signal: AbortSignal.any([AbortSignal.timeout(60_000), this.#running.signal]),
    });
    if (r.exitCode !== 0) throw new GuestCommandError(`write ${path}`, r);
  }

  /** Makes every running command fail at once. Later commands run normally. */
  interrupt(): void {
    this.#running.abort(new Error("interrupted"));
    this.#running = new AbortController();
  }

  /** Like try(), but throws on a non-zero exit. Returns trimmed stdout. */
  async sh(script: string, timeoutMs?: number, input?: string): Promise<string> {
    const r = await this.try(`set -e\n${script}`, timeoutMs, input);
    if (r.exitCode !== 0) throw new GuestCommandError(script, r);
    return r.stdout.trim();
  }

  /**
   * Installs Debian packages without starting anything. Upstream's image removes Debian's policy-rc.d, so
   * packages would start their services at install and at every boot: nginx fails there, because its default
   * site listens on IPv6, which the guest lacks, and others would clash with the copy we start.
   * `services` are the init scripts to keep from starting at boot.
   */
  async install(packages: string[], services: string[] = []): Promise<void> {
    await this.sh(`printf '#!/bin/sh\\nexit 101\\n' > /usr/sbin/policy-rc.d && chmod +x /usr/sbin/policy-rc.d
      trap 'rm -f /usr/sbin/policy-rc.d' EXIT
      { dpkg --configure -a && apt-get update -qq --error-on=any && apt-get install -y -qq --no-install-recommends ${packages.join(" ")}; } >/var/log/m2uk-apt.log 2>&1 ||
        { tail -20 /var/log/m2uk-apt.log >&2; exit 1; }
      for s in ${services.join(" ")}; do update-rc.d -f "$s" remove >/dev/null; done`, 1_800_000);
  }

  /** Host 127.0.0.1:hostPort (0: any free port) to the guest's 127.0.0.1:guestPort. Returns the host port. */
  async forward(hostPort: number, guestPort: number): Promise<number> {
    const server = createServer({ allowHalfOpen: true, pauseOnConnect: true }, (s) => void this.#pipe(s, guestPort));
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(hostPort, "127.0.0.1", resolve);
    });
    this.#servers.push(server);
    return (server.address() as { port: number }).port;
  }

  async #pipe(sock: Socket, guestPort: number): Promise<void> {
    this.#sockets.add(sock);
    sock.on("error", () => sock.destroy());
    sock.once("close", () => this.#sockets.delete(sock));
    try {
      const conn = await this.vm.connect(guestPort);
      const hangUp = () => void Promise.resolve(conn.close()).catch(() => {});
      if (sock.destroyed) return hangUp(); // the browser left while we were connecting
      sock.once("close", hangUp);
      const fail = () => sock.destroy();
      Readable.fromWeb(conn.readable as never).on("error", fail).pipe(sock);
      sock.pipe(Writable.fromWeb(conn.writable as never).on("error", fail));
    } catch {
      sock.resetAndDestroy(); // nothing listens on the guest port
    }
  }

  /** Closes the forwarded ports and their connections. */
  closePorts(): void {
    for (const s of this.#servers.splice(0)) s.close();
    for (const s of this.#sockets) s.destroy();
  }

  /** Stops the guest at once, without a clean shutdown. Safe to call more than once. */
  async stop(): Promise<void> {
    this.closePorts();
    await this.vm.stop();
  }

  /** Flushes the disks and powers the guest off. Throws unless the guest powered off by itself. */
  async shutdown(timeoutMs = 60_000): Promise<void> {
    this.closePorts();
    await this.vm.sync();
    // The guest goes down under this exec, so its result never arrives.
    void this.vm.exec("poweroff", [], { user: "root" }).catch(() => {});
    let timer: NodeJS.Timeout | undefined;
    const exit = await Promise.race([
      this.vm.exited,
      new Promise<null>((r) => { timer = setTimeout(r, timeoutMs, null); }),
    ]);
    clearTimeout(timer);
    if (!exit) {
      await this.vm.stop();
      throw new Error(`the guest did not power off within ${timeoutMs / 1000} s`);
    }
    // Panics and traps resolve vm.exited too.
    if (exit.kind !== "halt" || exit.code !== 0) throw new Error(`unclean exit: ${exit.kind}, code ${exit.code}`);
  }
}

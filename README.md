<h1 align="center">magento2-unkernel</h1>

<p align="center"><b>A development sandbox for Magento® Open Source, running on Linux in WebAssembly.</b></p>

<p align="center">
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-blue"></a>
  <img alt="Node.js 24 or newer" src="https://img.shields.io/badge/node-%E2%89%A5%2024-339933?logo=nodedotjs&logoColor=white">
  <img alt="Status: experimental" src="https://img.shields.io/badge/status-experimental-orange">
</p>

<p align="center">
  <a href="#try-it-in-your-browser">Try it</a> ·
  <a href="#what-works-today">What works</a> ·
  <a href="docs/compatibility.md">Test results</a> ·
  <a href="ROADMAP.md">Roadmap</a> ·
  <a href="docs/browser-mode.md">Browser mode</a>
</p>

The goal is a whole store in one portable sandbox: web server, PHP, database, cache and search, with no
virtual machine and no Docker on your computer. It is built on [Unkernel](https://github.com/pithings/unkernel),
a real Linux kernel compiled to WebAssembly that runs unmodified arm64 programs.

> [!IMPORTANT]
> **It does not install a store yet.** The parts below work when tested separately. Running them together and
> installing a store is the [next milestone](ROADMAP.md). Do not use this for production or with customer
> data. See [Security](SECURITY.md).

<p align="center"><img alt="A browser tab talks to a Node.js host, which runs a Debian guest with the services and keeps its data in a disk image" src="assets/architecture.svg" width="860"></p>

## What works today

Services were tested in separate guests (nginx and PHP-FPM together). The tests run real queries, and the storage tests read their
data back after a restart.

| Part | Tested | Result |
| --- | --- | --- |
| Debian 13 guest | Start, run programs, clean power-off | ✅ |
| Network | DNS, HTTPS, apt | ✅ |
| nginx and PHP-FPM 8.4 | PHP extensions, Composer starts, requests from the host | ✅ |
| Persistent disk | Data survives a restart | ✅ |
| Host directories | Read-write and read-only | ✅ |
| MariaDB | InnoDB, rollback, TCP login, restart | ✅ |
| Valkey | Commands, Lua, expiry, restart | ✅ |
| OpenSearch 2.19 | Indexing, search, restart | ✅ but **about 11 minutes to start** |
| Docker Engine | Ports, DNS, no HTTP between separate networks, volumes, restart | ✅ memory limits not tested |
| Docker Compose | | Not tested |
| All services in one guest | | Not tested |
| Installing a store | | Not tested |

The results come from one laptop (Intel i7-4810MQ, 16 GB, with little memory free). Times on other
computers will differ. [Every check, with its time and output](docs/compatibility.md).

## Try it in your browser

You need [Node.js 24 or newer](https://nodejs.org), about 2 GiB of free memory and an internet connection.
It has been tested on Linux x86-64 only.

```sh
git clone https://github.com/nemke82/magento2-unkernel.git
cd magento2-unkernel
npm ci
npm run demo
```

The first run downloads a Debian image of about 60 MB, and every run installs nginx and PHP-FPM in the
guest, which takes a few minutes. When it prints `ready`, open **<http://localhost:8088>** in a new tab.

The page is made by PHP inside the guest. Reload it and the visit counter goes up, which shows that cookies
work. It is a check of the web stack, **not a store**. Ctrl-C stops it and discards all changes in the guest.
Only the downloaded image stays, in `~/.cache/unkernel`, and the cookie in your browser. If the port is
taken, use `PORT=9000 npm run demo`.

You do not need a domain or a certificate. The port is open on your own computer only. The kernel runs in
Node here, not in the tab. [Browser mode](docs/browser-mode.md) explains what it would take to run
everything in the tab.

## Run the tests yourself

```sh
npm run probe          # list the probes
npm run probe -- a1    # run one
npm run probe -- all   # run them all: allow about an hour and 4 GiB of free memory
npm run compat         # rebuild docs/compatibility.md from the results
```

Each probe starts a new guest, runs its checks and writes a result file to `docs/evidence/`. The
compatibility page is generated from those files.

## Good to know

- **A guest has at most 4 GiB of memory**, because the kernel Unkernel ships has 32-bit memory.
- **CPU-heavy programs run much slower than on your computer**, because their arm64 code is emulated.
  OpenSearch shows it most.
- **There is no IPv6 in the guest.** nginx's default site listens on IPv6, so it fails to start. Remove that
  site, as the demo does.
- **Debian packages start their services** when installed and at every boot. `Guest.install()` prevents the
  first for everything it installs, and the second for the services you name.

## Project layout

| Path | What it is |
| --- | --- |
| `src/runtime/guest.ts` | Starts and stops guests, runs commands, installs packages, forwards ports |
| `src/compat/` | The probe runner |
| `src/demo.ts` | The browser demo |
| `probes/` | One file per tested capability |
| `docs/evidence/` | Test results, as JSON |
| `docs/decisions/` | Why things are the way they are |

## Contributing

Results from other computers are very welcome, failures included. See [Contributing](CONTRIBUTING.md).

## License and credits

The code here is under the [MIT license](LICENSE). Unkernel's SDK is MIT and its kernel is GPL-2.0. Both
come from npm, and this repository contains neither. See [third-party notices](THIRD-PARTY-NOTICES.md).

Thanks to [Unkernel](https://github.com/pithings/unkernel), which makes this possible, and to
[Undocker](https://github.com/taeold/undocker) for exploring containers on it.

Magento is a trademark of Adobe. This is an independent project, not affiliated with or endorsed by Adobe
or the Unkernel maintainers.

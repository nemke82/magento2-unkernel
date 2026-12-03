# Roadmap

A box is ticked only when a probe's evidence is in [docs/compatibility.md](docs/compatibility.md), or the
feature is in the repository and working. The desktop was [tested by hand](docs/desktop.md#what-was-tested).

## P0: evidence and a first working store

- [x] Pin Unkernel, with a guest adapter, a probe runner and a generated compatibility page
- [x] Test the guest, network, disk, host directories, nginx and PHP-FPM
- [x] Test MariaDB, Valkey and OpenSearch, each in a guest of its own
- [x] Test Docker Engine: ports, DNS, no HTTP between separate networks, volumes and restarts
- [x] Make OpenSearch start faster: about 2.5 minutes now, from about 6
- [ ] Make the installation faster, and start from a saved machine (snapshots)
- [ ] Docker Compose, and Docker on the multi-CPU kernel with memory limits
- [ ] RabbitMQ, Varnish, a mail catcher, cron and a supervisor
- [x] nginx, PHP, MariaDB, Valkey and OpenSearch together in one guest, with memory measured
- [x] **Milestone: install Magento Open Source 2.4.8-p5.** The storefront, admin login with two-factor,
      search, cart, API checkout and cron work. The store, search, order and admin login survive a restart
- [ ] Click through checkout in a browser, install the full sample data, and use production mode
- [ ] A small `m2uk` CLI: create, start, stop, status, shell
- [ ] A status page that uses the same code as the CLI

## P1: public alpha

- [x] **Your own project** from a Git repository or a folder, with a fresh database or a dump, run with no
      network ([guide](docs/your-project.md))
- [ ] Your own project on a public website, and a quick edit loop that copies changed files
- [ ] A configuration file with a schema, service profiles, and versions matched to each store release
- [x] A fresh install in stages that skips the finished ones
- [ ] Test stopping it in the middle of each stage
- [ ] Demo and empty installs
- [ ] A background process, so stores keep running after the CLI exits
- [ ] Control center: create and import stores, and show each service's state
- [ ] Blocking outbound traffic. **This comes before any import of production data**
- [ ] Safe local imports with data anonymized, then Git and SSH
- [ ] Backup, restore, export and clone

## P2: a mature developer platform

- [ ] Changing service versions, with a backup and a way back
- [ ] Xdebug, mail capture and an optional database UI
- [ ] Published benchmarks against native Linux and Docker
- [ ] More hosts (macOS, Windows, arm64) and more store versions

## P3: in the browser

- [x] Run the store inside the page, on a Linux desktop, and keep its changes
- [x] Open the store in Chromium inside the desktop, with a working cart
- [ ] Test the admin, checkout and other browsers in the desktop, and automate these checks
- [x] Make the first pages load faster, with styles, scripts and pages made in advance
- [x] A Linux desktop without a store, for a quick start
- [ ] Optional access from your own devices with Tailscale
- [ ] A demo with the store already installed, where redistribution is allowed

How the desktop works and its limits: [docs/desktop.md](docs/desktop.md).

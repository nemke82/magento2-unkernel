# Roadmap

A box is ticked only when a probe's evidence is in [docs/compatibility.md](docs/compatibility.md) or the
feature is in the repository and working.

## P0: evidence and a first working store

- [x] Pin Unkernel, with a guest adapter, a probe runner and a generated compatibility page
- [x] Test the guest, network, disk, host directories, nginx and PHP-FPM
- [x] Test MariaDB, Valkey and OpenSearch, each in a guest of its own
- [x] Test Docker Engine: ports, DNS, no HTTP between separate networks, volumes and restarts
- [ ] Make OpenSearch start faster (about 11 minutes now): more CPUs, snapshots, or an external server
- [ ] Docker Compose, and Docker on the multi-CPU kernel with memory limits
- [ ] RabbitMQ, Varnish, a mail catcher, cron and a supervisor
- [ ] nginx, PHP, MariaDB, Valkey and OpenSearch together in one guest, with memory measured
- [ ] **Milestone: install one pinned Magento Open Source 2.4.8 patch release.** Check the storefront, admin
      login, search, cart, offline checkout, cron, and that it all survives a restart
- [ ] A small `m2uk` CLI: create, start, stop, status, shell
- [ ] A status page that uses the same code as the CLI

## P1: public alpha

- [ ] A configuration file with a schema, service profiles, and versions matched to each store release
- [ ] Fresh, demo and empty installs that can resume after an interruption
- [ ] A background process, so stores keep running after the CLI exits
- [ ] Control center: create and import stores, control services, open a terminal
- [ ] Blocking outbound traffic. **This comes before any import of production data**
- [ ] Safe local imports with data anonymized, then Git and SSH
- [ ] Backup, restore, export and clone

## P2: a mature developer platform

- [ ] Changing service versions, with a backup and a way back
- [ ] Xdebug, mail capture and an optional database UI
- [ ] Published benchmarks against native Linux and Docker
- [ ] More hosts (macOS, Windows, arm64) and more store versions

## P3: in the browser

- [ ] Run the guest inside the page, with a persistent disk
- [ ] Pass cookies through, so cart, login and admin work
- [ ] A demo with the store already installed, where redistribution is allowed

The open problems for P3 are in [docs/browser-mode.md](docs/browser-mode.md).

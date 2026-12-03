# Changelog

Releases use calendar versions: `vYYYY.MM.DD`, and `vYYYY.MM.DD.N` for another release on the same day.

## v2026.12.03.1

- **Your own Magento project:** `npm run store -- --from <Git URL or folder>` installs your codebase (Magento
  2.4.8) with a fresh database, or with your own dump, media and crypt key (`--database`, `--media`,
  `--crypt-key-file`). The guest fetches the code with its network on, then runs everything else with it off.
  A dump with customers or orders is refused unless allowed, and schema upgrades need `--allow-upgrade`.
  Guide: [docs/your-project.md](docs/your-project.md)

## v2026.12.03

The first release. Experimental.

- Install, start, stop and test a Magento Open Source 2.4.8-p5 store, with all its services in one guest
- Run the store on Unkernel's desktop in a browser tab, and open it in Chromium there
- A public website with the store ready installed, at <https://magento2-unkernel.pages.dev>, made and published
  with `npm run public:*` on Cloudflare Pages and R2
- A FAQ, a customizing guide, issue templates and Discussions

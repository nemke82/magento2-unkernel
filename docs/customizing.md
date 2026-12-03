# Customizing

Short version: **adding your own code is not a supported feature yet.** It is what we are building next. This
page says what you can change today, and how the feature is planned.

## What you can change today

All of these are in the source, so they need a clone of the repository.

| What | Where | Note |
| --- | --- | --- |
| Memory, CPUs and disk size of the guest | `STORE_GUEST` in `src/store/config.ts` | At most 4 GiB of memory: the kernel is 32-bit |
| The demo products | `FIXTURES` in `src/store/config.ts` | Added by the `products` stage |
| Store settings made at install: currency, language, time zone, admin path | The `install` stage in `src/store/provision.ts` | They are `setup:install` options |
| Settings made after the install | `src/store/setup.php` | Runs once, inside the store, as `bin/magento` would |
| Steps of your own | Add a stage to `STAGES` in `src/store/provision.ts` | A finished stage is skipped next time |

Changes to the install, including a stage you add, need a **new** store: an installed store that lacks a stage
refuses to start. Move the old one away first (it is in `~/.local/share/magento2-unkernel/store`), or use
another directory with `M2UK_STORE_DIR=/path npm run store`. Every store uses port 8089, so stop the other one
first.

The Magento version and `src/store/composer.lock` are pinned on purpose. Changing them means the whole store is
tested again (`npm run probe -- d1`, about an hour).

## Your own module, theme or packages: the plan

One configuration file, read by `npm run store` when it installs a new store:

```jsonc
// m2uk.config.json — a sketch, not working yet
{
  "copy": ["./app/code/Vendor/Module", "./app/design/frontend/Vendor/theme"],
  "composer": {
    "repositories": [{ "type": "vcs", "url": "https://github.com/vendor/module" }],
    "require": { "vendor/module": "^1.2" }
  },
  "store": { "name": "My demo", "currency": "EUR", "locale": "de_DE" }
}
```

- The install copies the folders in, adds the packages, then runs `setup:upgrade`, compiles and deploys static
  files, so the store starts with your code already working.
- **Private packages** (Marketplace keys, Git tokens in `auth.json`) are planned for your own stores only. A
  deleted file can still leave traces in a raw disk image, and the leak check that guards public disks does
  not look for these keys today. A public disk will take only public packages, until the pipeline keeps
  credentials out of the image entirely. Check that a package's license lets you redistribute it, too.
- A command to copy changed files into a running store and clear its cache, for a quick edit loop.
- The same file works for a public website, with public packages, so a module's vendor can give clients a live
  demo link.

Ideas or a use case? Add them in [Discussions](https://github.com/nemke82/magento2-unkernel/discussions).

## What will not work, whatever the configuration

- **Services the store does not run:** RabbitMQ, Varnish, Elasticsearch and a mail server are not in the guest
  yet. Code that needs them must work without them.
- **Programs only for x86:** the guest is arm64. A PHP extension or binary without an arm64 build will not
  load.
- **Heavy work is slow:** the CPU is emulated, so a full reindex or a large static deploy takes much longer
  than on your computer.

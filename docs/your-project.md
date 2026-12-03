# Your own Magento project

Run your own Magento codebase in the sandbox: from a Git repository or a folder on your computer. Two ways:

- **[With a fresh database](#1-your-code-with-a-fresh-database)**: your modules, theme and packages, on an empty
  store with three demo products. Nothing from your live store is involved.
- **[With your database](#2-your-code-with-your-database)**: the same, plus a dump of your store's database and
  optionally its media. Realistic, and needs more care.

Either way the store is at <http://localhost:8089/>, like the demo store, and each project has its own store,
logins and disk in `~/.local/share/magento2-unkernel/projects/<name>`.

## What your project needs

- **Magento 2.4.8** (any patch), Open Source or Adobe Commerce: the guest has PHP 8.4. Another version stops
  with a message. `--allow-untested-version` tries anyway.
- **`composer.json` and `composer.lock`** at the top of the project, or in a subfolder given with `--subdir`.
  Composer installs exactly what your lock file says.
- **Packages that need a login** (repo.magento.com, private repositories): an `auth.json` next to your
  `composer.json`, or the `COMPOSER_AUTH` variable on your computer. It reaches the guest on standard input, only
  for Composer, and is not copied with your code. Composer's plugins and your project's Composer scripts can
  read it while they run, so use it only with projects you trust.
- **Services the sandbox has**: MariaDB, Valkey, OpenSearch 2.19. No RabbitMQ, Varnish or mail server yet.

## How it works

1. **Your code is fetched on your computer.** A Git repository is cloned with your own Git login (SSH key or
   saved credentials) into `~/.cache/magento2-unkernel/sources/<name>`, so no token goes into the guest. A URL
   with a password or token in it is refused. A folder is used as it is, and copied when the store is made.
2. **The guest copies it** through a read-only mount, without `vendor/`, `generated/`, `var/`,
   `pub/static/`, `pub/media/`, `node_modules/`, `.git/`, any `auth.json` and **`app/etc/env.php`**. Other
   files are copied as they are, so keep secrets such as `.env` files out of the folder. Your
   `app/etc/config.php` (which modules are on) is kept.
3. **Composer installs your packages**, with the guest's network on. This is the only step with a network,
   and Composer runs your project's plugins and scripts in it.
4. **The guest starts again with its network off.** The install, your code and your data run only there: no
   payment provider, webhook, ERP or mail server can be reached. A project's store always starts with no
   network from now on.
5. **The sandbox writes its own `env.php`**: its database, Valkey for cache, pages and sessions, OpenSearch, and
   the address `http://localhost:8089/`. Mail is turned off.
6. **The sandbox's admin** is added, with two-factor login if your project has that module on. The logins are in
   `credentials.json` in the project's directory.

## 1. Your code with a fresh database

```sh
npm run store -- --from git@github.com:you/shop.git          # a repository, its default branch
npm run store -- --from git@github.com:you/shop.git#develop  # a branch, tag or commit
npm run store -- --from ~/work/shop                          # a folder
npm run store -- --from ~/work/mono --subdir magento         # Magento in a subfolder
```

The store is named after the repository or folder (`shop` here). `--name` picks another name, so the same code
can have several stores. The first run installs, which takes as long as the demo store's install, or longer
with more modules. Later starts:

```sh
npm run store -- --project shop
```

Ctrl-C stops the store and keeps everything. To start over, stop it and delete
`~/.local/share/magento2-unkernel/projects/shop`.

## 2. Your code with your database

```sh
npm run store -- --from git@github.com:you/shop.git --name shop-data \
  --database ~/dumps/shop.sql.gz --media ~/dumps/media --crypt-key-file ~/dumps/env.php
```

- **`--database`**: a `.sql` or `.sql.gz` dump, made with `mysqldump` or `n98-magerun2 db:dump`. Tables without a
  prefix. It is copied into the store's directory first, and that copy is checked and imported, then deleted
  after the install. It goes in as the store's own database user, with the database client's commands off.
- **`--media`** (optional): a copy of your store's `pub/media` folder. Without it, products have no images.
- **`--crypt-key-file`** (optional): your store's `app/etc/env.php`, or a file with only the key. Only the key
  is read from it, and it ends up in the sandbox's `env.php`, on the store's disk. Without it, settings your
  store saved encrypted (payment and API keys, for example) cannot be read, which is often what you want.

**Leave out people's data.** The sandbox reads the whole dump before anything starts. If it finds rows for
customers, addresses, orders, carts or newsletter subscribers, it stops and asks for a dump without them. This
is a check, not a guarantee: extensions keep personal data in tables of their own, which it does not know.

```sh
n98-magerun2 db:dump --strip=@development --compression=gzip shop.sql.gz
```

`--allow-personal-data` imports such a dump anyway. The store still has no network, but the data is then on
your computer's disk, in the store's disk image, so treat that file like the data itself.

**What the import changes in your database**, in every website and store view:

- The address becomes `http://localhost:8089/`, over HTTP. Cookie domains and a custom admin address are
  removed, so the admin is at `/admin`.
- Search uses the sandbox's OpenSearch, and mail is off.
- The sandbox's admin is added. If your store already has an admin user called `admin`, that user gets the
  sandbox's password.
- Everything is indexed again, which takes a while for a large catalog: the CPU is emulated.

**Schema upgrades are never made without asking.** If the dump comes from an older version of your code, the
install stops and says so. The same happens when your `config.php` turns off a module that the dump's store
had on. To let `setup:upgrade` change the database, continue it with
`npm run store -- --project <name> --allow-upgrade`.

## Limits

- One store runs at a time: every store uses port 8089.
- At most 4 GiB of memory for the guest, and a 20 GiB disk. A large database or media folder may not fit.
- A large catalog makes the install and the first pages slow.
- Composer runs your project's scripts and plugins while the network is on. Only use projects you trust.
- The network is off in the guest only. Pages of the store still run in your own browser, as any website's do.
- Do not replace a project's `disk.img` by hand: its `source.json` describes that disk. To start over, delete the
  whole directory.
- Treat a project's store directory like the data in it: its disk holds the database, and `env.php` with its
  crypt key.
- Your own code on the [public website](public-site.md) is not supported yet. Never publish a disk with
  someone's data or paid extensions in it.

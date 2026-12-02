# The public website

The store desktop can also be a website: visitors open one address, and the desktop, the store and Chromium
run in their browser tab. Nothing is installed, and the store runs only in that tab. This is how
[unkernel.dev](https://unkernel.dev) works, with a store added.

The website is static. Only the store's disk needs a host that can send parts of a large file:

| What | Where | Why |
| --- | --- | --- |
| The landing page, the desktop's page at `/desktop/`, the licenses | Cloudflare Pages | Static files, with the headers the desktop needs (`_headers`) |
| The store's disk, 5.3 GiB, at `/disk/disk-<id>.img` | Cloudflare R2, as 22 parts of 256 MiB, served by a Pages Function | Wrangler uploads at most 315 MB per file. The function puts the parts together for each Range request. It is on the page's own address, so no CORS is needed |
| The Linux kernel and the Debian base image | Unkernel's mirror | The same files unkernel.dev uses. It allows any site |

The disk's name is a hash of its content, so browsers may cache it for good, and a new disk never mixes with
what a browser kept from an old one.

## Tested

On the test laptop (Intel i7-4810MQ, 16 GB), in headless Chrome with a new profile, through
`npm run public:preview`:

| Step | Time |
| --- | --- |
| Linux started, with the store's disk attached | 2.8 s |
| **Start store** until `The store is ready` | 5 min 4 s, against 3 min 18 s from a local disk |
| Chromium and the first home page | about 2.5 min. The first load stayed blank until reload, after Chromium's network service crashed once at its start |
| Search, product page, **Add to Cart**: the cart shows 1 | about 1 min per page the first time |
| **Stop store** | 16.5 s |
| Read from the disk in that visit | 1.37 GB, in 3,063 requests |

On Cloudflare, at <https://magento2-unkernel.pages.dev>, from the same laptop on a home connection, with a new
profile: Linux started in 14.5 s, **Start store** took 5 min 31 s, and Chromium needed about 4 minutes and one
reload for the first home page. Ranges across parts, `If-None-Match` and the 404 page were checked with curl.

With **Open store** (started by itself from the launch link, `autostart=1`), through `npm run public:preview`
on the same laptop with a new profile: the store was ready 8 min 17 s after it began, Chromium showed the
progress page from about 3 min 46 s, and turned into the shop by itself, with no reload. Chromium starting at
the same time slows search's start by about as much as it saves, so the whole wait is about the same as
starting by hand; what changed is that nothing needs a click, progress shows, and the first page is not blank.

The admin, with **Admin login**'s user, password and two-factor code, was used by hand on the live website.

Then **Open store** was changed to read OpenSearch's and Chromium's files ahead, in large reads, and to start
Chromium only once OpenSearch has done its slow part. Through `npm run public:preview`, the store was ready
338 s after Open store began, against 497 s before. On the live website, over a home connection, the store was
ready 501 s after **Launch** and the shop page showed at 574 s; there, the download is a large part of the wait.
These are single runs on a busy laptop.

Not tested yet: a second visit (the browser caches what it read), and other computers.

## Costs

A first visit reads about 1.4 GB of the disk in about 3,000 requests, so the requests count more than the bytes:

- **Downloads** from R2 are free. Storing 5.3 GiB fits R2's free 10 GB.
- **Function requests:** the free Workers plan allows 100,000 a day, so about 30 first visits a day. The paid
  plan ($5 a month) includes 10 million a month.
- **R2 reads:** each request reads one part, or two where it crosses from one into the next, and the function
  reads a disk's manifest once per worker. So a visit makes a little over 3,000 reads, and R2's free 10 million
  a month are roughly 3,000 visits.

Check Cloudflare's current prices and limits before you rely on these. Fewer, larger reads would lower the
request count, which is worth trying.

## Make it

You also need `e2fsprogs` (`e2fsck`, `resize2fs`, `dumpe2fs`), which most Linux systems have.

The public store is separate from yours. Its admin login is published with it, shown to every visitor by the
desktop's **Admin login** app. It never uses your own store or its logins: `public:prepare` refuses to.

```sh
npm run desktop:build      # after any change to the desktop
npm run public:store       # installs the public store, about 32 minutes. Ctrl-C when it prints its address,
                           # and wait for "stopped"
npm run public:prepare     # Chromium, styles, pages; empties the logs; shrinks the disk to about 5.3 GiB
npm run public:site        # the website, its function and the disk's parts, in ~/.cache/magento2-unkernel/public-deploy
npm run public:preview     # try it at http://localhost:8091, served as Cloudflare would
```

`public:preview` runs the website's own function, with the disk's parts read from your computer instead of
R2. It prints how much of the disk the browser read, and in how many requests.

## Put it online

You need a [Cloudflare](https://dash.cloudflare.com/sign-up) account. Log in once, in your own terminal:

```sh
npx wrangler@4.163.0 login
npm run public:publish -- --project <name>
```

This makes an R2 bucket and a Pages project, both called `<name>`, uploads the disk's parts and the website,
and prints its address, `https://<name>.pages.dev`. Uploading 5.3 GiB takes a while. If it stops, run it again:
parts already sent are skipped. To use your own domain, add it to the Pages project in Cloudflare's
dashboard.

**Do not use "magento" in the project or domain name.** Adobe's trademark guidelines do not allow its marks in
domain names, and `<name>.pages.dev` is one.

## What visitors get

- **Desktop Chrome or Edge**, with about 5 GB of free memory. Phones do not have enough. Other browsers are
  not tested.
- **A download.** The kernel and Debian (about 80 MB) from Unkernel's mirror, then the parts of the disk that
  the store reads.
- **No network inside, by default.** The launch link starts the desktop with its network off (`net=0`), so
  what a visitor does in the store is not sent anywhere, and Unkernel's proxy is not used. A visitor can
  change that link. The browser itself still downloads the kernel and Debian from `mirror.unkernel.dev`, and
  the rest from the website.
- **Their changes stay in their browser.** `/reset.html` clears them.
- **The same demo login for everyone.** That is safe because each visitor's store is only in their own tab,
  and nobody else can reach it. Do not put real data in it.

## Security

- The public store is a separate install. Its database password, encryption key and admin login are on a
  public disk, and only work inside that disk.
- `public:prepare` empties the logs and shell histories, and removes apt's package lists.
- The site sends cross-origin isolation headers, does not let other sites frame it, and sends no referrer.
- The function only serves names of the form `disk-<12 hex digits>.img`, and only GET and HEAD.
- The website has no analytics, and no code of its own that reads or sends visitors' data.
- `public:prepare` and `public:site` both search the disk for your own store's logins, your user name and your
  home directory, and stop if they find any.

## Licenses

Publishing the disk means distributing the software in it. The website's `/licenses/` page lists every Debian
package with its version, the PHP packages from `composer.lock`, and where each one's source is. Debian keeps
the source of every version at [snapshot.debian.org](https://snapshot.debian.org/). Some licenses, such as the
GPL, ask the distributor to provide the corresponding source. The page points to where it is, which is not
the same as providing it: before you publish, check what each license asks of you, and consider publishing
the source packages yourself. This is not legal advice.

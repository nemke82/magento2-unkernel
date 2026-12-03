# Frequently asked questions

Not answered here? Ask in [Discussions](https://github.com/nemke82/magento2-unkernel/discussions).

## The website

**What do I need?** Desktop Chrome or Edge, with about 5 GB of free memory. Phones and tablets do not have
enough. Firefox and Safari are not tested.

**Why does it take minutes to start?** Everything runs on your computer, in the tab: a Linux kernel compiled
to WebAssembly, emulating an arm64 CPU. Starting OpenSearch is the slowest part, about 3 minutes of
the start on our test laptop. A first visit also downloads about 1.4 GB. A later visit may reuse what the
browser cached, but we have not measured that yet.
[What we tried to make it faster](public-site.md).

**Is anything sent anywhere?** Not from the store. The **Launch** link starts the desktop with its network
off, so the store cannot reach the internet (changing that link can turn it on). The website has no
analytics. Your browser itself does contact the website, for the disk, and Unkernel's mirror, for the kernel
and Debian.

**Are my changes kept?** Yes, in that browser only. To start over, open
[reset](https://magento2-unkernel.pages.dev/reset.html) and tick the box for saved disks.

**Why is the admin login shown on screen?** Each visitor's store exists only in their own tab, and nobody
else can reach it, so one shared demo login is safe. Do not put real data in it.

## Running it yourself

**What do I need?** Linux, Node.js 24 or newer, Git, and about 4 GiB of free memory for the guest. macOS and
Windows are not tested.

**How long does the first install take?** About 30 minutes on our older test laptop. Once installed, the
store starts in about 2.5 minutes. See [Start here](../README.md#start-here).

**Where is my store kept?** In `~/.local/share/magento2-unkernel/store`: the disk image and
`credentials.json` (the admin user, password and two-factor secret). Never share either.

**Can I run it in production?** No. This is a development sandbox. See [Security](../SECURITY.md).

**Can I import my live store?** Not yet, and please do not try with production data: nothing yet stops its
cron jobs, emails, webhooks or payments from reaching the outside. A safe import is on the
[roadmap](../ROADMAP.md).

## Your own code

**Can I add my own module, theme or Composer packages?** Not as a supported feature yet. It is the next
feature we are building. See [Customizing](customizing.md) for what you can change today and the plan.

**Can I make a website like magento2-unkernel.pages.dev with my extension in it?** Not yet. Today you can
publish the standard demo store on your own Cloudflare account with the tools in this repository: see
[Make it a website](public-site.md). Your own code on it comes with the feature above.

**Can I use Adobe Commerce, Mage-OS, or another Magento version?** Not yet. The installer pins Magento Open
Source 2.4.8-p5 and an exact `composer.lock`, and each version is tested before it is supported.

## Other

**Is this affiliated with Adobe or Unkernel?** No. It is an independent project. Magento is a trademark of
Adobe.

**How do I report a problem?** With an [issue](https://github.com/nemke82/magento2-unkernel/issues/new/choose).
For a security problem, please [report it privately](../SECURITY.md#reporting-a-vulnerability).

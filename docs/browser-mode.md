# Using it from a browser

There are two different things this can mean.

## 1. Guest on your machine, store in a browser tab

Node runs the guest and forwards a port on `127.0.0.1` to it. Any browser can open it, as with any local
web server. Cookies, redirects and logins are ordinary HTTP, with nothing in between. No domain,
certificate or hosting is needed: browsers treat `http://localhost` as a secure context.

This is the path the project is built on. The [README](../README.md#try-it-in-your-browser) shows how to
try it.

## 2. Everything inside the tab

The kernel can also run in the page itself, as on [unkernel.dev](https://unkernel.dev). **This project has
not built or tested that.** What follows comes from reading upstream's source.

Upstream's page shows guest web servers at `/vm/<id>/<port>/`, through a service worker that passes each
request to the page that runs the guest. For a store, these are the open problems:

| Problem | Why it matters |
| --- | --- |
| **Cookies.** The service worker drops `Set-Cookie`, because a response it makes cannot set cookies | Catalog pages could look fine while cart, checkout, login and admin all fail. This needs a cookie jar kept by the page, plus a replacement for `document.cookie`, which store scripts also use |
| **Base URL.** The path has an id that changes on every boot | Stores write absolute URLs into pages and into the database. This needs a stable path or an origin of its own |
| **Internet access.** A page cannot open TCP connections, so it needs a Wisp proxy. The public one accepts only known origins | Composer and apt need a proxy we run, or the store has to be fully installed in advance. The proxy can read unencrypted traffic, so it must never carry customer data |
| **Memory.** Upstream picks 2 GiB at most by default, and the kernel it ships has 32-bit memory, so 4 GiB is its limit | A full stack with search is a tight fit |
| **Image size.** An installed store may be a large download. We have not built or measured one | Reading a disk image in ranges is one way to avoid downloading all of it. It also needs a review of what may be redistributed |
| **Isolation.** Several CPUs need COOP and COEP response headers | The host has to let us set headers. GitHub Pages does not |

## Is a domain needed?

| Use | Domain |
| --- | --- |
| Local use | None |
| Project page | None. GitHub's repository page is enough for now |
| Public in-browser demo | One HTTPS origin that can set COOP and COEP headers. A host's free subdomain is enough to start |
| Public demo with a separate origin per store | An origin per store, so that one store's scripts cannot reach the control page or another store. Wildcard DNS with a wildcard certificate is one way, if stores get their own host names |

**Do not put "magento" in the domain.** [Adobe's trademark guidelines](https://www.adobe.com/legal/permissions/trademarks.html)
say: "You may not include any Adobe trademark in your company name, product or service name, or domain
name." Adobe's published list includes "Magento® Open Source". A neutral domain with "for Magento Open
Source" in the text follows the wording those guidelines give for compatible products.

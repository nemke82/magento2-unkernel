# Using it from a browser

There are two different things this can mean.

## 1. Store on your machine, opened in a browser tab

Node runs the guest and forwards a port on `127.0.0.1` to it. Any browser can open it, as with any local
web server. Cookies, redirects and logins are ordinary HTTP, with nothing in between. No domain,
certificate or hosting is needed: browsers treat `http://localhost` as a secure context.

`npm run store` does this. See the [README](../README.md#3-the-store-in-your-own-browser).

## 2. Everything inside the tab

This works, in the [desktop](desktop.md). Node.js still serves the page and the disk on your computer, and the
store itself runs in the tab. How the problems were solved:

| Problem | What the desktop does |
| --- | --- |
| **Cookies.** Unkernel's preview drops them, which breaks the cart, checkout and login | Chromium runs in the guest and connects straight to nginx |
| **Base URL.** The preview's address changes on every start | Chromium always uses `localhost:8089`, like the local store |
| **Internet access.** A page can only reach the internet through a proxy | The store is installed beforehand, and the network is off |
| **Memory.** A guest can have at most 4 GiB | It has 3584 MiB, for the store and Chromium |
| **Image size.** The prepared disk uses 3.3 GB | The page reads only the parts it needs |
| **Isolation.** Several CPUs need COOP and COEP response headers | The page's server sends them |

A public demo is **not** solved. It would need a disk with its own credentials and no private data, a review
of what may be redistributed, and hosting that can send these headers.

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

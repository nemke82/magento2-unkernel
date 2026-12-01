# The desktop

`npm run desktop:linux` opens the same desktop without a store. `npm run desktop` opens [Unkernel's](https://github.com/pithings/unkernel) own Linux desktop with a
**Magento** folder. Linux, the store's services and Chromium all run **in the browser tab**. Node.js serves
the desktop's page and the disk. The browser also downloads the kernel and the Debian image from Unkernel's
release mirror.

## How it works

1. **`desktop:build`** downloads the exact Unkernel release in [`desktop/upstream.json`](../desktop/upstream.json),
   which has to match the SDK. It checks the commit, adds [our patch](../desktop/unkernel-web.patch) and
   [our apps](../desktop/overlay), and builds the page. It is a small patch, not a fork.
2. **`desktop:prepare`** copies the stopped store's disk, and adds Chromium, the start and stop script, and
   nginx on port 8089. It also makes the styles and scripts, and opens the main pages once. These would
   otherwise take minutes in the tab. Your store is only read. Each prepared disk gets a new name and never changes.
3. **`desktop`** serves both at `desktop.localhost:8090`. The store's disk already has the format of the desktop's own
   data disk. The page reads only the parts it needs and keeps changes in the browser (IndexedDB).

Chromium inside the desktop connects straight to nginx in the same guest. That is why cookies work. Unkernel's
built-in preview drops them.

## What was tested

By hand on 2026-12-01, in headless Chrome 156 on the laptop in the [test results](compatibility.md). With the
store, in a 3584 MiB guest with 4 CPUs:

- The desktop started in about 3 seconds. **Start store took 3 minutes 18 seconds.**
- The first home page, with Chromium's own start, was showing within 75 seconds and done within 106. Search
  results were showing within 70 seconds, and the product page within 40.
- **Add to Cart worked, and the cart showed 1**, within a minute.
- Stop store stopped every service in 12 seconds. The guest did not connect to Unkernel's network proxy.
- In an earlier version, saved changes (157.5 MiB) were back after the browser was closed and opened again.
- Without the key, the page and the disk were refused. So were a wrong or malformed key, another host name,
  and requests from other sites. The preview's addresses gave 404. Bytes read through the server matched the
  disk, also after a cancelled download.

Without a store (`npm run desktop:linux`), in a 2048 MiB guest with 4 CPUs: it started in 2.4 seconds with a new
disk of its own. The server did not serve the store's disk, and refused the store desktop's address. `apt`
installed a package that was not there before. The final page was also started once with the
store's disk, and its files were there. The shopping test above was done just before the last changes to the
page, which turned off the preview there too and added the Linux desktop.

An old preview service worker that was still answering was removed when the desktop loaded. Its address then
got the server's answer that the preview is off.

**Not tested:** Store admin and checkout in the desktop, installing graphical apps from the launcher in the Linux desktop, a normal (not
headless) browser, a real graphics card, Edge, Firefox, Safari, phones, and other computers.

## Security

- The prepared disk holds the store's encryption key, its password hashes and its two-factor settings. **It
  is for test data only. Never share it or put it online.**
- The server listens on `127.0.0.1` only. Opening the desktop needs the **private key in the link**, which is
  new each time you start it. Do not share the link. The desktop has a host name of its own, because cookies
  ignore ports: on `localhost`, the key would also go to every other local server.
- **The network in the store desktop is off** (`net=0` in the address). With it on, the guest's traffic goes
  through Unkernel's public proxy. In a first test with it on, the guest connected to that proxy. Keep it off.
- **The Linux desktop (`desktop:linux`) has internet access**, through that proxy. The proxy sees the addresses
  you connect to and can read unencrypted traffic. It is at `localhost:8090`, because the proxy accepts that
  name and not `linux.localhost`. The store desktop is at `desktop.localhost`, so browsers keep them apart, and
  the server does not open the store's disk in this mode. So it can reach neither the store's disk nor the
  changes the browser keeps for it.
- **Unkernel's built-in preview is turned off**, in both the server and the page, and old preview service
  workers are removed. It shows guest pages at the desktop's own address, where
  they could read the disk. Chromium in the desktop does not use it.
- By default the desktop downloads its wallpaper from [Lorem Picsum](https://picsum.photos/). Settings can
  turn that off.

## Limits

- **Memory:** the guest can use up to 3584 MiB, and the browser needs more on top. Close what you can.
- **Export, Import and Reset** in Settings give an error, because they would act on the wrong disk.
- **Before suspending the desktop**, close Chromium. Unkernel cannot save a session that is using graphics.
- **A new prepared disk starts without your browser's changes.** They stay with the old disk. To go back to
  it, put its id in `current.json` while the desktop is stopped. To free space, delete old disks from
  `~/.local/share/magento2-unkernel/desktop/`, and delete the site data for `desktop.localhost:8090` in the browser.
- **After a crash**, a start may say that the store or the desktop is locked. Check that it is not running,
  then delete the `lock` file it names.

## Opening the store from elsewhere

None of this is built in or tested:

- **Same computer:** `npm run store` serves `localhost:8089` to any local browser. The store in the desktop
  has no such address.
- **Your own devices:** Unkernel's SDK can join a [Tailscale](https://tailscale.com) network. That needs the
  network on, and the store's base URL and nginx's fixed host changed.
- **A public address:** a tunnel could publish the local store. It needs the same changes, a login in front of
  the store, a private `/admin`, and test data only. The desktop would also need a relay. See
  [domain names](browser-mode.md#is-a-domain-needed).

# Third-party notices

This repository contains original code, under the [MIT license](LICENSE). The one exception is
[`desktop/unkernel-web.patch`](desktop/unkernel-web.patch), which changes a few lines of Unkernel's desktop
and quotes some around them. That code is MIT, Copyright (c) 2026 Pooya Parsa <pooya@pi0.io>. It ships no kernel, no
guest image, no store code and no sample data. These are downloaded on your machine when you run it:

| Component | License | Where it comes from |
| --- | --- | --- |
| [Unkernel](https://github.com/pithings/unkernel) SDK | MIT | npm |
| Unkernel's kernel bundle: Linux, BusyBox and others | GPL-2.0 and others, see its [THIRD-PARTY.md](https://github.com/pithings/unkernel/blob/main/THIRD-PARTY.md) | npm, inside the same package |
| Unkernel's desktop, and the packages it bundles | MIT, and its packages' own licenses, listed on the desktop at `/licenses.md` | GitHub and npm, for `npm run desktop:build` |
| Magento Open Source and its dependencies | OSL-3.0, AFL-3.0 and others, per package | mirror.mage-os.org, in the guest |
| Chromium | BSD-3-Clause and others | Debian mirrors, in the guest |
| Debian guest image | various, per package | Unkernel's GitHub release |
| nginx, PHP, MariaDB, Valkey, Docker, crun | various, per package | Debian mirrors, in the guest |
| OpenSearch | Apache-2.0 | opensearch.org, in the guest |
| BusyBox container image | GPL-2.0 | Docker Hub, in the guest |

Anyone who redistributes the kernel bundle or a guest image has to meet the license terms of the exact
builds they ship, including the GPL's source requirement. This repository redistributes neither. The
one exception is `npm run public:publish`, which publishes a store disk on a website when you run it: see
[the public website's licenses](docs/public-site.md#licenses).

The screenshots show the software above running, with its own logos and theme.

## Trademarks

Magento is a trademark of Adobe. This is an independent project, not affiliated with, endorsed by or
sponsored by Adobe or the Unkernel maintainers. The name is used to say what the software is for.

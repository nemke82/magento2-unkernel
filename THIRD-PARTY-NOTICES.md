# Third-party notices

This repository contains only original code, under the [MIT license](LICENSE). It ships no kernel, no
guest image, no store code and no sample data. These are downloaded on your machine when you run it:

| Component | License | Where it comes from |
| --- | --- | --- |
| [Unkernel](https://github.com/pithings/unkernel) SDK | MIT | npm |
| Unkernel's kernel bundle: Linux, BusyBox and others | GPL-2.0 and others, see its [THIRD-PARTY.md](https://github.com/pithings/unkernel/blob/main/THIRD-PARTY.md) | npm, inside the same package |
| Debian guest image | various, per package | Unkernel's GitHub release |
| nginx, PHP, MariaDB, Valkey, Docker, crun | various, per package | Debian mirrors, in the guest |
| OpenSearch | Apache-2.0 | opensearch.org, in the guest |
| BusyBox container image | GPL-2.0 | Docker Hub, in the guest |

Anyone who redistributes the kernel bundle or a guest image has to meet the license terms of the exact
builds they ship, including the GPL's source requirement. This project redistributes neither.

## Trademarks

Magento is a trademark of Adobe. This is an independent project, not affiliated with, endorsed by or
sponsored by Adobe or the Unkernel maintainers. The name is used to say what the software is for.

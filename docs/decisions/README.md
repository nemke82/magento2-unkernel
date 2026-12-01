# Decisions

## 1. Pin an exact Unkernel release (2026-12-01)

Unkernel changes daily and its SDK is at 0.x. `package.json` names one exact version, the lockfile holds
its hash, and the SDK checks the guest image it downloads against that release. Every evidence file
records the version. An upgrade means running all the probes again.

## 2. Plain Node 24, no build step (2026-12-01)

The SDK needs Node 24, which runs TypeScript with erasable types directly. `tsc` only checks types. There
are no runtime dependencies besides the SDK.

## 3. The compatibility page is generated (2026-12-01)

Probes write evidence, and the page is made from it. CI fails if the two differ. This keeps hopes and
results apart.

## 4. Debian, native packages first (2026-12-01)

Debian 13 has PHP 8.4, nginx, MariaDB and Valkey for arm64, and it is the only Unkernel image with the
Docker setup. Memory is the tightest limit: the shipped kernel has 32-bit memory, so a guest can have at
most 4 GiB, and dockerd and containerd need some of that. Native packages are the default until
measurements show that containers are worth it. This differs from the original plan, which preferred
containers for the supporting services.

## 5. Undocker is a reference only (2026-12-01)

[Undocker](https://github.com/taeold/undocker) runs containers with `unshare` and `chroot`, without
Docker's networking. Upstream's Debian image runs the real Docker Engine, so that is what we test. Undocker's
README says MIT, but the repository has no license file, so we copy none of its code.

## 6. Store code from the public mirror (2026-12-01)

repo.magento.com needs personal keys. `mirror.mage-os.org` serves the same `magento/*` packages without
them, so a probe that uses it can be run by anyone. Results name the exact package and version. This is
Magento Open Source from a mirror, not the Mage-OS distribution (`mage-os/*`).

## 7. Local first, browser-only later (2026-12-01)

See [browser mode](../browser-mode.md).

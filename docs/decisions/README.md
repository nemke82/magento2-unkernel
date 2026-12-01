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

## 7. The whole desktop in a tab (2026-12-01)

The goal is Unkernel's desktop with the store and Chromium inside it, in one tab. We build it from a pinned
release, with a small patch and our own apps, and we do not fork it. Node installs the store. The desktop
then reads a copy of that disk over HTTP, instead of installing a store in the browser. See
[the desktop](../desktop.md).

## 8. Four CPUs and 3 GiB for the store (2026-12-01)

Every service fits in a 3 GiB guest, with about 650 MiB in use. Four CPUs shorten OpenSearch's start, and so
the store's. These numbers come from one laptop.

## 9. Two-factor login stays on (2026-12-01)

The tests log in to the admin the normal way, with a generated one-time code secret. Nothing is turned off
to make them pass.

## 10. Pinned package versions (2026-12-01)

`src/store/composer.lock` names all 624 packages. 398 come from the mirror with a checksum. The 226 from GitHub
are tied to an exact commit, but have no checksum. To update it, make a new lock file with Composer for the
new store version, read what changed, run `composer audit --locked`, and run the d1 probe.

## 11. Speed, but not at any cost (2026-12-01)

Every speedup was measured, and those that made no difference were left out, except downloading OpenSearch
together with the packages, which does no harm. Debian's configuration tool takes a large part of the package
install. We did not replace it, because that would leave Debian's records wrong for later updates.
OpenSearch keeps its scripting module, because the store's code uses it for sorting.

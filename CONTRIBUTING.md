# Contributing

You need Node.js 24 or newer and about 4 GiB of free memory. There is no build step: Node runs the
TypeScript files directly.

```sh
npm ci
npm run check          # types, and that the compatibility page matches the evidence
npm run probe          # lists the probes
npm run probe -- a1    # runs one
npm run compat         # regenerates docs/compatibility.md
```

## Adding a probe

1. Add `probes/<gate><number>-<name>.ts`, which exports a `Probe` whose `id` is its file name.
2. Test what the service does, not that its process exists: run a query, then reboot and read the data back.
3. Pin downloads by version and checksum, and container images by digest.
4. Use `skip()` for anything you did not test. A skip is never a pass.
5. Run it, run `npm run compat`, and commit the evidence file, **including when it fails**.

## Rules

- Do not edit `docs/compatibility.md` or the evidence files by hand.
- Do not document a command or feature as working before a probe shows it working.
- Never commit credentials, customer data or store code.
- Boot guests only through `src/runtime/guest.ts`.
- Write down decisions that are hard to reverse in `docs/decisions/`.

# Security

## What this is not

This is a local development lab. It is not production hosting, and it is not a proven security boundary.
Do not use it to contain hostile code.

- **Store secrets:** the disk images hold the store's encryption key, password hashes and two-factor settings.
  `credentials.json` holds the passwords themselves, in plain text that only your user can read. Use test
  data only, and never share these files. See [the desktop's security notes](docs/desktop.md#security).
- **Network:** a guest with networking on can reach whatever your machine can reach. Egress filtering is
  not implemented, except that the desktop's network is off by default. **Do not import a production store:** nothing here yet stops its cron jobs, webhooks,
  payments or email.
- **Containers:** upstream's Docker setup allows containers every device node and, on the single-CPU
  kernel, ignores `--memory`. Containers in one guest are not strongly isolated from each other.
- **Ports:** forwarded ports listen on the host's `127.0.0.1` only. Any local user or program can open them.
- **Mounts:** no host directory is mounted unless the code asks for it. Writes to a read-write mount
  reach your files at once.
- **Disk images:** they are not encrypted.

## Reporting a vulnerability

Please use **Security → Report a vulnerability** on GitHub rather than a public issue. If the problem is in
Unkernel itself, report it [upstream](https://github.com/pithings/unkernel). Please do not include customer
data or credentials.

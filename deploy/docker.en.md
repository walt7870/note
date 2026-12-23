# Container deployment

Besides the systemd deployment in [`deploy/README.md`](README.md), you can run the note service in a container. The root [`Dockerfile`](../Dockerfile) builds the web app and the server in one go, and [`compose.yaml`](../compose.yaml) keeps all data in a directory mapped from the host. Both methods use the same data directory format, so you can move between them.

中文：[docker.md](docker.md)

## Quick start

Requires Docker 24+ with Compose v2.

```bash
git clone https://github.com/walt7870/note.git && cd note
mkdir -p data
sudo chown 10001:10001 data        # Linux: the container runs as uid/gid 10001 and must be able to write here; skip on Docker Desktop (macOS / Windows)
docker compose up -d --build
curl -fsS http://127.0.0.1:18940/api/v1/health
```

Open `http://127.0.0.1:18940/`. The first build downloads Node and Rust dependencies and compiles, about 5–15 minutes; later rebuilds reuse the dependency cache.

## Create the first admin

The password is read from the terminal twice, without echo, and never appears in arguments or logs:

```bash
docker compose exec -it note note-server user create --email you@example.com --admin
```

Other account commands run the same way:

```bash
docker compose exec note note-server invite create --max-uses 5 --days 7   # invite code
docker compose exec note note-server settings set registration invite      # invite | open | closed
docker compose exec note note-server help                                  # all commands
```

## Data directory

`./data` (change it with `NOTE_DATA` in `.env`) is mounted at `/data` and holds all state:

| Item | Notes |
|---|---|
| `note.db` with `-wal` and `-shm` | SQLite database in WAL mode |
| `attachments/`, `files/` | Images and Files (new files go to S3 when configured) |
| `vault-key` | Vault encryption key, generated on first start. **If it is lost, vault entries cannot be decrypted.** Back it up offline, separately from database backups |
| `signing-secret` | Signing key, generated on first start |
| `backups/` | Suggested place for manual backups (below) |

The image runs as a non-root user with a read-only root filesystem; only `/data` and `/tmp` are writable.

## Configuration

Everything is optional. Copy [`docker.env.example`](docker.env.example) to `.env` in the repository root (ignored by git), fill in the public URL, email, S3 and so on, then run `docker compose up -d`. All options are documented in [`note.env.example`](note.env.example).

- Put passwords (SMTP password, S3 secret key) in separate files inside the data directory, for example `/data/smtp-pass`, mode 600, owned by 10001.
- To serve under a sub-path such as `https://example.com/note/`, set `BASE_PATH=/note`; the health check follows it.
- `HOST`, `PORT`, `NOTE_DATA_DIR` and `WEB_DIST` are fixed by the image; do not override them.

## Reverse proxy

Compose listens on `127.0.0.1:18940` only; terminate HTTPS with nginx, Caddy or similar. nginx example:

```nginx
location / {
    proxy_pass http://127.0.0.1:18940;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    client_max_body_size 20m;
}
# File uploads get a larger limit; keep it in line with NOTE_FILES_MAX_MB
location /api/v1/files/upload {
    proxy_pass http://127.0.0.1:18940;
    proxy_request_buffering off;
    client_max_body_size 1024m;
}
```

For a sub-path setup see [`openresty-location.conf`](openresty-location.conf).

## S3-compatible storage for Files

Files are stored in the data directory by default. To use MinIO, RustFS or another S3-compatible store, set `NOTE_FILES_BACKEND=s3` and the `NOTE_S3_*` options in `.env` (see `docker.env.example`), check, then restart:

```bash
docker compose run --rm note files check-s3
docker compose up -d
```

When the store runs on the same host and the bucket is not publicly reachable, set `NOTE_S3_DOWNLOAD=proxy` so the service streams downloads. Switching only affects new files; existing files are still read from where they are.

## Backup

```bash
docker compose exec note note-server backup /data/backups/note-$(date +%F).db   # online database backup
```

Database backups do not include images and files; `rsync -a data/` elsewhere when needed (keep `vault-key` separately).

## Upgrade and rollback

```bash
docker compose exec note note-server backup /data/backups/pre-upgrade-$(date +%F-%H%M).db
git pull
docker compose up -d --build
```

The schema migrates automatically on start. To roll back, restore the pre-upgrade database backup as well: a newer version may have changed tables that an older one cannot read.

## Migrating from systemd

1. `systemctl stop note`, then copy everything in `/var/lib/note` to the new data directory;
2. `chown -R 10001:10001 <data directory>`;
3. Move the options you need from `/etc/note/note.env` (public URL, email, S3) into `.env`; put password files into the data directory and update their paths;
4. `docker compose up -d`; once the health check passes, sign-in works and vault secrets can be revealed, retire the old service.

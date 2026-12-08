# Deployment (Docker Compose on a shared VPS)

The compose file is written for a server that already runs other projects:

- compose project name `tenant-os`, so containers, networks and volumes are prefixed and do not collide;
- Postgres and Redis have **no host ports**; they are reachable only inside the compose network;
- the web UI binds to `127.0.0.1:${TOS_WEB_PORT}` (default 3100), meant to sit behind the reverse proxy you already use (Nginx, Caddy, Traefik) which terminates TLS.

## Steps

```bash
git clone https://github.com/timeless280602-star/cashier tenant-os && cd tenant-os
cp .env.example .env
# fill in: every *_PASSWORD (use `openssl rand -hex 16`; they are embedded in URLs, so hex only),
# MFA_ENCRYPTION_KEY (`openssl rand -hex 32`), WEB_ORIGIN (e.g. https://pos.example.com),
# SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD, TOS_WEB_PORT (a free port)
docker compose up -d --build --wait
```

The `migrate` service applies migrations and the seed, then exits; `api` waits for it.

Reverse proxy example (Nginx):

```nginx
server {
  server_name pos.example.com;
  location / {
    proxy_pass http://127.0.0.1:3100;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
  }
  # listen 443 ssl; certificates managed by your existing setup
}
```

`COOKIE_SECURE` must stay `true` behind HTTPS. `MFA_ENCRYPTION_KEY` must never change after users enable MFA (their secrets are encrypted with it); store it with your other secrets.

Phase 2 adds:

- `PAYMENT_PROVIDER` (`none` by default). `none` means cash only on the POS; QRIS/card buttons stay hidden. `mock` is a signed test gateway for development and is refused when `NODE_ENV=production`. A real provider adapter is added once the provider is chosen.
- `MEDIA_DIR` (`/data/media` in compose, on the `media` volume): menu photos. Include this volume in backups.

## Updating

```bash
git pull && docker compose up -d --build --wait
```

## Not done yet

- Production deploy has not been performed. It needs your go-ahead.
- Automated backups, monitoring and log shipping are Phase 9.
- The API image is ~750 MB compressed because it carries the workspace's dependencies; slimming it is a later optimisation.

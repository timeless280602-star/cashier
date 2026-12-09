#!/usr/bin/env bash
# First-time setup: writes .env with fresh random secrets. Run once from the repo root.
#   bash infra/scripts/init-env.sh
# It never overwrites an existing .env (MFA_ENCRYPTION_KEY must not change once people use MFA or gateways).
set -euo pipefail
cd "$(dirname "$0")/../.."
if [ -f .env ]; then echo ".env sudah ada; tidak ditimpa. Hapus dulu bila memang ingin membuat ulang." >&2; exit 1; fi
command -v openssl >/dev/null || { echo "openssl belum terpasang (apt install openssl)" >&2; exit 1; }
hex() { openssl rand -hex "$1"; }

read -rp "Domain aplikasi (mis. pos.namacafe.com): " DOMAIN
read -rp "Email super admin platform: " ADMIN_EMAIL
read -rp "Port lokal untuk web (bebas & belum dipakai, default 3100): " PORT
PORT=${PORT:-3100}
ADMIN_PASSWORD=$(hex 12)

cat > .env <<ENV
# Generated $(date -u +%Y-%m-%dT%H:%M:%SZ) by infra/scripts/init-env.sh. Keep private; back it up with your other secrets.
POSTGRES_PASSWORD=$(hex 16)
TOS_DB_NAME=tenant_os
TOS_OWNER_PASSWORD=$(hex 16)
TOS_APP_PASSWORD=$(hex 16)
TOS_SYSTEM_PASSWORD=$(hex 16)
WEB_ORIGIN=https://${DOMAIN}
PUBLIC_URL=https://${DOMAIN}
COOKIE_SECURE=true
TRUST_PROXY=true
# encrypts MFA secrets and payment-gateway keys: NEVER change it after go-live
MFA_ENCRYPTION_KEY=$(hex 32)
SESSION_IDLE_HOURS=12
SESSION_ABSOLUTE_DAYS=14
DEVICE_SESSION_HOURS=16
PAYMENT_ALLOW_MOCK=false
SEED_ADMIN_EMAIL=${ADMIN_EMAIL}
SEED_ADMIN_PASSWORD=${ADMIN_PASSWORD}
SEED_DEMO=0
SEED_DEMO_PASSWORD=
TOS_WEB_PORT=${PORT}
ENV
chmod 600 .env
echo
echo ".env dibuat (izin 600)."
echo "Login super admin: ${ADMIN_EMAIL} / ${ADMIN_PASSWORD}"
echo "Simpan password ini sekarang (juga ada di .env), lalu ganti setelah login pertama."

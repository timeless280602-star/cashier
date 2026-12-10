#!/usr/bin/env bash
# Restore a backup made by backup.sh. STOPS the app, REPLACES the database, then starts it again.
#   bash infra/scripts/restore.sh /var/backups/tenant-os/db-YYYYMMDD-HHMMSS.dump [/var/backups/tenant-os/media-....tar.gz]
set -euo pipefail
cd "$(dirname "$0")/../.."
DUMP=${1:?file .dump wajib}; MEDIA=${2:-}
[ -f "$DUMP" ] || { echo "Tidak ada file $DUMP" >&2; exit 1; }
DB=$(grep -E '^TOS_DB_NAME=' .env | cut -d= -f2-); DB=${DB:-tenant_os}
read -rp "Ini akan MENGGANTI seluruh database '$DB' dengan $DUMP. Ketik RESTORE untuk lanjut: " OK
[ "$OK" = "RESTORE" ] || { echo "Batal."; exit 1; }
docker compose stop web api
docker compose exec -T postgres pg_restore -U postgres -d "$DB" --clean --if-exists --single-transaction < "$DUMP"
if [ -n "$MEDIA" ]; then
  docker compose run --rm --no-deps -T --entrypoint sh api -c 'tar -C /data/media -xzf -' < "$MEDIA"
fi
docker compose up -d --wait api web
echo "Restore selesai. Cek: buka aplikasi, login, lihat Ringkasan dan Pesanan terakhir."

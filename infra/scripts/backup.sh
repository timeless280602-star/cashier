#!/usr/bin/env bash
# Backup: database (pg_dump custom format) + uploaded images (media volume). Run from the repo root.
#   bash infra/scripts/backup.sh [/var/backups/tenant-os]
# Cron (every night 02:30, keep 14 days):
#   30 2 * * * cd /opt/tenant-os && bash infra/scripts/backup.sh >> /var/log/tenant-os-backup.log 2>&1
set -euo pipefail
cd "$(dirname "$0")/../.."
DEST=${1:-/var/backups/tenant-os}
KEEP_DAYS=${KEEP_DAYS:-14}
DB=$(grep -E '^TOS_DB_NAME=' .env | cut -d= -f2-); DB=${DB:-tenant_os}
TS=$(date +%Y%m%d-%H%M%S)
mkdir -p "$DEST"; chmod 700 "$DEST"
docker compose exec -T postgres pg_dump -U postgres -d "$DB" -Fc > "$DEST/db-$TS.dump.part"
# a dump that pg_restore cannot list is not a backup
docker compose exec -T postgres pg_restore --list < "$DEST/db-$TS.dump.part" > /dev/null
mv "$DEST/db-$TS.dump.part" "$DEST/db-$TS.dump"
docker compose exec -T api tar -C /data/media -cf - . | gzip > "$DEST/media-$TS.tar.gz"
find "$DEST" -maxdepth 1 \( -name 'db-*.dump' -o -name 'media-*.tar.gz' \) -mtime +"$KEEP_DAYS" -delete
echo "$(date -Is) backup ok: $DEST/db-$TS.dump ($(du -h "$DEST/db-$TS.dump" | cut -f1)), media-$TS.tar.gz"
# Copy $DEST off this server too (another VPS, S3/R2, Google Drive via rclone): a backup on the same disk dies with it.

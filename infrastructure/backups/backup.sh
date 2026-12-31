#!/bin/sh
# Sauvegarde quotidienne PostgreSQL de Zouplin (format custom compressé) avec rotation.
set -eu
DIR=/backups/dumps
mkdir -p "$DIR"
STAMP=$(date -u +%Y%m%d-%H%M%S)
FILE="$DIR/velox-$STAMP.dump"
pg_dump --format=custom --compress=9 --no-owner --file="$FILE.part"
mv "$FILE.part" "$FILE"
echo "[velox-backup] $(date -u) sauvegarde créée : $FILE ($(du -h "$FILE" | cut -f1))"
find "$DIR" -name 'velox-*.dump' -mtime +"${BACKUP_KEEP_DAYS:-14}" -delete

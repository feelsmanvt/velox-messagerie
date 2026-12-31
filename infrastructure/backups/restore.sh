#!/bin/sh
# Restauration d'une sauvegarde Zouplin (ÉCRASE la base actuelle).
# Utilisation : docker compose run --rm backup sh /backups/restore.sh /backups/dumps/velox-AAAAMMJJ-HHMMSS.dump
set -eu
FILE="${1:?Indiquez le fichier .dump à restaurer}"
echo "Restauration de $FILE dans la base $PGDATABASE (les données actuelles seront remplacées)…"
pg_restore --clean --if-exists --no-owner --single-transaction --dbname="$PGDATABASE" "$FILE"
# Les sessions de la sauvegarde peuvent inclure des jetons révoqués depuis (déconnexion, vol, bot
# réinitialisé) : on les révoque toutes, chacun se reconnecte.
psql --dbname="$PGDATABASE" -v ON_ERROR_STOP=1 -c "UPDATE sessions SET revoked = TRUE WHERE NOT revoked;"
echo "Restauration terminée. Toutes les sessions ont été révoquées : tout le monde doit se reconnecter."

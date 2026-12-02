#!/bin/sh
# Start kontenera: w Cloudronie dane sa w /app/data, poza nim w /data (DATA_DIR).
# Kontener startuje jako root tylko po to, zeby ustawic wlasciciela katalogu danych,
# potem aplikacja dziala jako uzytkownik "node".
set -e

if [ -n "$CLOUDRON_APP_ORIGIN" ]; then
  export DATA_DIR=/app/data
fi
DATA_DIR="${DATA_DIR:-/data}"
export DATA_DIR

if [ "$(id -u)" = "0" ]; then
  mkdir -p "$DATA_DIR"
  chown -R node:node "$DATA_DIR"
  exec setpriv --reuid=node --regid=node --init-groups node /app/src/server.js
fi
exec node /app/src/server.js

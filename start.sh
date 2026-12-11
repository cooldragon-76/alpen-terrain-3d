#!/usr/bin/env sh
set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
cd "$SCRIPT_DIR"

if command -v python3 >/dev/null 2>&1; then
  PYTHON_BIN="python3"
elif command -v python >/dev/null 2>&1; then
  PYTHON_BIN="python"
else
  printf '%s\n' "Fehler: Python 3 wurde nicht gefunden. Bitte Python 3 installieren." >&2
  exit 1
fi

PORT="${PORT:-8102}"
printf '%s\n' "ALPEN 3D - Lokaler Start"
printf '%s\n' "Verzeichnis: ${SCRIPT_DIR}"
printf '%s\n' "Adresse:     http://127.0.0.1:${PORT}"

exec "$PYTHON_BIN" server.py --port "$PORT" --open

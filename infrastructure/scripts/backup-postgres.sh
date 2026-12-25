#!/usr/bin/env bash
set -euo pipefail

# Creates a timestamped PostgreSQL custom-format backup with SHA-256 checksum.
BACKUP_DIR="${BACKUP_DIR:-./backups}"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT_FILE="${BACKUP_DIR}/mirro-${TIMESTAMP}.dump"

if [[ -z "${DATABASE_URL:-}" ]]; then
  echo "Error: DATABASE_URL must be set." >&2
  exit 1
fi

mkdir -p "${BACKUP_DIR}"
pg_dump --format=custom --no-owner --no-acl --dbname="${DATABASE_URL}" --file="${OUT_FILE}"
sha256sum "${OUT_FILE}" > "${OUT_FILE}.sha256"

echo "Backup created: ${OUT_FILE}"
echo "Checksum written: ${OUT_FILE}.sha256"

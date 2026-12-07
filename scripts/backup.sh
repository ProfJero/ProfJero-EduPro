#!/usr/bin/env bash
# Back up a ProfJero EduPro Supabase database (schema + data) to dated files OUTSIDE the repo.
#
# Usage:
#   SUPABASE_DB_URL='postgresql://postgres.<ref>:<password>@aws-0-eu-west-1.pooler.supabase.com:5432/postgres' \
#     scripts/backup.sh [production|staging]
#
#   Get the connection string from Supabase → Project settings → Database → Connection string
#   ("Session pooler", port 5432). Never commit it. The password stays on your computer.
#
# Writes to $BACKUP_DIR (default ~/profjero-backups):
#   <target>-<YYYY-MM-DD_HHMM>-schema.sql   tables, functions, policies
#   <target>-<YYYY-MM-DD_HHMM>-data.sql     all rows (COPY format)
#   <target>-<YYYY-MM-DD_HHMM>-roles.sql    database roles
# Needs the Supabase CLI (`npx supabase` works) and Docker running, or a CLI version with --use-copy support.
set -euo pipefail

TARGET="${1:-production}"
case "$TARGET" in production|staging) ;; *) echo "Usage: scripts/backup.sh [production|staging]" >&2; exit 2 ;; esac
: "${SUPABASE_DB_URL:?Set SUPABASE_DB_URL to the $TARGET database connection string (see the comment at the top).}"

BACKUP_DIR="${BACKUP_DIR:-$HOME/profjero-backups}"
REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
case "$(cd "$BACKUP_DIR" 2>/dev/null && pwd || echo "$BACKUP_DIR")" in
  "$REPO_DIR"*) echo "Refusing to write backups inside the repository ($BACKUP_DIR)." >&2; exit 2 ;;
esac
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

STAMP="$(date +%Y-%m-%d_%H%M)"
BASE="$BACKUP_DIR/$TARGET-$STAMP"
SUPABASE="${SUPABASE_CLI:-npx --yes supabase}"

echo "Backing up $TARGET to $BASE-*.sql …"
$SUPABASE db dump --db-url "$SUPABASE_DB_URL" -f "$BASE-roles.sql" --role-only
$SUPABASE db dump --db-url "$SUPABASE_DB_URL" -f "$BASE-schema.sql"
$SUPABASE db dump --db-url "$SUPABASE_DB_URL" -f "$BASE-data.sql" --data-only --use-copy
chmod 600 "$BASE"-*.sql

for f in "$BASE"-roles.sql "$BASE"-schema.sql "$BASE"-data.sql; do
  [ -s "$f" ] || { echo "Backup file is empty: $f" >&2; exit 1; }
done
echo "Done:"
ls -lh "$BASE"-*.sql
echo "Keep these files private (they contain learners' data). Restore guide: docs/DEPLOYMENT.md → Backups."

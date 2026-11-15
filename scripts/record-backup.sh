#!/usr/bin/env bash
# Writes the time and name of the latest backup into the database, for the
# Backup screen. This small write also counts as activity, so the free
# Supabase project is not paused.
set -euo pipefail
: "${SUPABASE_DB_URL:?Set SUPABASE_DB_URL}"
NAME="${1:?Give the backup name}"
AT="${2:?Give the backup time (ISO 8601)}"
psql "$SUPABASE_DB_URL" --no-psqlrc -v ON_ERROR_STOP=1 -v name="$NAME" -v at="$AT" <<'SQL'
update public.settings set value = jsonb_build_object('name', :'name', 'at', :'at') where key = 'last_backup';
SQL

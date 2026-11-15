#!/usr/bin/env bash
# Installs the PostgreSQL client tools whose version matches the database
# server (pg_dump refuses to dump a newer server). For Ubuntu GitHub runners.
set -euo pipefail
: "${SUPABASE_DB_URL:?Set SUPABASE_DB_URL}"
MAJOR="$(psql "$SUPABASE_DB_URL" --no-psqlrc -tAc 'show server_version_num' | cut -c1-2)"
echo "Database server is PostgreSQL $MAJOR"
sudo apt-get update -qq
sudo apt-get install -y -qq postgresql-common >/dev/null
sudo /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y >/dev/null
sudo apt-get install -y -qq "postgresql-client-$MAJOR" >/dev/null
echo "/usr/lib/postgresql/$MAJOR/bin" >> "$GITHUB_PATH"
"/usr/lib/postgresql/$MAJOR/bin/pg_dump" --version

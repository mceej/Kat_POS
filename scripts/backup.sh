#!/usr/bin/env bash
# Makes one backup folder from the live database:
#   business-data.sql.gz  products, stock, sales, refunds and settings, used by the in-app Restore
#   full-backup.tar.gz    everything (roles, structure, all data incl. sign-in accounts) for rebuilding a project
# Usage: SUPABASE_DB_URL=... scripts/backup.sh <output-folder>
set -euo pipefail
: "${SUPABASE_DB_URL:?Set SUPABASE_DB_URL to the session pooler connection string}"
OUT="${1:?Give an output folder}"
mkdir -p "$OUT/full"

# Tables replaced by an in-app restore. Users, stores and the audit log are never rewound.
TABLES=(categories products stock sales sale_items refunds refund_items stock_movements settings
        suppliers purchases purchase_items product_costs sale_item_costs)
args=()
for t in "${TABLES[@]}"; do args+=("--table=public.$t"); done

echo "Dumping business data…"
pg_dump "$SUPABASE_DB_URL" --data-only --no-owner --no-privileges "${args[@]}" | gzip -9 > "$OUT/business-data.sql.gz"

if command -v supabase >/dev/null 2>&1; then
  echo "Dumping the full database with the Supabase CLI…"
  supabase db dump --remote="$SUPABASE_DB_URL" -f "$OUT/full/roles.sql" --role-only
  supabase db dump --remote="$SUPABASE_DB_URL" -f "$OUT/full/schema.sql"
  supabase db dump --remote="$SUPABASE_DB_URL" -f "$OUT/full/data.sql" --data-only --use-copy \
    -x "storage.buckets_vectors" -x "storage.vector_indexes"
else
  echo "Supabase CLI not found; the full backup contains business data only." >&2
fi
cp "$OUT/business-data.sql.gz" "$OUT/full/"
tar -czf "$OUT/full-backup.tar.gz" -C "$OUT" full
rm -rf "$OUT/full"
ls -la "$OUT"

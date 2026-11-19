#!/usr/bin/env bash
# Replaces products, stock, sales, refunds and settings with a backup, in one
# all-or-nothing transaction. Users, stores (and their receipt counters) and the
# audit log are left alone, so receipt numbers are never reused.
# Usage: SUPABASE_DB_URL=... scripts/restore.sh <business-data.sql.gz> <backup-name> [requested-by-user-id]
set -euo pipefail
: "${SUPABASE_DB_URL:?Set SUPABASE_DB_URL}"
FILE="${1:?Give the business-data.sql.gz file}"
NAME="${2:?Give the backup name}"
BY="${3:-}"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

gunzip -c "$FILE" > "$WORK/data.sql"
cat > "$WORK/restore.sql" <<SQL
\set ON_ERROR_STOP on
set local app.restoring = 'on';
$( [ -n "${RESTORE_SKIP_LINK_CHECKS:-}" ] && echo "set local session_replication_role = replica;" )
truncate public.sale_item_costs, public.refund_items, public.refunds, public.stock_movements,
         public.purchase_items, public.purchases, public.suppliers, public.product_costs,
         public.sale_items, public.sales, public.stock, public.products, public.categories, public.settings;
\i $WORK/data.sql
-- Stock rows for any product or store the backup did not know about.
insert into public.stock (branch_id, product_id)
  select b.id, p.id from public.branches b cross join public.products p
  on conflict do nothing;
insert into public.audit_log (user_id, action, table_name, record_id, new_values)
  values (nullif(:'by', '')::uuid, 'backup_restore', 'backups', :'name', '{"status": "completed"}');
SQL

echo "Restoring ${NAME}..."
psql "$SUPABASE_DB_URL" --no-psqlrc --single-transaction -v ON_ERROR_STOP=1 -v by="$BY" -v name="$NAME" -f "$WORK/restore.sql"
echo "Restore complete."

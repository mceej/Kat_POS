-- Purchases: buying stock to resell, product costs and profit.
-- See docs/Purchases-Feature-Plan.md. Costs are visible to managers and
-- administrators only, so they live in their own tables.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table public.suppliers (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (length(btrim(name)) between 1 and 120),
  phone      text not null default '' check (length(phone) <= 40),
  notes      text not null default '' check (length(notes) <= 500),
  is_active  boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index suppliers_name_key on public.suppliers (lower(name));

alter table public.branches add column last_purchase_no bigint not null default 0;

create table public.purchases (
  id            uuid primary key,          -- made by the device, so a retry is recognised
  purchase_no   bigint not null,
  branch_id     uuid not null references public.branches (id),
  supplier_id   uuid references public.suppliers (id),
  supplier_ref  text check (length(supplier_ref) <= 100),
  purchase_date date not null,
  total_cost    numeric(12, 2) not null default 0 check (total_cost >= 0),
  notes         text not null default '' check (length(notes) <= 500),
  status        text not null default 'completed' check (status in ('completed', 'voided')),
  created_by    uuid not null references public.profiles (id),
  created_at    timestamptz not null default now(),
  voided_at     timestamptz,
  voided_by     uuid references public.profiles (id),
  void_reason   text,
  unique (branch_id, purchase_no)
);
create index purchases_date_idx on public.purchases (purchase_date desc);
create index purchases_supplier_idx on public.purchases (supplier_id);

create table public.purchase_items (
  id           uuid primary key default gen_random_uuid(),
  purchase_id  uuid not null references public.purchases (id),
  line_no      integer not null,
  product_id   uuid not null references public.products (id),
  product_name text not null,
  sku          text not null,
  packs        integer not null check (packs > 0),
  pack_size    integer not null default 1 check (pack_size between 1 and 100000),
  quantity     integer not null check (quantity > 0),          -- single units: packs x pack_size
  unit_cost    numeric(12, 4) not null check (unit_cost >= 0),
  line_cost    numeric(12, 2) not null check (line_cost >= 0), -- what the invoice says for this line
  unique (purchase_id, line_no)
);
create index purchase_items_product_idx on public.purchase_items (product_id);

-- The current cost of each product: a moving average of what was paid.
create table public.product_costs (
  product_id        uuid primary key references public.products (id) on delete cascade,
  avg_cost          numeric(12, 4) not null check (avg_cost >= 0),
  last_cost         numeric(12, 4) check (last_cost >= 0),
  last_purchased_at timestamptz,
  updated_at        timestamptz not null default now()
);

-- What each sold line cost at the moment of sale.
create table public.sale_item_costs (
  sale_item_id uuid primary key references public.sale_items (id),
  unit_cost    numeric(12, 4) not null check (unit_cost >= 0)
);

alter table public.stock_movements drop constraint stock_movements_type_check;
alter table public.stock_movements add constraint stock_movements_type_check
  check (type in ('sale', 'void', 'refund', 'receive', 'adjust', 'count', 'purchase', 'purchase_void'));
alter table public.stock_movements add column purchase_id uuid references public.purchases (id);

insert into public.settings (key, value) values ('default_markup_percent', '25');

-- ---------------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------------

create trigger suppliers_touch before update on public.suppliers
  for each row execute function public.touch_updated_at();
create trigger suppliers_audit after insert or update on public.suppliers
  for each row execute function public.audit_row();

-- Counters only move forward, including the new purchase counter.
create or replace function public.branches_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.last_receipt_no < old.last_receipt_no or new.last_refund_no < old.last_refund_no
     or new.last_purchase_no < old.last_purchase_no then
    raise exception 'Receipt counters cannot go backwards';
  end if;
  return new;
end $$;

create function public.settings_validate_markup() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.key = 'default_markup_percent'
     and (jsonb_typeof(new.value) <> 'number' or (new.value #>> '{}')::numeric not between 0 and 1000) then
    raise exception 'The markup must be a number between 0 and 1000';
  end if;
  return new;
end $$;
create trigger settings_validate_markup before insert or update on public.settings
  for each row execute function public.settings_validate_markup();

-- Every sale line remembers the product's cost at that moment. A trigger keeps
-- checkout itself unchanged.
create function public.sale_items_record_cost() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_restoring() then
    insert into public.sale_item_costs (sale_item_id, unit_cost)
    select new.id, c.avg_cost from public.product_costs c where c.product_id = new.product_id;
  end if;
  return new;
end $$;
create trigger sale_items_record_cost after insert on public.sale_items
  for each row execute function public.sale_items_record_cost();

-- ---------------------------------------------------------------------------
-- Stock report: now with cost (empty for cashiers, who cannot read costs)
-- ---------------------------------------------------------------------------

create or replace view public.stock_report with (security_invoker = true) as
select
  p.id              as product_id,
  p.sku,
  p.barcode,
  p.name,
  p.price,
  p.low_stock_level,
  p.is_active,
  c.id              as category_id,
  c.name            as category_name,
  s.branch_id,
  s.quantity,
  s.quantity <= p.low_stock_level as is_low,
  (s.quantity * p.price)::numeric(14, 2) as retail_value,
  s.updated_at,
  pc.avg_cost,
  pc.last_cost,
  (s.quantity * pc.avg_cost)::numeric(14, 2) as value_at_cost
from public.products p
join public.stock s on s.product_id = p.id
left join public.categories c on c.id = p.category_id
left join public.product_costs pc on pc.product_id = p.id;

-- ---------------------------------------------------------------------------
-- Security rules
-- ---------------------------------------------------------------------------

alter table public.suppliers       enable row level security;
alter table public.purchases       enable row level security;
alter table public.purchase_items  enable row level security;
alter table public.product_costs   enable row level security;
alter table public.sale_item_costs enable row level security;

revoke all on public.suppliers, public.purchases, public.purchase_items, public.product_costs,
              public.sale_item_costs, public.stock_report from anon, authenticated;
grant select on public.suppliers, public.purchases, public.purchase_items, public.product_costs,
                public.sale_item_costs, public.stock_report to authenticated;
grant insert (name, phone, notes, is_active), update (name, phone, notes, is_active)
  on public.suppliers to authenticated;

create policy suppliers_read on public.suppliers for select to authenticated using ((select public.is_manager()));
create policy suppliers_add on public.suppliers for insert to authenticated with check ((select public.is_manager()));
create policy suppliers_edit on public.suppliers for update to authenticated
  using ((select public.is_manager())) with check ((select public.is_manager()));
create policy purchases_read on public.purchases for select to authenticated using ((select public.is_manager()));
create policy purchase_items_read on public.purchase_items for select to authenticated using ((select public.is_manager()));
create policy product_costs_read on public.product_costs for select to authenticated using ((select public.is_manager()));
create policy sale_item_costs_read on public.sale_item_costs for select to authenticated using ((select public.is_manager()));

-- ---------------------------------------------------------------------------
-- Functions
-- ---------------------------------------------------------------------------

create function public._purchase_json(p_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select to_jsonb(pu)
    || jsonb_build_object(
         'supplier_name', s.name,
         'created_by_name', pr.full_name,
         'items', coalesce((select jsonb_agg(to_jsonb(i) order by i.line_no)
                            from public.purchase_items i where i.purchase_id = pu.id), '[]'::jsonb))
  from public.purchases pu
  join public.profiles pr on pr.id = pu.created_by
  left join public.suppliers s on s.id = pu.supplier_id
  where pu.id = p_id
$$;

-- p_purchase = {
--   "id": uuid made by the device, "supplier_id": uuid | null, "supplier_ref": text,
--   "purchase_date": "yyyy-mm-dd" (default today), "notes": text,
--   "items": [{
--     "product_id": uuid,                      -- an existing product, or
--     "new_product": {"name", "sku", "barcode", "category_id", "price", "low_stock_level"},
--     "packs": int, "pack_size": int (default 1),
--     "line_cost": number,                     -- what was paid for this line
--     "new_price": number | null               -- optionally update the selling price
--   }, ...]
-- }
create function public.record_purchase(p_purchase jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid      uuid := auth.uid();
  v_branch   uuid := public.app_branch();
  v_id       uuid;
  v_supplier uuid;
  v_date     date;
  v_ref      text := nullif(btrim(coalesce(p_purchase ->> 'supplier_ref', '')), '');
  v_notes    text := btrim(coalesce(p_purchase ->> 'notes', ''));
  v_no       bigint;
  v_total    numeric(12, 2) := 0;
  v_item     record;
  v_np       jsonb;
  v_product  public.products;
  v_seen     uuid[] := '{}';
  v_packs    integer;
  v_size     integer;
  v_qty      integer;
  v_line     numeric(12, 2);
  v_unit     numeric(12, 4);
  v_cur_qty  integer;
  v_cur_avg  numeric(12, 4);
  v_new_avg  numeric(12, 4);
  v_after    integer;
  v_price    numeric(12, 2);
  v_sku      text;
  v_count    integer;
begin
  if not public.is_manager() then
    perform public._fail('NOT_ALLOWED', 'Only a manager or administrator can record purchases.');
  end if;

  begin
    v_id := (p_purchase ->> 'id')::uuid;
    v_supplier := nullif(p_purchase ->> 'supplier_id', '')::uuid;
    v_date := coalesce(nullif(p_purchase ->> 'purchase_date', '')::date, public.business_today());
  exception when others then
    perform public._fail('INVALID', 'The purchase data is not valid.');
  end;
  if v_id is null then
    perform public._fail('INVALID', 'The purchase has no id.');
  end if;
  if v_date > public.business_today() then
    perform public._fail('INVALID', 'The purchase date cannot be in the future.');
  end if;
  if length(v_ref) > 100 or length(v_notes) > 500 then
    perform public._fail('INVALID', 'The invoice number or notes are too long.');
  end if;

  perform 1 from public.branches where id = v_branch for update;
  if exists (select 1 from public.purchases where id = v_id) then
    return public._purchase_json(v_id);  -- a retry of a purchase that was already saved
  end if;

  if v_supplier is not null and not exists (select 1 from public.suppliers where id = v_supplier and is_active) then
    perform public._fail('INVALID', 'That supplier is not in the list, or is inactive.');
  end if;
  if jsonb_typeof(p_purchase -> 'items') <> 'array' then
    perform public._fail('INVALID', 'Add at least one item.');
  end if;
  v_count := jsonb_array_length(p_purchase -> 'items');
  if v_count = 0 then
    perform public._fail('INVALID', 'Add at least one item.');
  elsif v_count > 300 then
    perform public._fail('INVALID', 'A purchase can have at most 300 lines.');
  end if;

  update public.branches set last_purchase_no = last_purchase_no + 1
   where id = v_branch returning last_purchase_no into v_no;
  insert into public.purchases (id, purchase_no, branch_id, supplier_id, supplier_ref, purchase_date, notes, created_by)
  values (v_id, v_no, v_branch, v_supplier, v_ref, v_date, v_notes, v_uid);

  for v_item in select value as l, ordinality as n from jsonb_array_elements(p_purchase -> 'items') with ordinality
  loop
    begin
      v_packs := (v_item.l ->> 'packs')::integer;
      v_size := coalesce(nullif(v_item.l ->> 'pack_size', '')::integer, 1);
      v_line := round((v_item.l ->> 'line_cost')::numeric, 2);
      v_price := nullif(v_item.l ->> 'new_price', '')::numeric;
    exception when others then
      perform public._fail('INVALID', format('Line %s: quantities must be whole numbers and the cost a number.', v_item.n));
    end;
    if v_packs is null or v_packs <= 0 or v_size < 1 or v_size > 100000 or v_packs::bigint * v_size > 10000000 then
      perform public._fail('INVALID', format('Line %s: enter a quantity above zero.', v_item.n));
    end if;
    if v_line is null or v_line < 0 or v_line > 99999999 then
      perform public._fail('INVALID', format('Line %s: enter what was paid (zero or more).', v_item.n));
    end if;
    if v_price is not null and (v_price < 0 or v_price > 9999999) then
      perform public._fail('INVALID', format('Line %s: the selling price is not valid.', v_item.n));
    end if;
    v_qty := v_packs * v_size;
    v_unit := round(v_line / v_qty, 4);

    -- The product: an existing one, or a new one created as part of this purchase.
    if v_item.l ? 'new_product' and jsonb_typeof(v_item.l -> 'new_product') = 'object' then
      v_np := v_item.l -> 'new_product';
      v_sku := nullif(btrim(coalesce(v_np ->> 'sku', '')), '');
      if v_sku is null then
        loop  -- a short, readable code nobody else uses
          v_sku := 'P-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));
          exit when not exists (select 1 from public.products where lower(sku) = lower(v_sku));
        end loop;
      end if;
      begin
        insert into public.products (sku, barcode, name, description, category_id, price, low_stock_level)
        values (v_sku,
                nullif(btrim(coalesce(v_np ->> 'barcode', '')), ''),
                btrim(coalesce(v_np ->> 'name', '')),
                '',
                nullif(v_np ->> 'category_id', '')::uuid,
                round(coalesce(v_price, (v_np ->> 'price')::numeric), 2),
                coalesce(nullif(v_np ->> 'low_stock_level', '')::integer,
                         public.setting_text('default_low_stock_level')::integer, 5))
        returning * into v_product;
      exception
        when unique_violation then
          perform public._fail('DUPLICATE', format('Line %s: another product already uses that SKU or barcode.', v_item.n));
        when check_violation or not_null_violation or invalid_text_representation or foreign_key_violation then
          perform public._fail('INVALID', format('Line %s: the new product needs a name, a selling price, and a SKU or barcode without spaces.', v_item.n));
      end;
      v_price := null;  -- already set on the new product
    else
      begin
        select * into v_product from public.products where id = (v_item.l ->> 'product_id')::uuid for update;
      exception when others then
        perform public._fail('INVALID', format('Line %s: choose a product.', v_item.n));
      end;
      if v_product.id is null then
        perform public._fail('PRODUCT_NOT_FOUND', format('Line %s: that product no longer exists.', v_item.n));
      end if;
    end if;

    if v_product.id = any (v_seen) then
      perform public._fail('INVALID', format('%s appears twice. Put it on one line.', v_product.name));
    end if;
    v_seen := v_seen || v_product.id;

    -- Blend the new cost into the average before the stock goes up.
    insert into public.stock (branch_id, product_id) values (v_branch, v_product.id) on conflict do nothing;
    select quantity into v_cur_qty from public.stock
     where branch_id = v_branch and product_id = v_product.id for update;
    select avg_cost into v_cur_avg from public.product_costs where product_id = v_product.id for update;
    if v_cur_avg is null or v_cur_qty <= 0 then
      v_new_avg := v_unit;
    else
      v_new_avg := round((v_cur_qty * v_cur_avg + v_line) / (v_cur_qty + v_qty), 4);
    end if;
    insert into public.product_costs (product_id, avg_cost, last_cost, last_purchased_at, updated_at)
    values (v_product.id, v_new_avg, v_unit, now(), now())
    on conflict (product_id) do update
      set avg_cost = excluded.avg_cost, last_cost = excluded.last_cost,
          last_purchased_at = excluded.last_purchased_at, updated_at = excluded.updated_at;

    update public.stock set quantity = quantity + v_qty, updated_at = now()
     where branch_id = v_branch and product_id = v_product.id
    returning quantity into v_after;
    insert into public.stock_movements (branch_id, product_id, change, quantity_after, type, reason, purchase_id, user_id)
    values (v_branch, v_product.id, v_qty, v_after, 'purchase',
            'Purchase #' || lpad(v_no::text, 6, '0'), v_id, v_uid);

    if v_price is not null and v_price <> v_product.price then
      update public.products set price = round(v_price, 2) where id = v_product.id;  -- logged by the audit trigger
    end if;

    insert into public.purchase_items (purchase_id, line_no, product_id, product_name, sku, packs, pack_size, quantity, unit_cost, line_cost)
    values (v_id, v_item.n, v_product.id, v_product.name, v_product.sku, v_packs, v_size, v_qty, v_unit, v_line);
    v_total := v_total + v_line;
  end loop;

  update public.purchases set total_cost = v_total where id = v_id;

  insert into public.audit_log (user_id, action, table_name, record_id, new_values)
  values (v_uid, 'record_purchase', 'purchases', v_id::text,
          jsonb_build_object('purchase_no', v_no, 'total_cost', v_total, 'lines', v_count, 'supplier_ref', v_ref));

  return public._purchase_json(v_id);
end $$;

-- Cancels a purchase entered by mistake, while all of its stock is still on hand.
create function public.void_purchase(p_id uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid     uuid := auth.uid();
  v_reason  text := btrim(coalesce(p_reason, ''));
  v_p       public.purchases;
  v_item    record;
  v_cur_avg numeric(12, 4);
  v_left    integer;
  v_after   integer;
begin
  if not public.is_manager() then
    perform public._fail('NOT_ALLOWED', 'Only a manager or administrator can void a purchase.');
  end if;
  if length(v_reason) < 3 or length(v_reason) > 300 then
    perform public._fail('INVALID', 'Give a reason (3 to 300 characters).');
  end if;
  select * into v_p from public.purchases where id = p_id;
  if not found then
    perform public._fail('NOT_FOUND', 'Purchase not found.');
  end if;

  perform 1 from public.branches where id = v_p.branch_id for update;
  select * into v_p from public.purchases where id = p_id for update;
  if v_p.status = 'voided' then
    return public._purchase_json(p_id);
  end if;

  -- First check every line, so nothing changes unless all of it can be undone.
  for v_item in
    select i.product_id, i.product_name, i.quantity, s.quantity as on_hand
    from public.purchase_items i
    join public.stock s on s.product_id = i.product_id and s.branch_id = v_p.branch_id
    where i.purchase_id = p_id
    order by i.product_id
    for update of s
  loop
    if v_item.on_hand < v_item.quantity then
      perform public._fail('STOCK_SOLD',
        format('Only %s of the %s %s bought are still in stock, so this purchase cannot be voided. Use Inventory → Correct instead.',
               v_item.on_hand, v_item.quantity, v_item.product_name));
    end if;
  end loop;

  for v_item in
    select i.product_id, i.quantity, i.line_cost, s.quantity as on_hand
    from public.purchase_items i
    join public.stock s on s.product_id = i.product_id and s.branch_id = v_p.branch_id
    where i.purchase_id = p_id
    order by i.line_no
  loop
    v_left := v_item.on_hand - v_item.quantity;
    select avg_cost into v_cur_avg from public.product_costs where product_id = v_item.product_id for update;
    if v_cur_avg is not null and v_left > 0
       and (v_item.on_hand * v_cur_avg - v_item.line_cost) >= 0 then
      update public.product_costs
         set avg_cost = round((v_item.on_hand * v_cur_avg - v_item.line_cost) / v_left, 4), updated_at = now()
       where product_id = v_item.product_id;
    end if;
    update public.stock set quantity = quantity - v_item.quantity, updated_at = now()
     where branch_id = v_p.branch_id and product_id = v_item.product_id
    returning quantity into v_after;
    insert into public.stock_movements (branch_id, product_id, change, quantity_after, type, reason, purchase_id, user_id)
    values (v_p.branch_id, v_item.product_id, -v_item.quantity, v_after, 'purchase_void', v_reason, p_id, v_uid);
  end loop;

  update public.purchases set status = 'voided', voided_at = now(), voided_by = v_uid, void_reason = v_reason
   where id = p_id;
  insert into public.audit_log (user_id, action, table_name, record_id, new_values)
  values (v_uid, 'void_purchase', 'purchases', p_id::text,
          jsonb_build_object('purchase_no', v_p.purchase_no, 'total_cost', v_p.total_cost, 'reason', v_reason));
  return public._purchase_json(p_id);
end $$;

-- Sets a starting cost for a product that has not been bought through Purchases yet.
create function public.set_product_cost(p_product_id uuid, p_cost numeric) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_old numeric(12, 4);
begin
  if not public.is_manager() then
    perform public._fail('NOT_ALLOWED', 'Only a manager or administrator can set costs.');
  end if;
  if p_cost is null or p_cost < 0 or p_cost > 9999999 then
    perform public._fail('INVALID', 'Enter a cost of zero or more.');
  end if;
  if not exists (select 1 from public.products where id = p_product_id) then
    perform public._fail('NOT_FOUND', 'Product not found.');
  end if;
  select avg_cost into v_old from public.product_costs where product_id = p_product_id for update;
  insert into public.product_costs (product_id, avg_cost, updated_at)
  values (p_product_id, round(p_cost, 4), now())
  on conflict (product_id) do update set avg_cost = excluded.avg_cost, updated_at = now();
  insert into public.audit_log (user_id, action, table_name, record_id, old_values, new_values)
  values (auth.uid(), 'set_cost', 'products', p_product_id::text,
          jsonb_build_object('avg_cost', v_old), jsonb_build_object('avg_cost', round(p_cost, 4)));
end $$;

-- A product with purchases cannot be deleted either: its purchase history needs it.
create or replace function public.delete_product(p_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid     uuid := auth.uid();
  v_product public.products;
  v_sold    integer;
  v_bought  integer;
  v_stock   integer;
begin
  if not public.is_manager() then
    perform public._fail('NOT_ALLOWED', 'Only a manager or administrator can remove products.');
  end if;
  select * into v_product from public.products where id = p_id for update;
  if not found then
    perform public._fail('NOT_FOUND', 'Product not found. It may already have been removed.');
  end if;
  select count(*) into v_sold from public.sale_items where product_id = p_id;
  if v_sold > 0 then
    perform public._fail('HAS_SALES',
      format('%s has been sold, so it cannot be deleted: receipts and reports still need it. Deactivate it instead to hide it.', v_product.name),
      jsonb_build_object('sales', v_sold));
  end if;
  select count(*) into v_bought from public.purchase_items where product_id = p_id;
  if v_bought > 0 then
    perform public._fail('HAS_PURCHASES',
      format('%s appears on a purchase, so it cannot be deleted: the purchase records still need it. Deactivate it instead to hide it.', v_product.name),
      jsonb_build_object('purchases', v_bought));
  end if;
  select coalesce(sum(quantity), 0) into v_stock from public.stock where product_id = p_id;
  delete from public.stock_movements where product_id = p_id;
  delete from public.stock where product_id = p_id;
  delete from public.products where id = p_id;
  insert into public.audit_log (user_id, action, table_name, record_id, old_values)
  values (v_uid, 'delete_product', 'products', p_id::text,
          jsonb_build_object('sku', v_product.sku, 'name', v_product.name, 'stock_removed', v_stock));
  return jsonb_build_object('deleted', true, 'stock_removed', v_stock);
end $$;

-- ---------------------------------------------------------------------------
-- Reports
-- ---------------------------------------------------------------------------

-- Gross profit per period. Only sale lines with a known cost count towards
-- profit; the rest is shown separately as "sales without a cost".
create function public.report_profit(p_from date, p_to date, p_period text default 'day')
returns table (
  period_start date, net_sales numeric, costed_sales numeric, cost_of_goods numeric,
  gross_profit numeric, margin_percent numeric, sales_without_cost numeric
)
language plpgsql stable set search_path = '' as $$
#variable_conflict use_column
begin
  if not public.is_manager() then
    perform public._fail('NOT_ALLOWED', 'Reports are for managers and administrators.');
  end if;
  if p_period not in ('day', 'week', 'month') then
    perform public._fail('INVALID', 'Period must be day, week or month.');
  end if;
  if p_to < p_from or p_to - p_from > 3700 then
    perform public._fail('INVALID', 'Choose a date range of up to ten years.');
  end if;

  return query
  with periods as (
    select distinct date_trunc(p_period, d)::date as ps
    from generate_series(p_from, p_to, interval '1 day') d
  ),
  sold as (
    select date_trunc(p_period, s.business_date::timestamp)::date as ps,
           sum(si.net_total) as net,
           sum(si.net_total) filter (where c.unit_cost is not null) as costed,
           sum(si.quantity * c.unit_cost) as cost
    from public.sales s
    join public.sale_items si on si.sale_id = s.id
    left join public.sale_item_costs c on c.sale_item_id = si.id
    where s.status = 'completed' and s.business_date between p_from and p_to
    group by 1
  ),
  back as (
    select date_trunc(p_period, r.business_date::timestamp)::date as ps,
           sum(ri.amount) as amount,
           sum(ri.amount) filter (where c.unit_cost is not null) as costed,
           sum(ri.quantity * c.unit_cost) filter (where ri.back_to_stock) as cost
    from public.refunds r
    join public.refund_items ri on ri.refund_id = r.id
    left join public.sale_item_costs c on c.sale_item_id = ri.sale_item_id
    where r.business_date between p_from and p_to
    group by 1
  ),
  t as (
    select p.ps,
           coalesce(sold.net, 0) - coalesce(back.amount, 0) as net_sales,
           coalesce(sold.costed, 0) - coalesce(back.costed, 0) as costed,
           round(coalesce(sold.cost, 0) - coalesce(back.cost, 0), 2) as cogs
    from periods p
    left join sold on sold.ps = p.ps
    left join back on back.ps = p.ps
  )
  select t.ps, t.net_sales, t.costed, t.cogs, t.costed - t.cogs,
         case when t.costed > 0 then round((t.costed - t.cogs) / t.costed * 100, 1) end,
         t.net_sales - t.costed
  from t
  order by t.ps;
end $$;

create function public.report_purchases(p_from date, p_to date)
returns table (supplier_id uuid, supplier_name text, purchases bigint, units bigint, total_cost numeric)
language plpgsql stable set search_path = '' as $$
#variable_conflict use_column
begin
  if not public.is_manager() then
    perform public._fail('NOT_ALLOWED', 'Reports are for managers and administrators.');
  end if;
  return query
  select p.supplier_id, coalesce(s.name, 'No supplier'), count(distinct p.id),
         coalesce(sum(i.quantity), 0)::bigint, coalesce(sum(i.line_cost), 0)
  from public.purchases p
  left join public.suppliers s on s.id = p.supplier_id
  left join public.purchase_items i on i.purchase_id = p.id
  where p.status = 'completed' and p.purchase_date between p_from and p_to
  group by p.supplier_id, s.name
  order by 5 desc;
end $$;

-- The product report gains cost, profit and margin.
drop function public.report_products(date, date);
create function public.report_products(p_from date, p_to date)
returns table (
  product_id uuid, sku text, name text, category_name text, is_active boolean,
  quantity_sold bigint, quantity_refunded bigint, gross numeric, net numeric,
  cost_of_goods numeric, gross_profit numeric, margin_percent numeric
)
language plpgsql stable set search_path = '' as $$
#variable_conflict use_column
begin
  if not public.is_manager() then
    perform public._fail('NOT_ALLOWED', 'Reports are for managers and administrators.');
  end if;

  return query
  with sold as (
    select si.product_id, sum(si.quantity) as qty, sum(si.line_total) as gross, sum(si.net_total) as net,
           sum(si.net_total) filter (where c.unit_cost is not null) as costed,
           sum(si.quantity * c.unit_cost) as cost
    from public.sale_items si
    join public.sales s on s.id = si.sale_id
    left join public.sale_item_costs c on c.sale_item_id = si.id
    where s.status = 'completed' and s.business_date between p_from and p_to
    group by si.product_id
  ),
  back as (
    select si.product_id, sum(ri.quantity) as qty, sum(ri.amount) as amount,
           sum(ri.amount) filter (where c.unit_cost is not null) as costed,
           sum(ri.quantity * c.unit_cost) filter (where ri.back_to_stock) as cost
    from public.refund_items ri
    join public.refunds rf on rf.id = ri.refund_id
    join public.sale_items si on si.id = ri.sale_item_id
    left join public.sale_item_costs c on c.sale_item_id = ri.sale_item_id
    where rf.business_date between p_from and p_to
    group by si.product_id
  ),
  t as (
    select p.id, p.sku, p.name, c.name as category_name, p.is_active,
           coalesce(sold.qty, 0)::bigint as qty_sold,
           coalesce(back.qty, 0)::bigint as qty_back,
           coalesce(sold.gross, 0) as gross,
           coalesce(sold.net, 0) - coalesce(back.amount, 0) as net,
           coalesce(sold.costed, 0) - coalesce(back.costed, 0) as costed,
           case when sold.cost is null and back.cost is null then null
                else round(coalesce(sold.cost, 0) - coalesce(back.cost, 0), 2) end as cogs
    from public.products p
    left join public.categories c on c.id = p.category_id
    left join sold on sold.product_id = p.id
    left join back on back.product_id = p.id
    where p.is_active or sold.product_id is not null or back.product_id is not null
  )
  select t.id, t.sku, t.name, t.category_name, t.is_active, t.qty_sold, t.qty_back, t.gross, t.net,
         t.cogs,
         case when t.cogs is not null then t.costed - t.cogs end,
         case when t.cogs is not null and t.costed > 0 then round((t.costed - t.cogs) / t.costed * 100, 1) end
  from t
  order by t.net desc, t.name;
end $$;

-- ---------------------------------------------------------------------------
-- Who may call what
-- ---------------------------------------------------------------------------

revoke execute on function
  public._purchase_json(uuid), public.record_purchase(jsonb), public.void_purchase(uuid, text),
  public.set_product_cost(uuid, numeric), public.delete_product(uuid), public.report_profit(date, date, text),
  public.report_purchases(date, date), public.report_products(date, date),
  public.settings_validate_markup(), public.sale_items_record_cost()
from public, anon, authenticated;
grant execute on function
  public.record_purchase(jsonb), public.void_purchase(uuid, text), public.set_product_cost(uuid, numeric),
  public.delete_product(uuid), public.report_profit(date, date, text), public.report_purchases(date, date),
  public.report_products(date, date)
to authenticated;

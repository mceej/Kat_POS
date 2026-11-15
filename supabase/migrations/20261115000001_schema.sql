-- Kat App POS: tables, helpers, triggers and security rules.
-- Runs on Supabase (PostgreSQL). Every table has row level security enabled.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table public.branches (
  id              uuid primary key default gen_random_uuid(),
  name            text not null check (length(btrim(name)) between 1 and 120),
  address         text not null default '' check (length(address) <= 300),
  phone           text not null default '' check (length(phone) <= 40),
  last_receipt_no bigint not null default 0,
  last_refund_no  bigint not null default 0,
  created_at      timestamptz not null default now()
);

create table public.profiles (
  id         uuid primary key references auth.users (id) on delete restrict,
  username   text not null unique check (username ~ '^[a-z0-9._-]{3,32}$'),
  full_name  text not null check (length(btrim(full_name)) between 1 and 120),
  role       text not null default 'cashier' check (role in ('admin', 'manager', 'cashier')),
  branch_id  uuid not null references public.branches (id),
  is_active  boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.categories (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (length(btrim(name)) between 1 and 60),
  sort_order integer not null default 0,
  is_active  boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index categories_name_key on public.categories (lower(name));

create table public.products (
  id              uuid primary key default gen_random_uuid(),
  sku             text not null check (sku ~ '^\S{1,64}$'),
  barcode         text check (barcode ~ '^\S{1,64}$'),
  name            text not null check (length(btrim(name)) between 1 and 120),
  description     text not null default '' check (length(description) <= 1000),
  category_id     uuid references public.categories (id),
  price           numeric(12, 2) not null check (price >= 0 and price <= 9999999),
  low_stock_level integer not null default 5 check (low_stock_level between 0 and 1000000),
  is_active       boolean not null default true,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create unique index products_sku_key on public.products (lower(sku));
create unique index products_barcode_key on public.products (barcode) where barcode is not null;
create index products_category_idx on public.products (category_id);

create table public.stock (
  branch_id  uuid not null references public.branches (id),
  product_id uuid not null references public.products (id),
  quantity   integer not null default 0 check (quantity >= 0),
  updated_at timestamptz not null default now(),
  primary key (branch_id, product_id)
);

create table public.sales (
  id                uuid primary key,          -- created by the device, so a retry is recognised
  branch_id         uuid not null references public.branches (id),
  receipt_no        bigint not null,
  business_date     date not null,
  cashier_id        uuid not null references public.profiles (id),
  status            text not null default 'completed' check (status in ('completed', 'voided')),
  subtotal          numeric(12, 2) not null check (subtotal >= 0),
  discount_type     text not null default 'none' check (discount_type in ('none', 'percent', 'amount')),
  discount_value    numeric(12, 2) not null default 0 check (discount_value >= 0),
  discount          numeric(12, 2) not null default 0 check (discount >= 0 and discount <= subtotal),
  total             numeric(12, 2) not null check (total >= 0),
  refunded_total    numeric(12, 2) not null default 0 check (refunded_total >= 0 and refunded_total <= total),
  payment_method    text not null check (payment_method in ('cash', 'card', 'ewallet', 'other')),
  payment_reference text check (length(payment_reference) <= 100),
  cash_received     numeric(12, 2) check (cash_received >= 0),
  change_given      numeric(12, 2) check (change_given >= 0),
  created_at        timestamptz not null default now(),
  voided_at         timestamptz,
  voided_by         uuid references public.profiles (id),
  void_reason       text,
  unique (branch_id, receipt_no)
);
create index sales_business_date_idx on public.sales (business_date);
create index sales_cashier_idx on public.sales (cashier_id, created_at desc);
create index sales_created_idx on public.sales (created_at desc);

create table public.sale_items (
  id                uuid primary key default gen_random_uuid(),
  sale_id           uuid not null references public.sales (id),
  line_no           integer not null,
  product_id        uuid not null references public.products (id),
  product_name      text not null,
  sku               text not null,
  unit_price        numeric(12, 2) not null check (unit_price >= 0),
  quantity          integer not null check (quantity > 0),
  line_total        numeric(12, 2) not null,     -- unit_price x quantity
  discount_share    numeric(12, 2) not null default 0,
  net_total         numeric(12, 2) not null,     -- line_total - discount_share
  refunded_quantity integer not null default 0,
  refunded_amount   numeric(12, 2) not null default 0,
  check (refunded_quantity between 0 and quantity),
  check (refunded_amount between 0 and net_total),
  unique (sale_id, line_no)
);
create index sale_items_product_idx on public.sale_items (product_id);

create table public.refunds (
  id             uuid primary key,             -- created by the device, so a retry is recognised
  refund_no      bigint not null,
  sale_id        uuid not null references public.sales (id),
  branch_id      uuid not null references public.branches (id),
  business_date  date not null,
  total          numeric(12, 2) not null check (total > 0),
  payment_method text not null,
  reason         text not null,
  created_by     uuid not null references public.profiles (id),
  created_at     timestamptz not null default now(),
  unique (branch_id, refund_no)
);
create index refunds_sale_idx on public.refunds (sale_id);
create index refunds_business_date_idx on public.refunds (business_date);

create table public.refund_items (
  id            uuid primary key default gen_random_uuid(),
  refund_id     uuid not null references public.refunds (id),
  sale_item_id  uuid not null references public.sale_items (id),
  quantity      integer not null check (quantity > 0),
  amount        numeric(12, 2) not null check (amount >= 0),
  back_to_stock boolean not null
);
create index refund_items_refund_idx on public.refund_items (refund_id);

create table public.stock_movements (
  id             bigint generated by default as identity primary key,
  branch_id      uuid not null references public.branches (id),
  product_id     uuid not null references public.products (id),
  change         integer not null,
  quantity_after integer not null,
  type           text not null check (type in ('sale', 'void', 'refund', 'receive', 'adjust', 'count')),
  reason         text,
  batch_id       uuid,
  sale_id        uuid references public.sales (id),
  refund_id      uuid references public.refunds (id),
  user_id        uuid references public.profiles (id),
  created_at     timestamptz not null default now()
);
create index stock_movements_product_idx on public.stock_movements (product_id, created_at desc);
create index stock_movements_created_idx on public.stock_movements (created_at desc);
create index stock_movements_batch_idx on public.stock_movements (batch_id) where batch_id is not null;

create table public.settings (
  key        text primary key,
  value      jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles (id)
);

create table public.audit_log (
  id         bigint generated by default as identity primary key,
  user_id    uuid references public.profiles (id),
  action     text not null,
  table_name text,
  record_id  text,
  old_values jsonb,
  new_values jsonb,
  created_at timestamptz not null default now()
);
create index audit_log_created_idx on public.audit_log (created_at desc);

-- ---------------------------------------------------------------------------
-- Starting data
-- ---------------------------------------------------------------------------

insert into public.branches (name) values ('Main store');

insert into public.settings (key, value) values
  ('store_name',              '"My Store"'),
  ('store_address',           '""'),
  ('store_phone',             '""'),
  ('receipt_footer',          '"Thank you for shopping with us!"'),
  ('currency_symbol',         '"₱"'),
  ('timezone',                '"Asia/Manila"'),
  ('payment_methods',         '["cash", "card", "ewallet", "other"]'),
  ('cashier_discount_limit',  '10'),
  ('idle_timeout_minutes',    '30'),
  ('default_low_stock_level', '5'),
  ('receipt_width',           '"80mm"'),
  ('last_backup',             'null');

-- ---------------------------------------------------------------------------
-- Helpers: who is the current user?
-- ---------------------------------------------------------------------------

create function public.app_role() returns text
language sql stable security definer set search_path = '' as $$
  select role from public.profiles where id = auth.uid() and is_active
$$;

create function public.app_branch() returns uuid
language sql stable security definer set search_path = '' as $$
  select branch_id from public.profiles where id = auth.uid() and is_active
$$;

create function public.is_staff() returns boolean
language sql stable security definer set search_path = '' as $$
  select public.app_role() is not null
$$;

create function public.is_manager() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(public.app_role() in ('admin', 'manager'), false)
$$;

create function public.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(public.app_role() = 'admin', false)
$$;

create function public.setting_text(p_key text) returns text
language sql stable security definer set search_path = '' as $$
  select value #>> '{}' from public.settings where key = p_key
$$;

-- Today's date in the store's time zone.
create function public.business_today() returns date
language sql stable security definer set search_path = '' as $$
  select (now() at time zone coalesce(public.setting_text('timezone'), 'UTC'))::date
$$;

-- True while a backup is being restored, so triggers stay out of the way.
create function public.is_restoring() returns boolean
language sql stable set search_path = '' as $$
  select coalesce(current_setting('app.restoring', true), '') = 'on'
$$;

-- ---------------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------------

create function public.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

create trigger profiles_touch before update on public.profiles
  for each row execute function public.touch_updated_at();
create trigger categories_touch before update on public.categories
  for each row execute function public.touch_updated_at();
create trigger products_touch before update on public.products
  for each row execute function public.touch_updated_at();

-- Records who changed what. Runs as the table owner so the app cannot skip it.
create function public.audit_row() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_old jsonb := case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) end;
  v_new jsonb := case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) end;
begin
  if public.is_restoring() then
    return coalesce(new, old);
  end if;
  if tg_op = 'UPDATE' and v_old - 'updated_at' - 'updated_by' = v_new - 'updated_at' - 'updated_by' then
    return new;  -- nothing that matters changed
  end if;
  insert into public.audit_log (user_id, action, table_name, record_id, old_values, new_values)
  values (
    auth.uid(),
    lower(tg_op),
    tg_table_name,
    coalesce(v_new, v_old) ->> coalesce(nullif(tg_argv[0], ''), 'id'),
    v_old,
    v_new
  );
  return coalesce(new, old);
end $$;

create trigger products_audit after insert or update or delete on public.products
  for each row execute function public.audit_row();
create trigger categories_audit after insert or update or delete on public.categories
  for each row execute function public.audit_row();
create trigger profiles_audit after insert or update on public.profiles
  for each row execute function public.audit_row();
create trigger branches_audit after insert or update on public.branches
  for each row execute function public.audit_row();
create trigger settings_audit after insert or update on public.settings
  for each row execute function public.audit_row('key');

-- Branch counters only ever move forward, so a receipt number is never reused.
create function public.branches_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.last_receipt_no < old.last_receipt_no or new.last_refund_no < old.last_refund_no then
    raise exception 'Receipt counters cannot go backwards';
  end if;
  return new;
end $$;
create trigger branches_guard before update on public.branches
  for each row execute function public.branches_guard();

-- Check settings values before they are saved.
create function public.settings_validate() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_num numeric;
begin
  new.updated_by := coalesce(auth.uid(), new.updated_by);
  if new.key = 'timezone' then
    perform now() at time zone (new.value #>> '{}');  -- errors on an unknown time zone
  elsif new.key in ('cashier_discount_limit', 'idle_timeout_minutes', 'default_low_stock_level') then
    if jsonb_typeof(new.value) <> 'number' then
      raise exception '% must be a number', new.key;
    end if;
    v_num := (new.value #>> '{}')::numeric;
    if new.key = 'cashier_discount_limit' and (v_num < 0 or v_num > 100) then
      raise exception 'The discount limit must be between 0 and 100';
    elsif new.key = 'idle_timeout_minutes' and (v_num < 1 or v_num > 720) then
      raise exception 'The sign-out time must be between 1 and 720 minutes';
    elsif new.key = 'default_low_stock_level' and v_num < 0 then
      raise exception 'The low-stock level cannot be negative';
    end if;
  elsif new.key = 'payment_methods' then
    if jsonb_typeof(new.value) <> 'array' or jsonb_array_length(new.value) = 0
       or exists (select 1 from jsonb_array_elements_text(new.value) m
                  where m not in ('cash', 'card', 'ewallet', 'other')) then
      raise exception 'Choose at least one payment method';
    end if;
  elsif new.key in ('store_name', 'store_address', 'store_phone', 'receipt_footer', 'currency_symbol', 'receipt_width') then
    if jsonb_typeof(new.value) <> 'string' or length(new.value #>> '{}') > 300 then
      raise exception '% must be text of up to 300 characters', new.key;
    end if;
    if new.key = 'store_name' and length(btrim(new.value #>> '{}')) = 0 then
      raise exception 'The store name cannot be empty';
    end if;
    if new.key = 'receipt_width' and new.value #>> '{}' not in ('58mm', '80mm') then
      raise exception 'Receipt width must be 58mm or 80mm';
    end if;
  end if;
  return new;
end $$;
create trigger settings_validate before insert or update on public.settings
  for each row execute function public.settings_validate();

-- Every product has a stock row in every branch, starting at zero.
create function public.products_create_stock() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_restoring() then
    insert into public.stock (branch_id, product_id)
    select b.id, new.id from public.branches b
    on conflict do nothing;
  end if;
  return new;
end $$;
create trigger products_create_stock after insert on public.products
  for each row execute function public.products_create_stock();

create function public.branches_create_stock() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_restoring() then
    insert into public.stock (branch_id, product_id)
    select new.id, p.id from public.products p
    on conflict do nothing;
  end if;
  return new;
end $$;
create trigger branches_create_stock after insert on public.branches
  for each row execute function public.branches_create_stock();

-- A new sign-in account gets a profile. The very first account becomes the
-- administrator; any later one starts as an inactive cashier until an
-- administrator activates it, so an accidental public sign-up gets no access.
create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_first    boolean;
  v_branch   uuid;
  v_username text;
  v_name     text;
begin
  perform pg_advisory_xact_lock(hashtext('kat_pos_new_user'));
  select not exists (select 1 from public.profiles) into v_first;
  select id into v_branch from public.branches order by created_at limit 1;

  v_username := lower(coalesce(nullif(new.raw_user_meta_data ->> 'username', ''),
                               split_part(coalesce(new.email, ''), '@', 1)));
  v_username := left(regexp_replace(v_username, '[^a-z0-9._-]', '', 'g'), 32);
  if length(v_username) < 3 then
    v_username := v_username || substr(replace(new.id::text, '-', ''), 1, 6);
  end if;
  if exists (select 1 from public.profiles where username = v_username) then
    v_username := left(v_username, 25) || '-' || substr(replace(new.id::text, '-', ''), 1, 6);
  end if;
  v_name := coalesce(nullif(btrim(new.raw_user_meta_data ->> 'full_name'), ''), v_username);

  insert into public.profiles (id, username, full_name, role, branch_id, is_active)
  values (new.id, v_username, left(v_name, 120),
          case when v_first then 'admin' else 'cashier' end, v_branch, v_first);
  return new;
end $$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------------
-- Views
-- ---------------------------------------------------------------------------

create view public.stock_report with (security_invoker = true) as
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
  s.updated_at
from public.products p
join public.stock s on s.product_id = p.id
left join public.categories c on c.id = p.category_id;

-- ---------------------------------------------------------------------------
-- Security rules
-- ---------------------------------------------------------------------------

alter table public.branches        enable row level security;
alter table public.profiles        enable row level security;
alter table public.categories      enable row level security;
alter table public.products        enable row level security;
alter table public.stock           enable row level security;
alter table public.sales           enable row level security;
alter table public.sale_items      enable row level security;
alter table public.refunds         enable row level security;
alter table public.refund_items    enable row level security;
alter table public.stock_movements enable row level security;
alter table public.settings        enable row level security;
alter table public.audit_log       enable row level security;

-- Start from nothing, then grant only what each role needs.
revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke execute on all functions in schema public from public, anon, authenticated;

grant select on all tables in schema public to authenticated;
grant update (name, address, phone) on public.branches to authenticated;
grant insert (name, sort_order, is_active), update (name, sort_order, is_active)
  on public.categories to authenticated;
grant insert (sku, barcode, name, description, category_id, price, low_stock_level, is_active),
      update (sku, barcode, name, description, category_id, price, low_stock_level, is_active)
  on public.products to authenticated;
grant insert (key, value), update (value) on public.settings to authenticated;

grant execute on function public.app_role(), public.app_branch(), public.is_staff(),
  public.is_manager(), public.is_admin(), public.business_today() to authenticated;

create policy branches_read on public.branches for select to authenticated
  using ((select public.is_staff()));
create policy branches_edit on public.branches for update to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));

create policy profiles_read on public.profiles for select to authenticated
  using (id = (select auth.uid()) or (select public.is_manager()));

create policy categories_read on public.categories for select to authenticated
  using ((select public.is_staff()));
create policy categories_add on public.categories for insert to authenticated
  with check ((select public.is_manager()));
create policy categories_edit on public.categories for update to authenticated
  using ((select public.is_manager())) with check ((select public.is_manager()));

create policy products_read on public.products for select to authenticated
  using ((select public.is_staff()));
create policy products_add on public.products for insert to authenticated
  with check ((select public.is_manager()));
create policy products_edit on public.products for update to authenticated
  using ((select public.is_manager())) with check ((select public.is_manager()));

create policy stock_read on public.stock for select to authenticated
  using ((select public.is_staff()));

create policy sales_read on public.sales for select to authenticated
  using ((select public.is_manager()) or (cashier_id = (select auth.uid()) and (select public.is_staff())));
create policy sale_items_read on public.sale_items for select to authenticated
  using (exists (select 1 from public.sales s where s.id = sale_id));
create policy refunds_read on public.refunds for select to authenticated
  using (exists (select 1 from public.sales s where s.id = sale_id));
create policy refund_items_read on public.refund_items for select to authenticated
  using (exists (select 1 from public.refunds r where r.id = refund_id));

create policy stock_movements_read on public.stock_movements for select to authenticated
  using ((select public.is_manager()));

create policy settings_read on public.settings for select to authenticated
  using ((select public.is_staff()));
create policy settings_add on public.settings for insert to authenticated
  with check ((select public.is_admin()) and key <> 'last_backup');
create policy settings_edit on public.settings for update to authenticated
  using ((select public.is_admin()) and key <> 'last_backup')
  with check ((select public.is_admin()) and key <> 'last_backup');

create policy audit_log_read on public.audit_log for select to authenticated
  using ((select public.is_admin()));

-- Live updates for the POS screen.
alter publication supabase_realtime add table public.products, public.stock, public.categories;

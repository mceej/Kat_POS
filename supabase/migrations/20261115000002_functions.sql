-- Kat App POS: the only ways to change sales and stock.
-- Each function runs as one all-or-nothing transaction. Errors carry a short
-- code in HINT (for example INSUFFICIENT_STOCK) that the app turns into a message.

-- ---------------------------------------------------------------------------
-- Receipt and refund JSON (internal helpers, not callable by the app)
-- ---------------------------------------------------------------------------

create function public._sale_json(p_sale_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select to_jsonb(s)
    || jsonb_build_object(
         'cashier_name', pr.full_name,
         'items', coalesce((
           select jsonb_agg(to_jsonb(i) order by i.line_no)
           from public.sale_items i where i.sale_id = s.id), '[]'::jsonb))
  from public.sales s
  join public.profiles pr on pr.id = s.cashier_id
  where s.id = p_sale_id
$$;

create function public._refund_json(p_refund_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select to_jsonb(r)
    || jsonb_build_object(
         'receipt_no', s.receipt_no,
         'created_by_name', pr.full_name,
         'items', coalesce((
           select jsonb_agg(to_jsonb(ri) || jsonb_build_object(
                    'product_name', si.product_name, 'sku', si.sku, 'unit_price', si.unit_price)
                  order by si.line_no)
           from public.refund_items ri
           join public.sale_items si on si.id = ri.sale_item_id
           where ri.refund_id = r.id), '[]'::jsonb))
  from public.refunds r
  join public.sales s on s.id = r.sale_id
  join public.profiles pr on pr.id = r.created_by
  where r.id = p_refund_id
$$;

create function public._fail(p_code text, p_message text, p_detail jsonb default null)
returns void language plpgsql set search_path = '' as $$
begin
  raise exception using message = p_message, hint = p_code, detail = coalesce(p_detail::text, '');
end $$;

-- ---------------------------------------------------------------------------
-- checkout: save a sale and deduct its stock
-- ---------------------------------------------------------------------------
-- p_sale = {
--   "id": uuid made by the device (reused on retry),
--   "items": [{"product_id": uuid, "quantity": int}, ...],
--   "discount_type": "none" | "percent" | "amount", "discount_value": number,
--   "payment_method": "cash" | "card" | "ewallet" | "other",
--   "payment_reference": text, "cash_received": number,
--   "expected_total": number   -- the total the cashier saw
-- }
create function public.checkout(p_sale jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid       uuid := auth.uid();
  v_role      text := public.app_role();
  v_branch    uuid := public.app_branch();
  v_sale_id   uuid;
  v_existing  public.sales;
  v_item      record;
  v_lines     jsonb := '[]'::jsonb;
  v_subtotal  numeric(12, 2) := 0;
  v_discount  numeric(12, 2) := 0;
  v_dtype     text := coalesce(nullif(p_sale ->> 'discount_type', ''), 'none');
  v_dvalue    numeric(12, 2);
  v_total     numeric(12, 2);
  v_method    text := p_sale ->> 'payment_method';
  v_reference text := nullif(btrim(coalesce(p_sale ->> 'payment_reference', '')), '');
  v_cash      numeric(12, 2);
  v_change    numeric(12, 2);
  v_limit     numeric;
  v_receipt   bigint;
  v_allocated numeric(12, 2) := 0;
  v_share     numeric(12, 2);
  v_after     integer;
  v_available integer;
  v_line_no   integer := 0;
  v_count     integer;
  v_expected  numeric(12, 2);
begin
  if v_role is null then
    perform public._fail('NOT_ALLOWED', 'You are not signed in, or your account is inactive.');
  end if;

  begin
    v_sale_id := (p_sale ->> 'id')::uuid;
    v_dvalue  := coalesce((p_sale ->> 'discount_value')::numeric, 0);
    v_cash    := (p_sale ->> 'cash_received')::numeric;
    v_expected := (p_sale ->> 'expected_total')::numeric;
  exception when others then
    perform public._fail('INVALID', 'The sale data is not valid.');
  end;

  if v_sale_id is null then
    perform public._fail('INVALID', 'The sale has no id.');
  end if;

  -- One checkout at a time per store. This makes the duplicate check below
  -- safe and means stock rows are always locked in the same order.
  perform 1 from public.branches where id = v_branch for update;

  select * into v_existing from public.sales where id = v_sale_id;
  if found then
    if v_existing.cashier_id <> v_uid then
      perform public._fail('INVALID', 'This sale id is already in use.');
    end if;
    return public._sale_json(v_sale_id);  -- a retry of a sale that was already saved
  end if;

  if jsonb_typeof(p_sale -> 'items') <> 'array' then
    perform public._fail('INVALID', 'The cart is empty.');
  end if;
  begin
    select count(*),
           count(*) filter (where x.product_id is null or x.quantity is null
                            or x.quantity <= 0 or x.quantity > 100000)
      into v_count, v_available
      from jsonb_to_recordset(p_sale -> 'items') as x(product_id uuid, quantity integer);
  exception when others then
    perform public._fail('INVALID', 'The cart contains an invalid item.');
  end;
  if v_count = 0 then
    perform public._fail('INVALID', 'The cart is empty.');
  elsif v_count > 200 then
    perform public._fail('INVALID', 'A sale can have at most 200 lines.');
  elsif v_available > 0 then
    perform public._fail('INVALID', 'Every quantity must be a whole number above zero.');
  end if;

  -- Price the cart from the database. The device's prices are never trusted.
  for v_item in
    select x.product_id, sum(x.quantity)::integer as quantity,
           p.name, p.sku, p.price, p.is_active
    from jsonb_to_recordset(p_sale -> 'items') as x(product_id uuid, quantity integer)
    left join public.products p on p.id = x.product_id
    group by x.product_id, p.name, p.sku, p.price, p.is_active
  loop
    if v_item.name is null then
      perform public._fail('PRODUCT_NOT_FOUND', 'A product in the cart no longer exists.',
                           jsonb_build_object('product_id', v_item.product_id));
    elsif not v_item.is_active then
      perform public._fail('PRODUCT_INACTIVE',
                           format('%s is no longer for sale.', v_item.name),
                           jsonb_build_object('product_id', v_item.product_id));
    end if;
    v_lines := v_lines || jsonb_build_object(
      'product_id', v_item.product_id, 'quantity', v_item.quantity,
      'name', v_item.name, 'sku', v_item.sku, 'price', v_item.price,
      'line_total', round(v_item.price * v_item.quantity, 2));
    v_subtotal := v_subtotal + round(v_item.price * v_item.quantity, 2);
  end loop;

  -- Discount
  if v_dtype = 'none' or v_dvalue = 0 then
    v_dtype := 'none';
    v_dvalue := 0;
  elsif v_dtype = 'percent' then
    if v_dvalue < 0 or v_dvalue > 100 then
      perform public._fail('INVALID', 'A percentage discount must be between 0 and 100.');
    end if;
    v_discount := round(v_subtotal * v_dvalue / 100, 2);
  elsif v_dtype = 'amount' then
    if v_dvalue < 0 then
      perform public._fail('INVALID', 'A discount cannot be negative.');
    end if;
    v_discount := least(v_dvalue, v_subtotal);
  else
    perform public._fail('INVALID', 'Unknown discount type.');
  end if;

  if v_role = 'cashier' and v_discount > 0 then
    v_limit := coalesce(public.setting_text('cashier_discount_limit')::numeric, 0);
    if v_discount > round(v_subtotal * v_limit / 100, 2) then
      perform public._fail('DISCOUNT_LIMIT',
        format('Cashiers can give up to %s%% discount. Ask a manager for a larger one.', v_limit),
        jsonb_build_object('limit', v_limit));
    end if;
  end if;

  v_total := v_subtotal - v_discount;

  if v_expected is not null and v_expected <> v_total then
    perform public._fail('PRICE_CHANGED',
      'Prices have changed since the cart was filled. Check the new total.',
      jsonb_build_object('total', v_total, 'subtotal', v_subtotal, 'discount', v_discount));
  end if;

  -- Payment
  if v_method is null or not exists (
       select 1 from public.settings s, jsonb_array_elements_text(s.value) m
       where s.key = 'payment_methods' and m = v_method) then
    perform public._fail('INVALID', 'That payment method is not available.');
  end if;
  if v_method = 'cash' then
    if v_cash is null or v_cash < v_total then
      perform public._fail('CASH_SHORT', 'The cash received is less than the total.');
    end if;
    v_change := v_cash - v_total;
    v_reference := null;
  else
    v_cash := null;
    v_change := null;
    if length(v_reference) > 100 then
      perform public._fail('INVALID', 'The payment reference is too long.');
    end if;
  end if;

  update public.branches set last_receipt_no = last_receipt_no + 1
   where id = v_branch returning last_receipt_no into v_receipt;

  insert into public.sales (id, branch_id, receipt_no, business_date, cashier_id,
                            subtotal, discount_type, discount_value, discount, total,
                            payment_method, payment_reference, cash_received, change_given)
  values (v_sale_id, v_branch, v_receipt, public.business_today(), v_uid,
          v_subtotal, v_dtype, v_dvalue, v_discount, v_total,
          v_method, v_reference, v_cash, v_change);

  -- Lines, smallest first, so the rounding remainder of the discount lands on
  -- the largest line and never makes a line negative.
  for v_item in
    select (l ->> 'product_id')::uuid as product_id, (l ->> 'quantity')::integer as quantity,
           l ->> 'name' as name, l ->> 'sku' as sku, (l ->> 'price')::numeric(12, 2) as price,
           (l ->> 'line_total')::numeric(12, 2) as line_total,
           row_number() over (order by (l ->> 'line_total')::numeric, l ->> 'product_id') as rn,
           count(*) over () as n
    from jsonb_array_elements(v_lines) l
    order by rn
  loop
    if v_item.rn = v_item.n then
      v_share := v_discount - v_allocated;
    elsif v_subtotal > 0 then
      v_share := round(v_discount * v_item.line_total / v_subtotal, 2);
    else
      v_share := 0;
    end if;
    v_allocated := v_allocated + v_share;

    update public.stock
       set quantity = quantity - v_item.quantity, updated_at = now()
     where branch_id = v_branch and product_id = v_item.product_id
       and quantity >= v_item.quantity
    returning quantity into v_after;

    if not found then
      select quantity into v_available from public.stock
       where branch_id = v_branch and product_id = v_item.product_id;
      perform public._fail('INSUFFICIENT_STOCK',
        format('Not enough stock for %s: %s left.', v_item.name, coalesce(v_available, 0)),
        jsonb_build_object('product_id', v_item.product_id, 'available', coalesce(v_available, 0)));
    end if;

    v_line_no := v_line_no + 1;
    insert into public.sale_items (sale_id, line_no, product_id, product_name, sku, unit_price,
                                   quantity, line_total, discount_share, net_total)
    values (v_sale_id, v_line_no, v_item.product_id, v_item.name, v_item.sku, v_item.price,
            v_item.quantity, v_item.line_total, v_share, v_item.line_total - v_share);

    insert into public.stock_movements (branch_id, product_id, change, quantity_after, type,
                                        sale_id, user_id)
    values (v_branch, v_item.product_id, -v_item.quantity, v_after, 'sale', v_sale_id, v_uid);
  end loop;

  return public._sale_json(v_sale_id);
end $$;

-- ---------------------------------------------------------------------------
-- void_sale: cancel a whole sale made today and put its stock back
-- ---------------------------------------------------------------------------
create function public.void_sale(p_sale_id uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid    uuid := auth.uid();
  v_role   text := public.app_role();
  v_sale   public.sales;
  v_item   record;
  v_after  integer;
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  if v_role is null or v_role not in ('admin', 'manager') then
    perform public._fail('NOT_ALLOWED', 'Only a manager or administrator can void a sale.');
  end if;
  if length(v_reason) < 3 or length(v_reason) > 300 then
    perform public._fail('INVALID', 'Give a reason for the void (3 to 300 characters).');
  end if;

  select * into v_sale from public.sales where id = p_sale_id;
  if not found then
    perform public._fail('NOT_FOUND', 'Sale not found.');
  end if;
  if v_role <> 'admin' and v_sale.branch_id <> public.app_branch() then
    perform public._fail('NOT_ALLOWED', 'This sale belongs to another store.');
  end if;

  perform 1 from public.branches where id = v_sale.branch_id for update;
  select * into v_sale from public.sales where id = p_sale_id for update;

  if v_sale.status = 'voided' then
    return public._sale_json(p_sale_id);  -- already done; a retry
  end if;
  if v_sale.refunded_total > 0 or exists (select 1 from public.refunds where sale_id = p_sale_id) then
    perform public._fail('INVALID_STATE', 'This sale has refunds, so it cannot be voided. Refund the rest instead.');
  end if;
  if v_sale.business_date <> public.business_today() then
    perform public._fail('INVALID_STATE', 'Only today''s sales can be voided. Use a refund instead.');
  end if;

  for v_item in
    select product_id, quantity from public.sale_items where sale_id = p_sale_id order by line_no
  loop
    update public.stock set quantity = quantity + v_item.quantity, updated_at = now()
     where branch_id = v_sale.branch_id and product_id = v_item.product_id
    returning quantity into v_after;
    insert into public.stock_movements (branch_id, product_id, change, quantity_after, type,
                                        reason, sale_id, user_id)
    values (v_sale.branch_id, v_item.product_id, v_item.quantity, v_after, 'void',
            v_reason, p_sale_id, v_uid);
  end loop;

  update public.sales
     set status = 'voided', voided_at = now(), voided_by = v_uid, void_reason = v_reason
   where id = p_sale_id;

  insert into public.audit_log (user_id, action, table_name, record_id, new_values)
  values (v_uid, 'void_sale', 'sales', p_sale_id::text,
          jsonb_build_object('receipt_no', v_sale.receipt_no, 'total', v_sale.total, 'reason', v_reason));

  return public._sale_json(p_sale_id);
end $$;

-- ---------------------------------------------------------------------------
-- refund_sale: give money back for some or all items of a sale
-- ---------------------------------------------------------------------------
-- p_refund = {
--   "id": uuid made by the device, "sale_id": uuid, "reason": text,
--   "items": [{"sale_item_id": uuid, "quantity": int, "back_to_stock": bool}, ...]
-- }
create function public.refund_sale(p_refund jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid       uuid := auth.uid();
  v_role      text := public.app_role();
  v_refund_id uuid;
  v_sale_id   uuid;
  v_sale      public.sales;
  v_reason    text := btrim(coalesce(p_refund ->> 'reason', ''));
  v_req       record;
  v_line      public.sale_items;
  v_amount    numeric(12, 2);
  v_total     numeric(12, 2) := 0;
  v_refund_no bigint;
  v_after     integer;
  v_count     integer;
  v_bad       integer;
begin
  if v_role is null or v_role not in ('admin', 'manager') then
    perform public._fail('NOT_ALLOWED', 'Only a manager or administrator can give a refund.');
  end if;
  begin
    v_refund_id := (p_refund ->> 'id')::uuid;
    v_sale_id := (p_refund ->> 'sale_id')::uuid;
  exception when others then
    perform public._fail('INVALID', 'The refund data is not valid.');
  end;
  if v_refund_id is null or v_sale_id is null then
    perform public._fail('INVALID', 'The refund data is not valid.');
  end if;
  if length(v_reason) < 3 or length(v_reason) > 300 then
    perform public._fail('INVALID', 'Give a reason for the refund (3 to 300 characters).');
  end if;

  select * into v_sale from public.sales where id = v_sale_id;
  if not found then
    perform public._fail('NOT_FOUND', 'Sale not found.');
  end if;
  if v_role <> 'admin' and v_sale.branch_id <> public.app_branch() then
    perform public._fail('NOT_ALLOWED', 'This sale belongs to another store.');
  end if;

  perform 1 from public.branches where id = v_sale.branch_id for update;
  select * into v_sale from public.sales where id = v_sale_id for update;

  if exists (select 1 from public.refunds where id = v_refund_id) then
    return public._refund_json(v_refund_id);  -- a retry of a refund that was already saved
  end if;
  if v_sale.status <> 'completed' then
    perform public._fail('INVALID_STATE', 'This sale was voided, so it cannot be refunded.');
  end if;

  if jsonb_typeof(p_refund -> 'items') <> 'array' then
    perform public._fail('INVALID', 'Choose at least one item to refund.');
  end if;
  begin
    select count(*), count(distinct x.sale_item_id),
           count(*) filter (where x.sale_item_id is null or x.quantity is null or x.quantity <= 0)
      into v_count, v_after, v_bad
      from jsonb_to_recordset(p_refund -> 'items') as x(sale_item_id uuid, quantity integer, back_to_stock boolean);
  exception when others then
    perform public._fail('INVALID', 'The refund contains an invalid item.');
  end;
  if v_count = 0 then
    perform public._fail('INVALID', 'Choose at least one item to refund.');
  elsif v_after <> v_count or v_bad > 0 then
    perform public._fail('INVALID', 'Each item can appear once, with a quantity above zero.');
  end if;

  update public.branches set last_refund_no = last_refund_no + 1
   where id = v_sale.branch_id returning last_refund_no into v_refund_no;

  insert into public.refunds (id, refund_no, sale_id, branch_id, business_date, total,
                              payment_method, reason, created_by)
  values (v_refund_id, v_refund_no, v_sale_id, v_sale.branch_id, public.business_today(), 0.01,
          v_sale.payment_method, v_reason, v_uid);

  for v_req in
    select x.sale_item_id, x.quantity, coalesce(x.back_to_stock, true) as back_to_stock
    from jsonb_to_recordset(p_refund -> 'items') as x(sale_item_id uuid, quantity integer, back_to_stock boolean)
  loop
    select * into v_line from public.sale_items
     where id = v_req.sale_item_id and sale_id = v_sale_id for update;
    if not found then
      perform public._fail('INVALID', 'An item is not part of this sale.');
    end if;
    if v_req.quantity > v_line.quantity - v_line.refunded_quantity then
      perform public._fail('REFUND_EXCEEDS',
        format('Only %s of %s can still be refunded.', v_line.quantity - v_line.refunded_quantity, v_line.product_name),
        jsonb_build_object('sale_item_id', v_line.id, 'remaining', v_line.quantity - v_line.refunded_quantity));
    end if;

    -- The last units refunded take whatever is left, so the cents always add up.
    if v_req.quantity = v_line.quantity - v_line.refunded_quantity then
      v_amount := v_line.net_total - v_line.refunded_amount;
    else
      v_amount := round(v_line.net_total * v_req.quantity / v_line.quantity, 2);
    end if;
    v_total := v_total + v_amount;

    update public.sale_items
       set refunded_quantity = refunded_quantity + v_req.quantity,
           refunded_amount = refunded_amount + v_amount
     where id = v_line.id;

    insert into public.refund_items (refund_id, sale_item_id, quantity, amount, back_to_stock)
    values (v_refund_id, v_line.id, v_req.quantity, v_amount, v_req.back_to_stock);

    if v_req.back_to_stock then
      update public.stock set quantity = quantity + v_req.quantity, updated_at = now()
       where branch_id = v_sale.branch_id and product_id = v_line.product_id
      returning quantity into v_after;
      insert into public.stock_movements (branch_id, product_id, change, quantity_after, type,
                                          reason, sale_id, refund_id, user_id)
      values (v_sale.branch_id, v_line.product_id, v_req.quantity, v_after, 'refund',
              v_reason, v_sale_id, v_refund_id, v_uid);
    end if;
  end loop;

  if v_total <= 0 then
    perform public._fail('INVALID', 'The refund amount must be above zero.');
  end if;

  update public.refunds set total = v_total where id = v_refund_id;
  update public.sales set refunded_total = refunded_total + v_total where id = v_sale_id;

  insert into public.audit_log (user_id, action, table_name, record_id, new_values)
  values (v_uid, 'refund_sale', 'refunds', v_refund_id::text,
          jsonb_build_object('receipt_no', v_sale.receipt_no, 'refund_no', v_refund_no,
                             'total', v_total, 'reason', v_reason));

  return public._refund_json(v_refund_id);
end $$;

-- ---------------------------------------------------------------------------
-- adjust_stock: stock in, corrections and counts
-- ---------------------------------------------------------------------------
-- p_adjust = {
--   "batch_id": uuid made by the device (reused on retry),
--   "type": "receive" | "adjust" | "count", "reason": text,
--   "items": [{"product_id": uuid, "quantity": int}, ...]
--     receive: quantity received (above zero)
--     adjust:  change, plus or minus (not zero)
--     count:   the quantity counted on the shelf (zero or more)
-- }
create function public.adjust_stock(p_adjust jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid     uuid := auth.uid();
  v_role    text := public.app_role();
  v_branch  uuid := public.app_branch();
  v_batch   uuid;
  v_type    text := p_adjust ->> 'type';
  v_reason  text := nullif(btrim(coalesce(p_adjust ->> 'reason', '')), '');
  v_item    record;
  v_current integer;
  v_change  integer;
  v_after   integer;
  v_count   integer;
  v_bad     integer;
  v_applied integer := 0;
begin
  if v_role is null or v_role not in ('admin', 'manager') then
    perform public._fail('NOT_ALLOWED', 'Only a manager or administrator can change stock.');
  end if;
  begin
    v_batch := (p_adjust ->> 'batch_id')::uuid;
  exception when others then
    perform public._fail('INVALID', 'The stock data is not valid.');
  end;
  if v_batch is null then
    perform public._fail('INVALID', 'The stock data is not valid.');
  end if;
  if v_type is null or v_type not in ('receive', 'adjust', 'count') then
    perform public._fail('INVALID', 'Unknown stock operation.');
  end if;
  if v_type = 'adjust' and (v_reason is null or length(v_reason) < 3) then
    perform public._fail('INVALID', 'Give a reason for the correction.');
  end if;
  if length(v_reason) > 300 then
    perform public._fail('INVALID', 'The reason is too long.');
  end if;
  if v_type = 'count' then
    v_reason := coalesce(v_reason, 'Stock count');
  end if;

  perform 1 from public.branches where id = v_branch for update;

  if exists (select 1 from public.stock_movements where batch_id = v_batch)
     or exists (select 1 from public.audit_log
                where action = 'stock_' || v_type and record_id = v_batch::text) then
    return jsonb_build_object('batch_id', v_batch, 'already_applied', true);
  end if;

  if jsonb_typeof(p_adjust -> 'items') <> 'array' then
    perform public._fail('INVALID', 'Add at least one product.');
  end if;
  begin
    select count(*), count(distinct x.product_id),
           count(*) filter (where x.product_id is null or x.quantity is null
             or (v_type = 'receive' and x.quantity <= 0)
             or (v_type = 'adjust' and x.quantity = 0)
             or (v_type = 'count' and x.quantity < 0)
             or abs(x.quantity) > 10000000)
      into v_count, v_after, v_bad
      from jsonb_to_recordset(p_adjust -> 'items') as x(product_id uuid, quantity integer);
  exception when others then
    perform public._fail('INVALID', 'Quantities must be whole numbers.');
  end;
  if v_count = 0 then
    perform public._fail('INVALID', 'Add at least one product.');
  elsif v_after <> v_count then
    perform public._fail('INVALID', 'Each product can appear once.');
  elsif v_bad > 0 then
    perform public._fail('INVALID', case v_type
      when 'receive' then 'Quantities received must be above zero.'
      when 'adjust' then 'A correction cannot be zero.'
      else 'A counted quantity cannot be negative.' end);
  end if;

  for v_item in
    select x.product_id, x.quantity, p.name
    from jsonb_to_recordset(p_adjust -> 'items') as x(product_id uuid, quantity integer)
    left join public.products p on p.id = x.product_id
    order by x.product_id
  loop
    if v_item.name is null then
      perform public._fail('PRODUCT_NOT_FOUND', 'A product no longer exists.');
    end if;

    insert into public.stock (branch_id, product_id) values (v_branch, v_item.product_id)
    on conflict do nothing;
    select quantity into v_current from public.stock
     where branch_id = v_branch and product_id = v_item.product_id for update;

    v_change := case v_type when 'count' then v_item.quantity - v_current else v_item.quantity end;
    if v_change = 0 then
      continue;
    end if;
    if v_current + v_change < 0 then
      perform public._fail('INSUFFICIENT_STOCK',
        format('%s has only %s in stock, so it cannot go down by %s.', v_item.name, v_current, -v_change));
    end if;

    update public.stock set quantity = quantity + v_change, updated_at = now()
     where branch_id = v_branch and product_id = v_item.product_id
    returning quantity into v_after;

    insert into public.stock_movements (branch_id, product_id, change, quantity_after, type,
                                        reason, batch_id, user_id)
    values (v_branch, v_item.product_id, v_change, v_after, v_type, v_reason, v_batch, v_uid);
    v_applied := v_applied + 1;
  end loop;

  insert into public.audit_log (user_id, action, table_name, record_id, new_values)
  values (v_uid, 'stock_' || v_type, 'stock', v_batch::text,
          jsonb_build_object('reason', v_reason, 'items', p_adjust -> 'items', 'changed', v_applied));

  return jsonb_build_object('batch_id', v_batch, 'already_applied', false, 'changed', v_applied);
end $$;

-- ---------------------------------------------------------------------------
-- admin_save_profile: change a staff member's name, role or access
-- ---------------------------------------------------------------------------
create function public.admin_save_profile(
  p_id uuid, p_full_name text, p_role text, p_is_active boolean
) returns public.profiles
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_old public.profiles;
  v_new public.profiles;
begin
  if not public.is_admin() then
    perform public._fail('NOT_ALLOWED', 'Only an administrator can manage users.');
  end if;
  if p_role not in ('admin', 'manager', 'cashier') then
    perform public._fail('INVALID', 'Unknown role.');
  end if;
  if length(btrim(coalesce(p_full_name, ''))) = 0 or length(p_full_name) > 120 then
    perform public._fail('INVALID', 'Enter a name of up to 120 characters.');
  end if;

  perform pg_advisory_xact_lock(hashtext('kat_pos_admins'));
  select * into v_old from public.profiles where id = p_id for update;
  if not found then
    perform public._fail('NOT_FOUND', 'User not found.');
  end if;
  if p_id = v_uid and (p_role <> v_old.role or p_is_active <> v_old.is_active) then
    perform public._fail('NOT_ALLOWED', 'You cannot change your own role or deactivate yourself.');
  end if;
  if v_old.role = 'admin' and v_old.is_active and (p_role <> 'admin' or not p_is_active)
     and not exists (select 1 from public.profiles
                     where role = 'admin' and is_active and id <> p_id) then
    perform public._fail('NOT_ALLOWED', 'There must always be at least one active administrator.');
  end if;

  update public.profiles
     set full_name = btrim(p_full_name), role = p_role, is_active = p_is_active
   where id = p_id
  returning * into v_new;
  return v_new;
end $$;

-- ---------------------------------------------------------------------------
-- Reports (run with the caller's own permissions, so managers and admins only)
-- ---------------------------------------------------------------------------

create function public.report_sales(p_from date, p_to date, p_period text default 'day')
returns table (
  period_start date, gross numeric, discounts numeric, refunds numeric, net numeric,
  transactions bigint, items_sold bigint, average_sale numeric, voided bigint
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
  s as (
    select date_trunc(p_period, x.business_date::timestamp)::date as ps,
           sum(x.subtotal) filter (where x.status = 'completed') as gross,
           sum(x.discount) filter (where x.status = 'completed') as discounts,
           count(*) filter (where x.status = 'completed') as transactions,
           count(*) filter (where x.status = 'voided') as voided
    from public.sales x
    where x.business_date between p_from and p_to
    group by 1
  ),
  i as (
    select date_trunc(p_period, x.business_date::timestamp)::date as ps, sum(si.quantity) as items
    from public.sales x join public.sale_items si on si.sale_id = x.id
    where x.business_date between p_from and p_to and x.status = 'completed'
    group by 1
  ),
  r as (
    select date_trunc(p_period, rf.business_date::timestamp)::date as ps, sum(rf.total) as refunds
    from public.refunds rf
    where rf.business_date between p_from and p_to
    group by 1
  )
  select p.ps,
         coalesce(s.gross, 0),
         coalesce(s.discounts, 0),
         coalesce(r.refunds, 0),
         coalesce(s.gross, 0) - coalesce(s.discounts, 0) - coalesce(r.refunds, 0),
         coalesce(s.transactions, 0),
         coalesce(i.items, 0)::bigint,
         case when coalesce(s.transactions, 0) > 0
              then round((coalesce(s.gross, 0) - coalesce(s.discounts, 0) - coalesce(r.refunds, 0)) / s.transactions, 2)
              else 0 end,
         coalesce(s.voided, 0)
  from periods p
  left join s on s.ps = p.ps
  left join i on i.ps = p.ps
  left join r on r.ps = p.ps
  order by p.ps;
end $$;

create function public.report_products(p_from date, p_to date)
returns table (
  product_id uuid, sku text, name text, category_name text, is_active boolean,
  quantity_sold bigint, quantity_refunded bigint, gross numeric, net numeric
)
language plpgsql stable set search_path = '' as $$
#variable_conflict use_column
begin
  if not public.is_manager() then
    perform public._fail('NOT_ALLOWED', 'Reports are for managers and administrators.');
  end if;

  return query
  with sold as (
    select si.product_id, sum(si.quantity) as qty, sum(si.line_total) as gross, sum(si.net_total) as net
    from public.sale_items si join public.sales s on s.id = si.sale_id
    where s.status = 'completed' and s.business_date between p_from and p_to
    group by si.product_id
  ),
  back as (
    select si.product_id, sum(ri.quantity) as qty, sum(ri.amount) as amount
    from public.refund_items ri
    join public.refunds rf on rf.id = ri.refund_id
    join public.sale_items si on si.id = ri.sale_item_id
    where rf.business_date between p_from and p_to
    group by si.product_id
  )
  select p.id, p.sku, p.name, c.name, p.is_active,
         coalesce(sold.qty, 0)::bigint,
         coalesce(back.qty, 0)::bigint,
         coalesce(sold.gross, 0),
         coalesce(sold.net, 0) - coalesce(back.amount, 0)
  from public.products p
  left join public.categories c on c.id = p.category_id
  left join sold on sold.product_id = p.id
  left join back on back.product_id = p.id
  where p.is_active or sold.product_id is not null or back.product_id is not null
  order by coalesce(sold.net, 0) - coalesce(back.amount, 0) desc, p.name;
end $$;

create function public.report_payments(p_from date, p_to date)
returns table (payment_method text, transactions bigint, sales numeric, refunds numeric, net numeric)
language plpgsql stable set search_path = '' as $$
#variable_conflict use_column
begin
  if not public.is_manager() then
    perform public._fail('NOT_ALLOWED', 'Reports are for managers and administrators.');
  end if;

  return query
  with m(method) as (values ('cash'), ('card'), ('ewallet'), ('other')),
  s as (
    select x.payment_method, count(*) as n, sum(x.total) as amount
    from public.sales x
    where x.status = 'completed' and x.business_date between p_from and p_to
    group by 1
  ),
  r as (
    select rf.payment_method, sum(rf.total) as amount
    from public.refunds rf
    where rf.business_date between p_from and p_to
    group by 1
  )
  select m.method, coalesce(s.n, 0), coalesce(s.amount, 0), coalesce(r.amount, 0),
         coalesce(s.amount, 0) - coalesce(r.amount, 0)
  from m
  left join s on s.payment_method = m.method
  left join r on r.payment_method = m.method
  order by 3 desc;
end $$;

create function public.report_adjustments(p_from date, p_to date)
returns table (
  kind text, occurred_at timestamptz, business_date date, receipt_no bigint, sale_id uuid,
  amount numeric, cashier_name text, done_by_name text, reason text
)
language plpgsql stable set search_path = '' as $$
#variable_conflict use_column
begin
  if not public.is_manager() then
    perform public._fail('NOT_ALLOWED', 'Reports are for managers and administrators.');
  end if;

  return query
  select 'discount'::text, s.created_at, s.business_date, s.receipt_no, s.id, s.discount,
         c.full_name, c.full_name,
         case s.discount_type when 'percent' then s.discount_value || '%' else 'Fixed amount' end
  from public.sales s join public.profiles c on c.id = s.cashier_id
  where s.status = 'completed' and s.discount > 0 and s.business_date between p_from and p_to
  union all
  select 'void', s.voided_at, s.business_date, s.receipt_no, s.id, s.total,
         c.full_name, v.full_name, s.void_reason
  from public.sales s
  join public.profiles c on c.id = s.cashier_id
  left join public.profiles v on v.id = s.voided_by
  where s.status = 'voided' and s.business_date between p_from and p_to
  union all
  select 'refund', rf.created_at, rf.business_date, s.receipt_no, s.id, rf.total,
         c.full_name, b.full_name, rf.reason
  from public.refunds rf
  join public.sales s on s.id = rf.sale_id
  join public.profiles c on c.id = s.cashier_id
  join public.profiles b on b.id = rf.created_by
  where rf.business_date between p_from and p_to
  order by 2 desc;
end $$;

create index audit_log_record_idx on public.audit_log (action, record_id);

-- Who may call what. New functions are callable by everyone by default, so
-- start from nothing again. Signed-in users only; each function checks the role.
revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function
  public.app_role(), public.app_branch(), public.is_staff(), public.is_manager(),
  public.is_admin(), public.business_today(), public._fail(text, text, jsonb),
  public.checkout(jsonb),
  public.void_sale(uuid, text),
  public.refund_sale(jsonb),
  public.adjust_stock(jsonb),
  public.admin_save_profile(uuid, text, text, boolean),
  public.report_sales(date, date, text),
  public.report_products(date, date),
  public.report_payments(date, date),
  public.report_adjustments(date, date)
to authenticated;

-- delete_product: permanently remove a product that has never been sold.
-- A product that appears on any sale is refused, because receipts, refunds and
-- reports still point to it; deactivate it instead (products.is_active = false).

create function public.delete_product(p_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid     uuid := auth.uid();
  v_product public.products;
  v_sold    integer;
  v_stock   integer;
begin
  if not public.is_manager() then
    perform public._fail('NOT_ALLOWED', 'Only a manager or administrator can remove products.');
  end if;

  -- Locking the row makes a checkout of this product wait until we are done,
  -- so a sale cannot slip in between the check and the delete.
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

  select coalesce(sum(quantity), 0) into v_stock from public.stock where product_id = p_id;

  delete from public.stock_movements where product_id = p_id;
  delete from public.stock where product_id = p_id;
  delete from public.products where id = p_id;  -- the audit trigger records the product's details

  insert into public.audit_log (user_id, action, table_name, record_id, old_values)
  values (v_uid, 'delete_product', 'products', p_id::text,
          jsonb_build_object('sku', v_product.sku, 'name', v_product.name, 'stock_removed', v_stock));

  return jsonb_build_object('deleted', true, 'stock_removed', v_stock);
end $$;

-- Supabase lets everyone run new functions by default; only signed-in staff may.
revoke execute on function public.delete_product(uuid) from public, anon;
grant execute on function public.delete_product(uuid) to authenticated;

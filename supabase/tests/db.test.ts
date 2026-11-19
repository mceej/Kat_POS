// Database tests: run against a local PostgreSQL with `npm run test:db`.
// TEST_DB_URL must point at a server where the test may create and drop the
// database "kat_pos_test", e.g. postgres://postgres@localhost:54329/postgres
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

const SERVER = process.env.TEST_DB_URL ?? 'postgres://postgres@localhost:54329/postgres';
const DB_URL = SERVER.replace(/\/[^/]*$/, '/kat_pos_test');
const root = new URL('../../', import.meta.url);

let owner: pg.Client;
const open: pg.Client[] = [];
const ids: Record<string, string> = {};
let productA: string; // plenty of stock
let productB: string; // used for the "last unit" race
let productC: string;
let as_cashier: pg.Client;

async function connect(): Promise<pg.Client> {
  const c = new pg.Client({ connectionString: DB_URL });
  await c.connect();
  open.push(c);
  return c;
}

/** A connection that behaves like the app signed in as this user. */
async function as(user: 'admin' | 'manager' | 'cashier' | 'inactive' | 'anon'): Promise<pg.Client> {
  const c = await connect();
  if (user === 'anon') {
    await c.query('set role anon');
  } else {
    await c.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ sub: ids[user] })]);
    await c.query('set role authenticated');
  }
  return c;
}

async function rpc(c: pg.Client, fn: string, arg: unknown): Promise<any> {
  const r = await c.query(`select public.${fn}($1::jsonb) as r`, [JSON.stringify(arg)]);
  return r.rows[0].r;
}

/** Runs fn and returns the error's hint (our error code), failing if it succeeds. */
async function failsWith(fn: () => Promise<unknown>): Promise<{ hint?: string; code?: string; message: string }> {
  try {
    await fn();
  } catch (e: any) {
    return e;
  }
  assert.fail('expected an error');
}

async function stockOf(product: string): Promise<number> {
  const r = await owner.query('select quantity from public.stock where product_id = $1', [product]);
  return r.rows[0].quantity;
}

function sale(items: Array<[string, number]>, extra: Record<string, unknown> = {}) {
  return {
    id: randomUUID(),
    items: items.map(([product_id, quantity]) => ({ product_id, quantity })),
    payment_method: 'cash',
    cash_received: 100000,
    ...extra,
  };
}

before(async () => {
  const server = new pg.Client({ connectionString: SERVER });
  await server.connect();
  await server.query('drop database if exists kat_pos_test with (force)');
  await server.query('create database kat_pos_test');
  await server.end();
  // Roles are cluster-wide; drop leftovers from an earlier run.
  owner = await connect();
  await owner.query(readFileSync(new URL('supabase/tests/shim.sql', root), 'utf8').replace(
    /create role (\w+) ([^;]+);/g,
    (_m, name, opts) =>
      `do $$ begin if not exists (select 1 from pg_roles where rolname = '${name}') then create role ${name} ${opts}; end if; end $$;`,
  ));
  const dir = new URL('supabase/migrations/', root);
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    await owner.query(readFileSync(new URL(f, dir), 'utf8'));
  }

  // The first account becomes the administrator; later ones start inactive.
  for (const name of ['admin', 'manager', 'cashier', 'inactive']) {
    const r = await owner.query(
      `insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`,
      [`${name}@staff.test`, { username: name, full_name: `${name[0].toUpperCase()}${name.slice(1)} User` }],
    );
    ids[name] = r.rows[0].id;
  }
  const admin = await as('admin');
  await admin.query(`select public.admin_save_profile($1, 'Manager User', 'manager', true)`, [ids.manager]);
  await admin.query(`select public.admin_save_profile($1, 'Cashier User', 'cashier', true)`, [ids.cashier]);

  const manager = await as('manager');
  const cat = await manager.query(`insert into public.categories (name) values ('Drinks') returning id`);
  const ins = await manager.query(
    `insert into public.products (sku, name, price, category_id) values
       ('A-1', 'Cola', 45.00, $1), ('B-1', 'Last Bread', 55.00, $1), ('C-1', 'Soap', 33.33, $1)
     returning id, sku`,
    [cat.rows[0].id],
  );
  productA = ins.rows.find((r) => r.sku === 'A-1').id;
  productB = ins.rows.find((r) => r.sku === 'B-1').id;
  productC = ins.rows.find((r) => r.sku === 'C-1').id;
  await rpc(manager, 'adjust_stock', {
    batch_id: randomUUID(), type: 'receive', reason: 'Opening stock',
    items: [{ product_id: productA, quantity: 1000 }, { product_id: productB, quantity: 1 }, { product_id: productC, quantity: 50 }],
  });
  as_cashier = await as('cashier');
});

after(async () => {
  await Promise.all(open.map((c) => c.end().catch(() => {})));
});

// Close the connections each test opened, keeping the shared ones, so the
// server never runs out of connections.
afterEach(async () => {
  const keep = new Set([owner, as_cashier]);
  const done = open.filter((c) => !keep.has(c));
  open.splice(0, open.length, ...open.filter((c) => keep.has(c)));
  await Promise.all(done.map((c) => c.end().catch(() => {})));
});

// ---------------------------------------------------------------------------
// Accounts and access
// ---------------------------------------------------------------------------

test('first account is an active administrator; later accounts start inactive', async () => {
  const r = await owner.query('select username, role, is_active from public.profiles order by created_at, username');
  const byName = Object.fromEntries(r.rows.map((x) => [x.username, x]));
  assert.equal(byName.admin.role, 'admin');
  assert.equal(byName.admin.is_active, true);
  assert.equal(byName.inactive.role, 'cashier');
  assert.equal(byName.inactive.is_active, false);
});

test('an inactive account sees nothing and cannot sell', async () => {
  const c = await as('inactive');
  assert.equal((await c.query('select * from public.products')).rowCount, 0);
  const e = await failsWith(() => rpc(c, 'checkout', sale([[productA, 1]])));
  assert.equal(e.hint, 'NOT_ALLOWED');
});

test('anonymous visitors cannot read tables or call functions', async () => {
  const c = await as('anon');
  for (const sql of [
    'select * from public.products',
    'select * from public.sales',
    'select * from public.settings',
    `select public.checkout('{}'::jsonb)`,
    `select public._sale_json(gen_random_uuid())`,
  ]) {
    const e = await failsWith(() => c.query(sql));
    assert.equal(e.code, '42501', sql);
  }
});

test('a cashier cannot change products, stock, sales or settings directly', async () => {
  const c = await as('cashier');
  const rejected = [
    `insert into public.products (sku, name, price) values ('X', 'X', 1)`,
    `update public.stock set quantity = 999`,
    `insert into public.sales (id, branch_id, receipt_no, business_date, cashier_id, subtotal, total, payment_method)
       select gen_random_uuid(), id, 999, current_date, '${ids.cashier}', 1, 1, 'cash' from public.branches`,
    `delete from public.sales`,
    `insert into public.audit_log (action) values ('fake')`,
    `select public._sale_json(gen_random_uuid())`,
  ];
  for (const sql of rejected) {
    const e = await failsWith(() => c.query(sql));
    assert.ok(['42501', 'P0001'].includes(e.code ?? ''), `${sql}: ${e.message}`);
  }
  // Row rules: these succeed but change or show nothing.
  assert.equal((await c.query(`update public.products set price = 0`)).rowCount, 0);
  assert.equal((await c.query(`update public.settings set value = '"x"' where key = 'store_name'`)).rowCount, 0);
  assert.equal((await c.query('select * from public.stock_movements')).rowCount, 0);
  assert.equal((await c.query('select * from public.audit_log')).rowCount, 0);
  const e = await failsWith(() => c.query(`select * from public.report_sales(current_date, current_date, 'day')`));
  assert.equal(e.hint, 'NOT_ALLOWED');
});

test('a cashier sees only their own sales', async () => {
  const mgr = await as('manager');
  const mine = await rpc(await as('cashier'), 'checkout', sale([[productA, 1]]));
  const theirs = await rpc(mgr, 'checkout', sale([[productA, 1]]));
  const c = await as('cashier');
  const r = await c.query('select id from public.sales');
  const seen = r.rows.map((x) => x.id);
  assert.ok(seen.includes(mine.id));
  assert.ok(!seen.includes(theirs.id));
  assert.equal((await c.query('select * from public.sale_items where sale_id = $1', [theirs.id])).rowCount, 0);
});

test('there is always at least one active administrator', async () => {
  const admin = await as('admin');
  const self = await failsWith(() => admin.query(`select public.admin_save_profile($1, 'Admin', 'cashier', true)`, [ids.admin]));
  assert.equal(self.hint, 'NOT_ALLOWED');
  // Promote the manager to admin, demote them again: fine because the original admin remains.
  await admin.query(`select public.admin_save_profile($1, 'Manager User', 'admin', true)`, [ids.manager]);
  await admin.query(`select public.admin_save_profile($1, 'Manager User', 'manager', true)`, [ids.manager]);
  const mgr = await as('manager');
  const e = await failsWith(() => mgr.query(`select public.admin_save_profile($1, 'Hacker', 'admin', true)`, [ids.cashier]));
  assert.equal(e.hint, 'NOT_ALLOWED');
});

// ---------------------------------------------------------------------------
// Checkout
// ---------------------------------------------------------------------------

test('checkout prices from the database, gives change and deducts stock', async () => {
  const before = await stockOf(productA);
  const r = await rpc(await as('cashier'), 'checkout', {
    ...sale([[productA, 2], [productC, 1]]),
    cash_received: 200,
    expected_total: 123.33,
  });
  assert.equal(Number(r.subtotal), 123.33);
  assert.equal(Number(r.total), 123.33);
  assert.equal(Number(r.change_given), 76.67);
  assert.equal(r.items.length, 2);
  assert.equal(r.cashier_name, 'Cashier User');
  assert.equal(await stockOf(productA), before - 2);
  const m = await owner.query(`select change, type from public.stock_movements where sale_id = $1 order by change`, [r.id]);
  assert.deepEqual(m.rows.map((x) => [x.type, x.change]), [['sale', -2], ['sale', -1]]);
});

test('receipt numbers go up by one with no gaps, even when a sale fails', async () => {
  const c = await as('cashier');
  const a = await rpc(c, 'checkout', sale([[productA, 1]]));
  await failsWith(() => rpc(c, 'checkout', sale([[productA, 999999]])));
  const b = await rpc(c, 'checkout', sale([[productA, 1]]));
  assert.equal(Number(b.receipt_no), Number(a.receipt_no) + 1);
});

test('a changed price stops the sale and reports the new total', async () => {
  const e: any = await failsWith(() => rpc(as_cashier, 'checkout', { ...sale([[productA, 1]]), expected_total: 40 }));
  assert.equal(e.hint, 'PRICE_CHANGED');
  assert.equal(JSON.parse(e.detail).total, 45);
});

test('cash below the total is refused; card sales need no cash', async () => {
  const e = await failsWith(() => rpc(as_cashier, 'checkout', { ...sale([[productA, 1]]), cash_received: 10 }));
  assert.equal(e.hint, 'CASH_SHORT');
  const r = await rpc(as_cashier, 'checkout', { ...sale([[productA, 1]]), payment_method: 'card', payment_reference: ' ABC123 ' });
  assert.equal(r.payment_reference, 'ABC123');
  assert.equal(r.cash_received, null);
});

test('discounts are spread across lines and add up exactly', async () => {
  const mgr = await as('manager');
  const r = await rpc(mgr, 'checkout', {
    ...sale([[productA, 1], [productC, 3]]), discount_type: 'amount', discount_value: 10,
  });
  assert.equal(Number(r.subtotal), 144.99);
  assert.equal(Number(r.discount), 10);
  assert.equal(Number(r.total), 134.99);
  const shares = r.items.reduce((s: number, i: any) => s + Number(i.discount_share), 0);
  const nets = r.items.reduce((s: number, i: any) => s + Number(i.net_total), 0);
  assert.equal(Math.round(shares * 100), 1000);
  assert.equal(Math.round(nets * 100), 13499);
});

test('cashiers are limited to the discount set in Settings; managers are not', async () => {
  const e = await failsWith(() => rpc(as_cashier, 'checkout', { ...sale([[productA, 1]]), discount_type: 'percent', discount_value: 11 }));
  assert.equal(e.hint, 'DISCOUNT_LIMIT');
  const ok = await rpc(as_cashier, 'checkout', { ...sale([[productA, 1]]), discount_type: 'percent', discount_value: 10 });
  assert.equal(Number(ok.total), 40.5);
  const mgr = await rpc(await as('manager'), 'checkout', { ...sale([[productA, 1]]), discount_type: 'percent', discount_value: 50 });
  assert.equal(Number(mgr.total), 22.5);
});

test('not enough stock cancels the whole sale', async () => {
  const before = await stockOf(productA);
  const e: any = await failsWith(() => rpc(as_cashier, 'checkout', sale([[productA, 1], [productC, 500]])));
  assert.equal(e.hint, 'INSUFFICIENT_STOCK');
  assert.match(e.message, /Soap/);
  assert.equal(await stockOf(productA), before, 'the cola line must not have been deducted');
});

test('an inactive product cannot be sold', async () => {
  const mgr = await as('manager');
  const p = await mgr.query(`insert into public.products (sku, name, price, is_active) values ('OLD', 'Old', 1, false) returning id`);
  const e = await failsWith(() => rpc(as_cashier, 'checkout', sale([[p.rows[0].id, 1]])));
  assert.equal(e.hint, 'PRODUCT_INACTIVE');
});

test('fifty tills selling the last unit at once: exactly one succeeds', async () => {
  assert.equal(await stockOf(productB), 1);
  const tills = await Promise.all(Array.from({ length: 50 }, () => as('cashier')));
  const results = await Promise.allSettled(tills.map((t) => rpc(t, 'checkout', sale([[productB, 1]]))));
  const ok = results.filter((r) => r.status === 'fulfilled');
  const failed = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
  assert.equal(ok.length, 1);
  assert.ok(failed.every((r) => r.reason.hint === 'INSUFFICIENT_STOCK'));
  assert.equal(await stockOf(productB), 0);
});

test('the same sale sent ten times at once is saved once', async () => {
  const s = sale([[productA, 3]]);
  const before = await stockOf(productA);
  const tills = await Promise.all(Array.from({ length: 10 }, () => as('cashier')));
  const results = await Promise.all(tills.map((t) => rpc(t, 'checkout', s)));
  assert.equal(new Set(results.map((r) => r.receipt_no)).size, 1);
  const n = await owner.query('select count(*)::int as n from public.sales where id = $1', [s.id]);
  assert.equal(n.rows[0].n, 1);
  assert.equal(await stockOf(productA), before - 3);
});

test('another cashier cannot reuse a sale id', async () => {
  const s = sale([[productA, 1]]);
  await rpc(as_cashier, 'checkout', s);
  const e = await failsWith(async () => rpc(await as('manager'), 'checkout', s));
  assert.equal(e.hint, 'INVALID');
});

// ---------------------------------------------------------------------------
// Voids and refunds
// ---------------------------------------------------------------------------

test('a void returns the stock, can be repeated safely, and needs a manager', async () => {
  const s = await rpc(as_cashier, 'checkout', sale([[productA, 4]]));
  const before = await stockOf(productA);
  const e = await failsWith(() => as_cashier.query('select public.void_sale($1, $2)', [s.id, 'Mistake']));
  assert.equal(e.hint, 'NOT_ALLOWED');
  const mgr = await as('manager');
  const noReason = await failsWith(() => mgr.query('select public.void_sale($1, $2)', [s.id, ' ']));
  assert.equal(noReason.hint, 'INVALID');
  await mgr.query('select public.void_sale($1, $2)', [s.id, 'Rang up twice']);
  await mgr.query('select public.void_sale($1, $2)', [s.id, 'Rang up twice']);
  assert.equal(await stockOf(productA), before + 4);
  const r = await owner.query('select status, voided_by from public.sales where id = $1', [s.id]);
  assert.equal(r.rows[0].status, 'voided');
  assert.equal(r.rows[0].voided_by, ids.manager);
});

test('partial refunds add up exactly to what was paid', async () => {
  const mgr = await as('manager');
  const s = await rpc(mgr, 'checkout', { ...sale([[productC, 3]]), discount_type: 'amount', discount_value: 0.01 });
  const line = s.items[0];
  assert.equal(Number(line.net_total), 99.98);
  const before = await stockOf(productC);
  const r1 = await rpc(mgr, 'refund_sale', { id: randomUUID(), sale_id: s.id, reason: 'Damaged', items: [{ sale_item_id: line.id, quantity: 1, back_to_stock: false }] });
  const r2 = await rpc(mgr, 'refund_sale', { id: randomUUID(), sale_id: s.id, reason: 'Changed mind', items: [{ sale_item_id: line.id, quantity: 2, back_to_stock: true }] });
  assert.equal(Math.round((Number(r1.total) + Number(r2.total)) * 100), 9998);
  assert.equal(await stockOf(productC), before + 2);
  const over = await failsWith(() => rpc(mgr, 'refund_sale', { id: randomUUID(), sale_id: s.id, reason: 'Again', items: [{ sale_item_id: line.id, quantity: 1 }] }));
  assert.equal(over.hint, 'REFUND_EXCEEDS');
  const sv = await owner.query('select refunded_total, total from public.sales where id = $1', [s.id]);
  assert.equal(sv.rows[0].refunded_total, sv.rows[0].total);
});

test('two managers refunding the same item at once cannot refund it twice', async () => {
  const s = await rpc(as_cashier, 'checkout', sale([[productA, 1]]));
  const mgrs = await Promise.all(Array.from({ length: 5 }, () => as('manager')));
  const results = await Promise.allSettled(mgrs.map((m) =>
    rpc(m, 'refund_sale', { id: randomUUID(), sale_id: s.id, reason: 'Returned', items: [{ sale_item_id: s.items[0].id, quantity: 1 }] })));
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  const r = await owner.query('select refunded_quantity from public.sale_items where id = $1', [s.items[0].id]);
  assert.equal(r.rows[0].refunded_quantity, 1);
});

test('a refund sent twice is saved once; a refunded sale cannot be voided', async () => {
  const mgr = await as('manager');
  const s = await rpc(as_cashier, 'checkout', sale([[productA, 2]]));
  const body = { id: randomUUID(), sale_id: s.id, reason: 'Returned', items: [{ sale_item_id: s.items[0].id, quantity: 1 }] };
  const a = await rpc(mgr, 'refund_sale', body);
  const b = await rpc(mgr, 'refund_sale', body);
  assert.equal(a.refund_no, b.refund_no);
  const n = await owner.query('select count(*)::int as n from public.refunds where sale_id = $1', [s.id]);
  assert.equal(n.rows[0].n, 1);
  const e = await failsWith(() => mgr.query('select public.void_sale($1, $2)', [s.id, 'Oops']));
  assert.equal(e.hint, 'INVALID_STATE');
});

// ---------------------------------------------------------------------------
// Stock operations
// ---------------------------------------------------------------------------

test('stock in, corrections and counts update stock and history', async () => {
  const mgr = await as('manager');
  const start = await stockOf(productC);
  const batch = randomUUID();
  await rpc(mgr, 'adjust_stock', { batch_id: batch, type: 'receive', items: [{ product_id: productC, quantity: 10 }] });
  const again = await rpc(mgr, 'adjust_stock', { batch_id: batch, type: 'receive', items: [{ product_id: productC, quantity: 10 }] });
  assert.equal(again.already_applied, true);
  assert.equal(await stockOf(productC), start + 10);

  const noReason = await failsWith(() => rpc(mgr, 'adjust_stock', { batch_id: randomUUID(), type: 'adjust', items: [{ product_id: productC, quantity: -1 }] }));
  assert.equal(noReason.hint, 'INVALID');
  const tooMany = await failsWith(() => rpc(mgr, 'adjust_stock', { batch_id: randomUUID(), type: 'adjust', reason: 'Broken', items: [{ product_id: productC, quantity: -100000 }] }));
  assert.equal(tooMany.hint, 'INSUFFICIENT_STOCK');

  await rpc(mgr, 'adjust_stock', { batch_id: randomUUID(), type: 'count', items: [{ product_id: productC, quantity: 7 }] });
  assert.equal(await stockOf(productC), 7);
  const m = await owner.query(`select change, quantity_after from public.stock_movements where product_id = $1 and type = 'count'`, [productC]);
  assert.equal(m.rows[0].quantity_after, 7);
  assert.equal(m.rows[0].change, 7 - (start + 10));

  const e = await failsWith(() => rpc(as_cashier, 'adjust_stock', { batch_id: randomUUID(), type: 'receive', items: [{ product_id: productC, quantity: 1 }] }));
  assert.equal(e.hint, 'NOT_ALLOWED');
});

test('the stock history always adds up to the stock on hand', async () => {
  const r = await owner.query(`
    select s.product_id, s.quantity, coalesce(sum(m.change), 0)::int as total
    from public.stock s left join public.stock_movements m
      on m.product_id = s.product_id and m.branch_id = s.branch_id
    group by s.product_id, s.quantity`);
  for (const row of r.rows) assert.equal(row.quantity, row.total, row.product_id);
});

// ---------------------------------------------------------------------------
// Reports, settings and audit
// ---------------------------------------------------------------------------

test('the sales report matches the sales table', async () => {
  const mgr = await as('manager');
  const r = await mgr.query(`select * from public.report_sales(public.business_today() - 1, public.business_today(), 'day')`);
  assert.equal(r.rowCount, 2);
  const today = r.rows[1];
  const truth = await owner.query(`
    select sum(subtotal) as gross, sum(discount) as disc, count(*)::int as n
    from public.sales where status = 'completed' and business_date = public.business_today()`);
  const refunds = await owner.query(`select coalesce(sum(total), 0) as t from public.refunds where business_date = public.business_today()`);
  assert.equal(Number(today.gross), Number(truth.rows[0].gross));
  assert.equal(Number(today.transactions), truth.rows[0].n);
  const cents = (x: unknown) => Math.round(Number(x) * 100);
  assert.equal(cents(today.net), cents(truth.rows[0].gross) - cents(truth.rows[0].disc) - cents(refunds.rows[0].t));
  assert.ok(Number(today.voided) >= 1);

  const pay = await mgr.query(`select * from public.report_payments(public.business_today(), public.business_today())`);
  assert.equal(pay.rowCount, 4);
  const net = pay.rows.reduce((s, x) => s + Number(x.net), 0);
  assert.equal(Math.round(net * 100), Math.round(Number(today.net) * 100));

  const products = await mgr.query(`select * from public.report_products(public.business_today(), public.business_today())`);
  const pnet = products.rows.reduce((s, x) => s + Number(x.net), 0);
  assert.equal(Math.round(pnet * 100), Math.round(Number(today.net) * 100));

  const adj = await mgr.query(`select kind, count(*)::int as n from public.report_adjustments(public.business_today(), public.business_today()) group by kind`);
  assert.deepEqual(adj.rows.map((x) => x.kind).sort(), ['discount', 'refund', 'void']);
});

test('settings: only an administrator can change them, and bad values are refused', async () => {
  const admin = await as('admin');
  await admin.query(`update public.settings set value = '"Kat Store"' where key = 'store_name'`);
  const tz = await failsWith(() => admin.query(`update public.settings set value = '"Mars/Base"' where key = 'timezone'`));
  assert.match(tz.message, /time zone/);
  const lim = await failsWith(() => admin.query(`update public.settings set value = '150' where key = 'cashier_discount_limit'`));
  assert.match(lim.message, /between 0 and 100/);
  const backup = await admin.query(`update public.settings set value = '"fake"' where key = 'last_backup'`);
  assert.equal(backup.rowCount, 0);
  const mgr = await as('manager');
  assert.equal((await mgr.query(`update public.settings set value = '"X"' where key = 'store_name'`)).rowCount, 0);
});

test('important changes are written to the audit log with who made them', async () => {
  const r = await owner.query(`select action, user_id from public.audit_log`);
  const actions = new Set(r.rows.map((x) => x.action));
  for (const a of ['insert', 'update', 'void_sale', 'refund_sale', 'stock_receive', 'stock_count']) {
    assert.ok(actions.has(a), `missing ${a}`);
  }
  const setting = await owner.query(`select user_id from public.audit_log where table_name = 'settings' and record_id = 'store_name'`);
  assert.equal(setting.rows[0].user_id, ids.admin);
});

// ---------------------------------------------------------------------------
// Removing products
// ---------------------------------------------------------------------------

test('a product that was never sold can be deleted, with its stock', async () => {
  const mgr = await as('manager');
  const p = await mgr.query(`insert into public.products (sku, name, price) values ('TYPO-1', 'Added by mistake', 5) returning id`);
  const id = p.rows[0].id;
  await rpc(mgr, 'adjust_stock', { batch_id: randomUUID(), type: 'receive', items: [{ product_id: id, quantity: 7 }] });
  const r = await mgr.query('select public.delete_product($1) as r', [id]);
  assert.equal(r.rows[0].r.stock_removed, 7);
  for (const t of ['products where id', 'stock where product_id', 'stock_movements where product_id']) {
    const n = await owner.query(`select count(*)::int as n from public.${t} = $1`, [id]);
    assert.equal(n.rows[0].n, 0, t);
  }
  const audit = await owner.query(`select user_id from public.audit_log where action = 'delete_product' and record_id = $1`, [id]);
  assert.equal(audit.rows[0].user_id, ids.manager);
});

test('a sold product cannot be deleted; a cashier cannot delete anything', async () => {
  const mgr = await as('manager');
  const e = await failsWith(() => mgr.query('select public.delete_product($1)', [productA]));
  assert.equal(e.hint, 'HAS_SALES');
  const n = await owner.query('select count(*)::int as n from public.products where id = $1', [productA]);
  assert.equal(n.rows[0].n, 1);
  const p = await mgr.query(`insert into public.products (sku, name, price) values ('TYPO-2', 'Another', 5) returning id`);
  const c = await failsWith(() => as_cashier.query('select public.delete_product($1)', [p.rows[0].id]));
  assert.equal(c.hint, 'NOT_ALLOWED');
  const anon = await as('anon');
  const a = await failsWith(() => anon.query('select public.delete_product($1)', [p.rows[0].id]));
  assert.equal(a.code, '42501');
});

// ---------------------------------------------------------------------------
// Purchases, costs and profit
// ---------------------------------------------------------------------------

async function newProduct(sku: string, price: number): Promise<string> {
  const mgr = await as('manager');
  const r = await mgr.query(`insert into public.products (sku, name, price) values ($1, $1, $2) returning id`, [sku, price]);
  return r.rows[0].id;
}
const purchase = (items: unknown[], extra: Record<string, unknown> = {}) => ({ id: randomUUID(), items, ...extra });
const costOf = async (id: string) => Number((await owner.query('select avg_cost from public.product_costs where product_id = $1', [id])).rows[0]?.avg_cost);

test('a purchase adds stock and blends the cost into the average', async () => {
  const mgr = await as('manager');
  const id = await newProduct('BUY-1', 40);
  const p1 = await rpc(mgr, 'record_purchase', purchase([{ product_id: id, packs: 10, line_cost: 200 }], { supplier_ref: 'INV-1' }));
  assert.equal(Number(p1.total_cost), 200);
  assert.equal(await costOf(id), 20);
  await rpc(mgr, 'record_purchase', purchase([{ product_id: id, packs: 30, line_cost: 720 }]));
  assert.equal(await costOf(id), 23); // (10 x 20 + 720) / 40
  assert.equal(await stockOf(id), 40);
  const m = await owner.query(`select count(*)::int as n from public.stock_movements where product_id = $1 and type = 'purchase'`, [id]);
  assert.equal(m.rows[0].n, 2);
});

test('packs are converted to single units', async () => {
  const mgr = await as('manager');
  const id = await newProduct('BUY-PACK', 20);
  const p = await rpc(mgr, 'record_purchase', purchase([{ product_id: id, packs: 2, pack_size: 24, line_cost: 600 }]));
  assert.equal(p.items[0].quantity, 48);
  assert.equal(Number(p.items[0].unit_cost), 12.5);
  assert.equal(await stockOf(id), 48);
});

test('a new product can be created during a purchase, and a bad line undoes it', async () => {
  const mgr = await as('manager');
  const p = await rpc(mgr, 'record_purchase', purchase([{ new_product: { name: 'Brand new snack', price: 15 }, packs: 12, line_cost: 120 }]));
  const pid = p.items[0].product_id;
  assert.match(p.items[0].sku, /^P-[0-9A-F]{6}$/);
  assert.equal(await stockOf(pid), 12);
  assert.equal(await costOf(pid), 10);

  const e = await failsWith(() => rpc(mgr, 'record_purchase', purchase([
    { new_product: { name: 'Should not exist', sku: 'GHOST-1', price: 5 }, packs: 1, line_cost: 1 },
    { product_id: pid, packs: 0, line_cost: 1 },
  ])));
  assert.equal(e.hint, 'INVALID');
  const n = await owner.query(`select count(*)::int as n from public.products where sku = 'GHOST-1'`);
  assert.equal(n.rows[0].n, 0);
});

test('the same purchase sent ten times at once is saved once', async () => {
  const id = await newProduct('BUY-TWICE', 10);
  const body = purchase([{ product_id: id, packs: 5, line_cost: 25 }]);
  const mgrs = await Promise.all(Array.from({ length: 10 }, () => as('manager')));
  const res = await Promise.all(mgrs.map((m) => rpc(m, 'record_purchase', body)));
  assert.equal(new Set(res.map((r) => r.purchase_no)).size, 1);
  assert.equal(await stockOf(id), 5);
});

test('sales record their cost, and the profit report adds up', async () => {
  const mgr = await as('manager');
  const id = await newProduct('PROFIT-1', 40);
  await rpc(mgr, 'record_purchase', purchase([{ product_id: id, packs: 10, line_cost: 230 }])); // cost 23
  const before = (await mgr.query(`select * from public.report_profit(public.business_today(), public.business_today(), 'day')`)).rows[0];
  const s = await rpc(as_cashier, 'checkout', sale([[id, 2]]));
  const c = await owner.query('select unit_cost from public.sale_item_costs where sale_item_id = $1', [s.items[0].id]);
  assert.equal(Number(c.rows[0].unit_cost), 23);
  const after = (await mgr.query(`select * from public.report_profit(public.business_today(), public.business_today(), 'day')`)).rows[0];
  const d = (k: string) => Math.round((Number(after[k]) - Number(before[k])) * 100) / 100;
  assert.equal(d('costed_sales'), 80);
  assert.equal(d('cost_of_goods'), 46);
  assert.equal(d('gross_profit'), 34);

  // A refund back to the shelf returns its cost; a damaged one does not.
  await rpc(mgr, 'refund_sale', { id: randomUUID(), sale_id: s.id, reason: 'Returned', items: [{ sale_item_id: s.items[0].id, quantity: 1, back_to_stock: true }] });
  const r1 = (await mgr.query(`select * from public.report_profit(public.business_today(), public.business_today(), 'day')`)).rows[0];
  assert.equal(Math.round((Number(r1.gross_profit) - Number(before.gross_profit)) * 100) / 100, 17);
  await rpc(mgr, 'refund_sale', { id: randomUUID(), sale_id: s.id, reason: 'Broken', items: [{ sale_item_id: s.items[0].id, quantity: 1, back_to_stock: false }] });
  const r2 = (await mgr.query(`select * from public.report_profit(public.business_today(), public.business_today(), 'day')`)).rows[0];
  // All money given back (80 - 80) and one damaged unit lost at cost: profit -23.
  assert.equal(Math.round((Number(r2.gross_profit) - Number(before.gross_profit)) * 100) / 100, -23);

  const prod = (await mgr.query(`select * from public.report_products(public.business_today(), public.business_today()) where product_id = $1`, [id])).rows[0];
  assert.equal(Number(prod.cost_of_goods), 23);
  assert.equal(Number(prod.gross_profit), -23);
});

test('a purchase can be voided only while its stock is still on hand', async () => {
  const mgr = await as('manager');
  const id = await newProduct('VOID-BUY', 50);
  const a = await rpc(mgr, 'record_purchase', purchase([{ product_id: id, packs: 10, line_cost: 200 }]));
  const b = await rpc(mgr, 'record_purchase', purchase([{ product_id: id, packs: 10, line_cost: 300 }]));
  assert.equal(await costOf(id), 25);
  await mgr.query('select public.void_purchase($1, $2)', [b.id, 'Entered twice']);
  assert.equal(await stockOf(id), 10);
  assert.equal(await costOf(id), 20);
  await rpc(as_cashier, 'checkout', sale([[id, 10]]));
  const e = await failsWith(() => mgr.query('select public.void_purchase($1, $2)', [a.id, 'Too late']));
  assert.equal(e.hint, 'STOCK_SOLD');
  const st = await owner.query('select status from public.purchases where id = $1', [a.id]);
  assert.equal(st.rows[0].status, 'completed');
});

test('cashiers cannot see purchases or costs; a bought product cannot be deleted', async () => {
  for (const t of ['purchases', 'purchase_items', 'suppliers', 'product_costs', 'sale_item_costs']) {
    assert.equal((await as_cashier.query(`select * from public.${t}`)).rowCount, 0, t);
  }
  const v = await as_cashier.query(`select count(*)::int as n from public.stock_report where avg_cost is not null`);
  assert.equal(v.rows[0].n, 0);
  const e = await failsWith(() => rpc(as_cashier, 'record_purchase', purchase([])));
  assert.equal(e.hint, 'NOT_ALLOWED');
  const c = await failsWith(() => as_cashier.query('select public.set_product_cost($1, 5)', [productA]));
  assert.equal(c.hint, 'NOT_ALLOWED');
  const anon = await as('anon');
  const a = await failsWith(() => anon.query(`select public.record_purchase('{}'::jsonb)`));
  assert.equal(a.code, '42501');

  const mgr = await as('manager');
  const id = await newProduct('BOUGHT-ONLY', 9);
  await rpc(mgr, 'record_purchase', purchase([{ product_id: id, packs: 1, line_cost: 5 }]));
  const d = await failsWith(() => mgr.query('select public.delete_product($1)', [id]));
  assert.equal(d.hint, 'HAS_PURCHASES');
  await mgr.query('select public.set_product_cost($1, 4.5)', [productA]);
  assert.equal(await costOf(productA), 4.5);
});

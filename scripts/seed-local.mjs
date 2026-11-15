// Fills a LOCAL Supabase database with sample data for trying the app.
// Never run this against the live project.
//   SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=… SUPABASE_SERVICE_ROLE_KEY=… node scripts/seed-local.mjs
import { createClient } from '@supabase/supabase-js';
import { randomUUID } from 'node:crypto';

const url = process.env.SUPABASE_URL;
const anon = process.env.SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const domain = process.env.STAFF_EMAIL_DOMAIN ?? 'staff.katpos.local';
if (!url || !anon || !service) throw new Error('Set SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY');
if (!/127\.0\.0\.1|localhost/.test(url)) throw new Error('Refusing to seed a non-local database');

const PASSWORD = 'demo1234';
const admin = createClient(url, service, { auth: { persistSession: false } });

async function signIn(username) {
  const c = createClient(url, anon, { auth: { persistSession: false } });
  const { error } = await c.auth.signInWithPassword({ email: `${username}@${domain}`, password: PASSWORD });
  if (error) throw error;
  return c;
}
const must = ({ data, error }) => {
  if (error) throw new Error(`${error.message} ${error.hint ?? ''}`);
  return data;
};

// 1. Staff. The first account becomes the administrator automatically.
const staff = [
  { username: 'admin', full_name: 'Kat Reyes', role: 'admin' },
  { username: 'manager', full_name: 'Marco Santos', role: 'manager' },
  { username: 'cashier', full_name: 'Liza Cruz', role: 'cashier' },
];
const ids = {};
for (const s of staff) {
  const { data, error } = await admin.auth.admin.createUser({ email: `${s.username}@${domain}`, password: PASSWORD, email_confirm: true, user_metadata: s });
  if (error) throw new Error(`Creating ${s.username}: ${error.message}`);
  ids[s.username] = data.user.id;
}
const asAdmin = await signIn('admin');
for (const s of staff.slice(1)) must(await asAdmin.rpc('admin_save_profile', { p_id: ids[s.username], p_full_name: s.full_name, p_role: s.role, p_is_active: true }));
must(await asAdmin.from('settings').update({ value: 'Kat Mini Mart' }).eq('key', 'store_name'));
must(await asAdmin.from('settings').update({ value: '123 Rizal Street, Davao City' }).eq('key', 'store_address'));
must(await asAdmin.from('settings').update({ value: '0917 000 0000' }).eq('key', 'store_phone'));

// 2. Catalogue and opening stock.
const asManager = await signIn('manager');
const catalogue = {
  Drinks: [['Cola 330ml', 'DRK-COLA', 25, 60], ['Bottled water 500ml', 'DRK-WATR', 15, 80], ['Iced tea 500ml', 'DRK-ITEA', 30, 40], ['Coffee 3-in-1 sachet', 'DRK-COFF', 9, 150], ['Orange juice 1L', 'DRK-OJ1L', 85, 12], ['Energy drink', 'DRK-ENRG', 35, 4]],
  Snacks: [['Potato chips 60g', 'SNK-CHIP', 38, 30], ['Chocolate bar', 'SNK-CHOC', 45, 25], ['Peanuts 100g', 'SNK-PNUT', 28, 35], ['Crackers pack', 'SNK-CRAK', 12, 50], ['Gummy candies', 'SNK-GUMY', 20, 3]],
  Bakery: [['Pandesal (10 pcs)', 'BKR-PAND', 50, 20], ['White bread loaf', 'BKR-LOAF', 65, 10], ['Ensaymada', 'BKR-ENSY', 30, 15], ['Banana bread slice', 'BKR-BANB', 35, 2]],
  Household: [['Dish soap 250ml', 'HH-DISH', 55, 18], ['Laundry powder 1kg', 'HH-LNDR', 120, 9], ['Trash bags (10)', 'HH-TRSH', 60, 14], ['Matches', 'HH-MTCH', 5, 0]],
  'Personal care': [['Shampoo sachet', 'PC-SHMP', 8, 120], ['Toothpaste 100g', 'PC-TOOT', 75, 16], ['Bath soap', 'PC-SOAP', 40, 22], ['Tissue roll', 'PC-TISS', 18, 40]],
};
let order = 0;
const products = [];
for (const [cat, items] of Object.entries(catalogue)) {
  const c = must(await asManager.from('categories').insert({ name: cat, sort_order: (order += 10) }).select('id').single());
  const rows = must(await asManager.from('products').insert(items.map(([name, sku, price], i) => ({
    name, sku, price, category_id: c.id, low_stock_level: 5, barcode: `48000${String(order).padStart(3, '0')}${String(i).padStart(4, '0')}`,
  }))).select('id, sku, price'));
  products.push(...rows.map((r) => ({ ...r, stock: items.find((x) => x[1] === r.sku)[3] })));
}
must(await asManager.rpc('adjust_stock', { p_adjust: { batch_id: randomUUID(), type: 'receive', reason: 'Opening stock', items: products.filter((p) => p.stock > 0).map((p) => ({ product_id: p.id, quantity: p.stock + 40 })) } }));

// 3. Two weeks of sales. Sales are made through the real checkout, then the
//    sample ones are moved back in time so the reports have history.
const asCashier = await signIn('cashier');
const pick = (n) => [...products].sort(() => Math.random() - 0.5).slice(0, n);
const methods = ['cash', 'cash', 'cash', 'ewallet', 'card'];
let made = 0;
const todays = [];
for (let daysAgo = 13; daysAgo >= 0; daysAgo--) {
  const perDay = 3 + Math.floor(Math.random() * 5);
  for (let k = 0; k < perDay; k++) {
    const items = pick(1 + Math.floor(Math.random() * 4)).filter((p) => p.stock > 5).map((p) => ({ product_id: p.id, quantity: 1 + Math.floor(Math.random() * 3) }));
    if (!items.length) continue;
    const method = methods[Math.floor(Math.random() * methods.length)];
    const sale = { id: randomUUID(), items, payment_method: method, cash_received: method === 'cash' ? 1000 : null, payment_reference: method === 'cash' ? null : `REF${Math.floor(Math.random() * 1e6)}` };
    if (Math.random() < 0.15) Object.assign(sale, { discount_type: 'percent', discount_value: 5 });
    const s = must(await (k % 3 === 0 ? asManager : asCashier).rpc('checkout', { p_sale: sale }));
    made++;
    if (daysAgo > 0) {
      const hour = 8 + Math.floor(Math.random() * 11);
      await backdate(s.id, daysAgo, hour);
    } else todays.push(s);
  }
}
async function backdate(saleId, days, hour) {
  // Only for sample data: move a sale, its stock movements and refunds back in time.
  const { data: s } = await admin.from('sales').select('created_at, business_date').eq('id', saleId).single();
  const d = new Date(s.created_at);
  d.setUTCDate(d.getUTCDate() - days);
  d.setUTCHours(hour - 8, Math.floor(Math.random() * 60)); // store time is UTC+8
  const bd = new Date(`${s.business_date}T00:00:00Z`);
  bd.setUTCDate(bd.getUTCDate() - days);
  must(await admin.from('sales').update({ created_at: d.toISOString(), business_date: bd.toISOString().slice(0, 10) }).eq('id', saleId));
  must(await admin.from('stock_movements').update({ created_at: d.toISOString() }).eq('sale_id', saleId));
}

// 4. One refund and one void, so those screens and reports have examples.
if (todays.length >= 2) {
  const r = todays[0];
  must(await asManager.rpc('refund_sale', { p_refund: { id: randomUUID(), sale_id: r.id, reason: 'Customer returned an item', items: [{ sale_item_id: r.items[0].id, quantity: 1, back_to_stock: true }] } }));
  must(await asManager.rpc('void_sale', { p_sale_id: todays[1].id, p_reason: 'Rang up by mistake' }));
}
console.log(`Seeded: ${staff.length} users (password "${PASSWORD}"), ${products.length} products, ${made} sales.`);

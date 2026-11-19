// Clicks through the app in a real browser against LOCAL Supabase with the
// sample data from scripts/seed-local.mjs. Saves screenshots to SHOTS.
//   SHOTS=/tmp/shots node e2e/smoke.mjs
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const BASE = process.env.BASE_URL ?? 'http://localhost:5173';
const SHOTS = process.env.SHOTS ?? 'e2e-shots';
mkdirSync(SHOTS, { recursive: true });

const results = [];
const problems = [];
async function step(name, fn) {
  try {
    await fn();
    results.push(`PASS  ${name}`);
  } catch (e) {
    results.push(`FAIL  ${name}: ${e.message.split('\n')[0]}`);
  }
}
function expect(cond, msg) {
  if (!cond) throw new Error(msg);
}

const browser = await chromium.launch();

async function session(username, viewport = { width: 1366, height: 860 }) {
  const ctx = await browser.newContext({ viewport });
  const page = await ctx.newPage();
  page.on('console', (m) => m.type() === 'error' && problems.push(`[${username}] console: ${m.text()}`));
  page.on('pageerror', (e) => problems.push(`[${username}] page error: ${e.message}`));
  await page.goto(BASE);
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill('demo1234');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('navigation', { name: 'Main' }).first().waitFor();
  return page;
}
const tile = (page, name) => page.locator('section').getByRole('button', { name });
const shot = (page, name) => page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: false });

// --- Cashier --------------------------------------------------------------
const cashier = await session('cashier');
await step('cashier lands on the POS and sees products', async () => {
  await cashier.waitForURL(/\/pos$/);
  await tile(cashier, /Cola 330ml/).waitFor();
  await shot(cashier, '01-pos-empty');
});

await step('cashier sells by tapping and scanning, gets change', async () => {
  await tile(cashier, /Cola 330ml/).click();
  await tile(cashier, /Cola 330ml/).click();
  await tile(cashier, /Pandesal/).click();
  const search = cashier.getByLabel('Search products or scan a barcode');
  await search.fill('PC-SOAP');
  await search.press('Enter'); // like a barcode scanner
  await shot(cashier, '02-pos-cart');
  const charge = cashier.getByRole('button', { name: /^Charge/ }).last();
  expect((await charge.textContent()).includes('140.00'), `expected total 140.00, got "${await charge.textContent()}"`);
  await charge.click();
  await cashier.getByLabel('Cash received').fill('200');
  await shot(cashier, '03-payment');
  await cashier.getByRole('button', { name: 'Confirm sale' }).click();
  await cashier.getByText('Change due').waitFor();
  const change = await cashier.locator('p.text-4xl').textContent();
  expect(change.includes('60.00'), `expected change 60.00, got ${change}`);
  await shot(cashier, '04-sale-complete');
  await cashier.getByRole('button', { name: 'New sale' }).click();
});

await step('cashier discount above the 10% limit is refused', async () => {
  await tile(cashier, /Laundry powder/).click();
  await cashier.getByRole('button', { name: 'Discount' }).last().click();
  await cashier.getByLabel('Discount percent').fill('15');
  await cashier.getByText(/Cashiers can discount up to 10%/).waitFor();
  await cashier.getByLabel('Discount percent').fill('10');
  await cashier.getByRole('button', { name: 'Apply' }).click();
  const charge = await cashier.getByRole('button', { name: /^Charge/ }).last().textContent();
  expect(charge.includes('108.00'), `expected 108.00 after 10% off 120, got ${charge}`);
  await cashier.getByRole('button', { name: 'Clear' }).last().click();
});

await step('an out-of-stock product cannot be added', async () => {
  // Make a product with no stock, check the till refuses it, then delete it again.
  const helper = await session('manager');
  const name = `Empty shelf ${Date.now() % 100000}`;
  await helper.goto(`${BASE}/products`);
  await helper.getByRole('button', { name: 'Add product' }).click();
  await helper.getByLabel('Name').fill(name);
  await helper.getByLabel('SKU (product code)').fill(name.replace(/\s/g, '-'));
  await helper.getByLabel('Price', { exact: true }).fill('5');
  await helper.getByRole('button', { name: 'Save' }).click();
  await helper.getByRole('cell', { name, exact: true }).waitFor();
  const t = tile(cashier, new RegExp(name));
  await t.waitFor({ timeout: 10000 }); // arrives on the till by live update
  expect((await t.textContent()).includes('Out'), 'tile should say Out');
  expect(await t.isDisabled(), 'an out-of-stock tile should be disabled');
  await helper.getByRole('button', { name: `Remove ${name}` }).click();
  await helper.getByRole('button', { name: 'Delete permanently' }).click();
  await helper.getByText(`${name} was deleted.`).waitFor();
  await t.waitFor({ state: 'detached', timeout: 10000 });
  await helper.context().close();
});

await step('cashier cannot open manager pages', async () => {
  await cashier.goto(`${BASE}/reports`);
  await cashier.waitForURL(/\/pos$/);
  const nav = await cashier.getByRole('navigation', { name: 'Main' }).first().textContent();
  expect(!nav.includes('Reports') && !nav.includes('Products'), `cashier menu shows: ${nav}`);
});

await step('cashier sees own sales only', async () => {
  await cashier.goto(`${BASE}/sales`);
  await cashier.getByRole('heading', { name: 'Sales' }).waitFor();
  await cashier.locator('tbody tr').first().waitFor();
  const cashiers = await cashier.locator('tbody tr td:nth-child(3)').allTextContents();
  expect(cashiers.every((c) => c === 'Liza Cruz'), `saw other cashiers: ${[...new Set(cashiers)]}`);
  await shot(cashier, '05-cashier-sales');
});

// --- Manager --------------------------------------------------------------
const manager = await session('manager');
await step('manager dashboard shows today, chart and low stock', async () => {
  await manager.getByRole('heading', { name: 'Dashboard' }).waitFor();
  await manager.getByText('Net sales today').waitFor();
  await manager.locator('.recharts-bar-rectangle').first().waitFor();
  await shot(manager, '06-dashboard');
});

await step('live update: a stock change on one device shows on the till without reloading', async () => {
  await cashier.goto(`${BASE}/pos`);
  const energy = tile(cashier, /Energy drink/);
  const before = await energy.textContent();
  await manager.goto(`${BASE}/inventory`);
  await manager.getByRole('button', { name: 'Correct' }).click();
  await manager.getByLabel('Find a product').fill('Energy');
  await manager.getByRole('button', { name: /Energy drink/ }).click();
  await manager.getByLabel(/Change \(\+ or −\) for Energy drink/).fill('10');
  await manager.locator('dialog select').selectOption('Found');
  await shot(manager, '07-stock-correct');
  await manager.getByRole('button', { name: 'Save correction' }).click();
  await manager.getByText(/Stock updated/).waitFor();
  const n = Number(before.match(/(\d+) left/)?.[1] ?? 0);
  await tile(cashier, new RegExp(`Energy drink.*${n + 10} left`)).waitFor({ timeout: 8000 });
});

await step('manager refunds part of a sale', async () => {
  await manager.goto(`${BASE}/sales`);
  await manager.locator('tbody tr a').first().click();
  await manager.getByRole('button', { name: 'Refund' }).click();
  const qty = manager.locator('dialog input[type=number]:not([disabled])').first();
  await qty.fill('1');
  await manager.getByLabel('Reason').fill('Item was damaged');
  await shot(manager, '08-refund');
  // Printing a refund slip opens the print dialog; stub it in the test browser.
  await manager.evaluate(() => { window.print = () => {}; });
  await manager.locator('dialog').getByRole('button', { name: /^Refund / }).click();
  await manager.getByText(/Refund #\d+ saved/).waitFor();
  await shot(manager, '09-sale-detail');
});

await step('reports: daily, monthly, products and payments with totals', async () => {
  await manager.goto(`${BASE}/reports`);
  await manager.locator('tfoot').getByText('Total').waitFor();
  await shot(manager, '10-report-daily');
  await manager.getByRole('tab', { name: 'Products' }).click();
  await manager.getByRole('button', { name: 'Least selling' }).waitFor();
  await shot(manager, '11-report-products');
  await manager.getByRole('tab', { name: 'Payment methods' }).click();
  await manager.getByText('Sales by payment method').waitFor();
  await manager.getByRole('tab', { name: 'Discounts & refunds' }).click();
  await manager.getByText('Every discount, refund and void').waitFor();
  await shot(manager, '12-report-adjustments');
});

await step('reports export to Excel, CSV and PDF', async () => {
  await manager.getByRole('tab', { name: 'Daily' }).click();
  for (const label of ['Excel', 'CSV', 'PDF']) {
    const [dl] = await Promise.all([manager.waitForEvent('download'), manager.getByRole('button', { name: label, exact: true }).first().click()]);
    const name = dl.suggestedFilename();
    expect(/\.(xlsx|csv|pdf)$/.test(name), `odd file name ${name}`);
    await dl.saveAs(`${SHOTS}/${name}`);
  }
});

await step('products list and edit dialog', async () => {
  await manager.goto(`${BASE}/products`);
  await manager.getByRole('cell', { name: 'Cola 330ml', exact: true }).click();
  await manager.getByRole('heading', { name: 'Edit product' }).waitFor();
  await shot(manager, '13-product-edit');
  await manager.getByRole('button', { name: 'Cancel' }).click();
});

await step('manager deletes a product that was never sold', async () => {
  const sku = `TEST-${Date.now() % 100000}`;
  await manager.goto(`${BASE}/products`);
  await manager.getByRole('button', { name: 'Add product' }).click();
  await manager.getByLabel('Name').fill('Added by mistake');
  await manager.getByLabel('SKU (product code)').fill(sku);
  await manager.getByLabel('Price', { exact: true }).fill('9.50');
  await manager.getByRole('button', { name: 'Save' }).click();
  await manager.getByRole('cell', { name: 'Added by mistake', exact: true }).first().waitFor();
  await manager.getByRole('button', { name: 'Remove Added by mistake' }).first().click();
  await manager.getByText('has never been sold').waitFor();
  await shot(manager, '13b-remove-unsold');
  await manager.getByRole('button', { name: 'Delete permanently' }).click();
  await manager.getByText('Added by mistake was deleted.').waitFor();
  await manager.getByRole('cell', { name: sku }).waitFor({ state: 'detached' });
});

await step('a sold product offers "Deactivate instead", not delete', async () => {
  await manager.getByRole('cell', { name: 'Cola 330ml', exact: true }).click();
  await manager.getByRole('button', { name: 'Remove product' }).click();
  await manager.getByText(/has been sold .* so it cannot be deleted/).waitFor();
  expect(await manager.getByRole('button', { name: 'Delete permanently' }).count() === 0, 'delete offered for a sold product');
  await manager.getByRole('button', { name: 'Deactivate instead' }).waitFor();
  await shot(manager, '13c-remove-sold');
  await manager.getByRole('button', { name: 'Cancel' }).click();
  await manager.getByRole('cell', { name: 'Cola 330ml', exact: true }).waitFor();
});

await step('manager records a purchase with packs and a brand-new product', async () => {
  const juice = `Mango juice ${Date.now() % 100000}`;
  globalThis.__juice = juice;
  await manager.goto(`${BASE}/purchases/new`);
  await manager.evaluate(() => localStorage.removeItem('kat-pos-purchase-draft'));
  await manager.reload();
  // Existing product, bought as 2 boxes of 24 at 300 a box.
  await manager.getByLabel('Find a product to add').fill('Bottled water');
  await manager.getByRole('button', { name: /Bottled water/ }).click();
  await manager.getByLabel('Number of packs').first().fill('2');
  await manager.getByLabel('Pieces per pack').first().fill('24');
  await manager.getByLabel('Cost', { exact: true }).first().fill('300');
  // A product the shop has never sold: 12 pieces for 180 in total, selling at 25.
  await manager.getByRole('button', { name: 'New product' }).click();
  await manager.getByLabel('New product name').fill(juice);
  await manager.getByLabel('Number of packs').nth(1).fill('12');
  await manager.getByLabel('Cost', { exact: true }).nth(1).fill('180');
  await manager.getByLabel('Cost is per').nth(1).selectOption('total');
  await manager.getByLabel('Selling price', { exact: true }).fill('25');
  await manager.getByText('Margin 40%').waitFor(); // (25 - 15) / 25
  await shot(manager, '20-new-purchase');
  expect((await manager.getByText(/Total ₱780\.00/).count()) === 1, 'total should be 600 + 180');
  await manager.getByRole('button', { name: 'Save purchase' }).click();
  await manager.getByText('Purchase saved.').waitFor();
  await manager.getByRole('cell', { name: '₱12.50' }).waitFor(); // 300 / 24
  await shot(manager, '21-purchase-detail');
});

await step('the new product reaches the till, sells, and shows a profit', async () => {
  const juice = globalThis.__juice;
  await cashier.goto(`${BASE}/pos`);
  await tile(cashier, new RegExp(`${juice}.*12 left`)).click();
  await cashier.getByRole('button', { name: /^Charge/ }).last().click();
  await cashier.getByLabel('Cash received').fill('100');
  await cashier.getByRole('button', { name: 'Confirm sale' }).click();
  await cashier.getByText('Change due').waitFor();
  await cashier.getByRole('button', { name: 'New sale' }).click();
  await manager.goto(`${BASE}/reports`);
  await manager.getByRole('tab', { name: 'Profit' }).click();
  await manager.getByText('Gross profit', { exact: true }).first().waitFor();
  await shot(manager, '22-report-profit');
  await manager.getByRole('tab', { name: 'Products' }).click();
  const row = manager.locator('tbody tr', { hasText: juice });
  await row.waitFor();
  expect((await row.textContent()).includes('10.00') && (await row.textContent()).includes('40.0%'), `profit row: ${await row.textContent()}`);
});

await step('a purchase entered by mistake can be voided', async () => {
  await manager.goto(`${BASE}/purchases/new`);
  await manager.evaluate(() => localStorage.removeItem('kat-pos-purchase-draft'));
  await manager.reload();
  await manager.getByLabel('Find a product to add').fill('Tissue');
  await manager.getByRole('button', { name: /Tissue roll/ }).click();
  await manager.getByLabel('Number of packs').first().fill('5');
  await manager.getByLabel('Cost', { exact: true }).first().fill('10');
  await manager.getByRole('button', { name: 'Save purchase' }).click();
  await manager.getByText('Purchase saved.').waitFor();
  await manager.getByRole('button', { name: 'Void purchase' }).click();
  await manager.getByLabel('Reason').fill('Entered twice');
  await manager.locator('dialog').getByRole('button', { name: 'Void purchase' }).click();
  await manager.getByText(/Voided .* Entered twice/).waitFor();
  await manager.goto(`${BASE}/purchases`);
  await manager.getByText('Voided').first().waitFor();
  await shot(manager, '23-purchases-list');
});

await step('cashiers never see purchases or costs', async () => {
  await cashier.goto(`${BASE}/purchases`);
  await cashier.waitForURL(/\/pos$/);
  const nav = await cashier.getByRole('navigation', { name: 'Main' }).first().textContent();
  expect(!nav.includes('Purchases'), `cashier menu shows: ${nav}`);
  const leaked = await cashier.evaluate(async () => {
    // Ask the database directly, as a modified app could.
    const key = Object.keys(localStorage).find((k) => k.includes('auth-token'));
    const token = key ? JSON.parse(localStorage.getItem(key)).access_token : '';
    const res = await fetch('http://127.0.0.1:54321/rest/v1/product_costs?select=*', { headers: { apikey: token, Authorization: `Bearer ${token}` } });
    return (await res.json()).length;
  });
  expect(leaked === 0, `cashier could read ${leaked} costs`);
});

// --- Administrator ----------------------------------------------------------
const admin = await session('admin');
await step('admin creates a user through the server function', async () => {
  await admin.goto(`${BASE}/users`);
  await admin.getByRole('button', { name: 'Add user' }).click();
  await admin.getByLabel('Full name').fill('Ana Lim');
  await admin.getByLabel('Username').fill(`ana${Date.now() % 10000}`);
  await admin.getByLabel('Starting password').fill('welcome123');
  await admin.getByRole('button', { name: 'Save' }).click();
  await admin.getByText(/can now sign in as/).waitFor({ timeout: 15000 });
  await admin.getByRole('cell', { name: 'Ana Lim', exact: true }).first().waitFor();
  await shot(admin, '14-users');
});

await step('settings and audit log', async () => {
  await admin.goto(`${BASE}/settings`);
  await admin.getByLabel('Store name').waitFor();
  await shot(admin, '15-settings');
  await admin.goto(`${BASE}/settings/audit-log`);
  await admin.locator('tbody tr').first().waitFor();
  await shot(admin, '16-audit-log');
});

await step('backup screen explains that GitHub is not connected locally', async () => {
  await admin.goto(`${BASE}/backups`);
  await admin.getByText(/Backups are not set up yet|Could not reach the backup store/).waitFor({ timeout: 15000 });
  await shot(admin, '17-backups');
});

// --- Phone ------------------------------------------------------------------
const phone = await session('cashier', { width: 390, height: 844 });
await step('phone layout: product grid, cart bar and bottom menu', async () => {
  await tile(phone, /Iced tea/).click();
  await phone.getByRole('button', { name: /1 item/ }).waitFor();
  await shot(phone, '18-phone-pos');
  await phone.getByRole('button', { name: /1 item/ }).click();
  await shot(phone, '19-phone-cart');
});

await browser.close();
console.log(results.join('\n'));
if (problems.length) console.log('\nBrowser console problems:\n' + [...new Set(problems)].join('\n'));
process.exit(results.some((r) => r.startsWith('FAIL')) ? 1 : 0);

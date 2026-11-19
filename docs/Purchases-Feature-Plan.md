# Feature plan: Purchases (buying stock to resell)

**Status:** built and tested locally, 19 November 2026 (migration `20261119000004_purchases.sql`). Not yet live.
**For:** whoever builds it (John). Follows the conventions in [POS-Development-Blueprint.md](POS-Development-Blueprint.md).

## 1. What it adds

The shop buys goods from suppliers and sells them again. Today the app only knows *how many* of something arrived (**Inventory → Stock in**). It never records *what it cost*, so it cannot show profit.

This feature adds:

1. **Purchases:** record each delivery or shopping trip: supplier, date, invoice number, and for each item the quantity and what was paid. Stock goes up automatically.
2. **New products while buying:** if an item has never been stocked before, create it right on the purchase screen (name, category, selling price), without leaving to the Products page first.
3. **Cost and profit:** every product gets a cost price, kept up to date from purchases. Each sale remembers what its items cost, so reports can show **gross profit** and **margin** per day, month and product.
4. **Suppliers:** a short list of who you buy from, used to fill in purchases quickly and to report spending by supplier.

### In and out of scope

| In | Left out (can come later) |
|---|---|
| Recording purchases with costs, from one or more suppliers | Purchase orders sent to suppliers before delivery |
| Creating new products during a purchase | Tracking unpaid supplier bills or credit terms |
| Buying in packs (e.g. a box of 24) and stocking single units | Returning goods to a supplier (use a stock correction for now) |
| Average cost per product, profit on every sale | Tax (VAT) on purchases |
| Purchases, profit and stock-value-at-cost reports | Batch or expiry-date tracking |
| Voiding a purchase entered by mistake | Different costs per branch |

## 2. Key decisions

| Decision | Recommendation | Why |
|---|---|---|
| How cost is worked out | **Moving average cost** per product. Each purchase blends the new price into the old one by quantity. | Prices from suppliers change. Average cost gives steady, fair profit figures. "Last price paid" is also stored and shown. |
| Who can see costs | **Managers and administrators only.** Cashiers never see cost or profit, anywhere. | Costs and margins are business-sensitive. |
| Where costs are stored | In **separate tables** (`product_costs`, `sale_item_costs`) with manager-only rules, not as extra columns on `products` and `sale_items`. | Cashiers can read products and their own sale lines. A column added there would leak to them; a separate table cannot. |
| What happens to **Stock in** | Replace it with **New purchase**. Free or donated stock is a purchase with a cost of 0. **Correct** and **Count** stay as they are. | One way to add stock keeps the cost figures right. |
| Products that already exist | Give them a cost once: a **Cost price** field on the product (managers only), and a `cost` column in the CSV import. | Profit is only known for products that have a cost. Reports say which products are missing one. |
| Old sales | Sales made before the feature have no cost and are **left out of profit figures**, with a note on the report. | Inventing a cost for past sales would make old profit figures wrong. |
| Units | Stock stays in **single units**. A purchase line may say "2 boxes of 24 at ₱300 a box", and the app converts that to 48 units at ₱12.50 each. | Matches how goods are bought without complicating selling. |
| Cost precision | Unit cost to **4 decimal places** (e.g. ₱300 ÷ 24 = ₱12.5000; ₱100 ÷ 3 = ₱33.3333). Money totals stay at 2. | Avoids rounding drift on bulk buys. |

## 3. Database changes

All in one new migration, `supabase/migrations/2026xxxx_purchases.sql`, following the existing rules: row-level security on every new table, explicit grants, functions as the only way to change stock, and an audit log entry for every change.

### New tables

| Table | Holds | Important fields | Who can read |
|---|---|---|---|
| `suppliers` | Who you buy from | name (unique), phone, notes, is_active | Managers, admins |
| `purchases` | One row per delivery or shopping trip | id (made by the device, so a retry is recognised), purchase_no, branch_id, supplier_id (optional), supplier_ref (invoice number), purchase_date, total_cost, notes, status (completed / voided), created_by, void details | Managers, admins |
| `purchase_items` | Lines of a purchase | purchase_id, product_id, quantity (units), pack_size, packs, unit_cost (12,4), line_cost (12,2) | Managers, admins |
| `product_costs` | Current cost of each product | product_id, avg_cost (12,4), last_cost (12,4), last_purchased_at | Managers, admins |
| `sale_item_costs` | What each sold line cost at the time | sale_item_id, unit_cost (12,4) | Managers, admins |

### Changes to existing tables and views

- `stock_movements.type`: add `purchase` and `purchase_void`; add a `purchase_id` column.
- `branches`: add `last_purchase_no`, the same pattern as receipt numbers.
- `settings`: add `default_markup_percent` (e.g. 25), used to suggest selling prices.
- `stock_report` view: add `avg_cost` and `value_at_cost`. It is a security-invoker view joined to `product_costs`, so cashiers simply get empty cost columns.

### Database functions

**`record_purchase(p_purchase jsonb)`**: the only way to save a purchase. One all-or-nothing transaction. Managers and admins only.

1. Lock the branch row, then check whether this purchase id already exists. If it does, return it; a double tap saves once.
2. For each line, either use an existing `product_id`, or create the product from `new_product` (name, SKU or auto-generated SKU, barcode, category, selling price). A failed line cancels everything, including any new products.
3. Convert packs to units: quantity = packs × pack_size, and unit cost = pack price ÷ pack_size.
4. Update average cost before adding the stock: new average = (stock × old average + quantity × unit cost) ÷ (stock + quantity). With no stock or no previous cost, the new average is simply the unit cost. Also set the last cost.
5. Add the stock and write a `purchase` stock movement per line.
6. If a line says so, update the product's selling price in the same transaction (logged as a price change).
7. Number the purchase, write the audit entry, and return the purchase.

**`void_purchase(p_id, p_reason)`**: for a purchase entered by mistake.

- It is only allowed while the stock is still on hand. If any of it has been sold, the function refuses and suggests a stock correction instead.
- It removes the stock and writes `purchase_void` movements.
- It reverses the average cost: (stock × average − quantity × unit cost) ÷ (stock − quantity). If that leaves no stock or a negative result, the average is kept unchanged.
- A reason is required, and the void is logged.

**`checkout` (changed)**: after saving each line, also insert `sale_item_costs` with the product's current `avg_cost`, or no row when the product has no cost. No change for the cashier, and no extra round trip.

**`set_product_cost(p_product_id, p_cost)`**: sets a starting cost for an existing product (managers only, logged). It is used by the product form and the CSV import.

### Report functions

| Function | Returns |
|---|---|
| `report_purchases(from, to)` | Purchases per day or month and per supplier: number of purchases, units, total spent |
| `report_profit(from, to, period)` | Per period: net sales, cost of goods sold, gross profit, margin %, and a count of sold items with no cost |
| `report_products` (extended) | Adds cost of goods sold, gross profit and margin per product |

Cost of goods sold counts the cost of units sold, minus the cost of refunded units that went back on the shelf. Voided sales are excluded, as they are today.

## 4. Screens

**New menu item: Purchases** (managers and admins), placed next to Inventory.

1. **Purchases list:** date, purchase number, supplier, number of items, total cost and status, filtered by date range and supplier. A **New purchase** button.
2. **New purchase:** a full page rather than a pop-up, because a delivery can have many lines.
   - At the top: supplier (pick from the list or add a new one), date (today by default) and invoice number.
   - The lines table works like the till: search or scan to add an existing product, or press **+ New product** to add a row with name, category and selling price; the SKU is suggested.
   - Each line has quantity (or packs × pack size), and either the unit cost or the line total. Whichever is typed, the other is filled in.
   - Each line also shows the current selling price and the **margin at this cost**. It warns in amber when the margin is under 10%, and in red when the selling price is below cost. A **suggested price** comes from the markup setting, with a tick box to "Update selling price".
   - At the bottom: total units, total cost, and **Save purchase**.
   - The unfinished purchase is kept in the browser (like the till's cart), so a page refresh loses nothing.
3. **Purchase detail:** lines, totals, who entered it, **Print** (A4), and **Void purchase** with a reason.
4. **Suppliers:** under Purchases, a simple list to add, edit and deactivate.
5. **Product form:** for managers only, show average cost, last cost and margin, plus a **Cost price** field for setting a starting cost.
6. **Inventory:** **Stock in** becomes **New purchase**; add a "Value at cost" total next to "value at selling price".
7. **Reports:** new tabs **Purchases** and **Profit**. The Products tab gains Cost, Profit and Margin columns for managers. Exports include the new columns.
8. **Dashboard:** add one card, **Gross profit today**.
9. **CSV import:** an optional `cost` column.
10. **Settings:** default markup %.

## 5. Making sure it is right

**Database tests**, added to `supabase/tests/db.test.ts`:

- A purchase adds stock, writes movements and sets the average cost correctly. This includes the worked example: 10 at ₱20, then 30 at ₱24, gives an average of ₱23.00.
- Packs convert correctly (2 × 24 at ₱300 gives 48 units at ₱12.50).
- A purchase with a new product creates the product and its stock; if a later line fails, neither exists.
- The same purchase id sent ten times at once is saved once.
- A sale records its cost; the profit report equals net sales minus cost, checked against a hand calculation.
- A refund back to the shelf reduces cost of goods sold; a damaged refund does not.
- A void is refused once any of the stock has been sold, and is allowed otherwise, with stock and average cost reversed.
- Cashiers cannot read `purchases`, `purchase_items`, `suppliers`, `product_costs` or `sale_item_costs`, and their stock view shows no cost.
- Anonymous visitors cannot call the new functions.

**Browser checks**, added to `e2e/smoke.mjs`: record a purchase that includes a new product; see it on the till via live update; sell it; see the profit in Reports; confirm a cashier sees no cost anywhere.

## 6. Steps and estimate

About 8–9 working days, built and released in this order:

| Step | Work | Time |
|---|---|---|
| 1 | Migration: tables, rules, `record_purchase`, `void_purchase`, `set_product_cost`, checkout change, tests | 2.5 days |
| 2 | Suppliers page; New purchase page; purchase list and detail | 3 days |
| 3 | Cost on the product form and CSV import; Inventory value at cost | 1 day |
| 4 | Profit and Purchases reports, the extended Products report, dashboard card, exports | 1.5 days |
| 5 | Browser checks, a new section in the owner's guide, release | 1 day |

**Release notes:**

- Run the migration on the live project after pressing **Back up now**.
- Before going live, the owner sets starting costs for existing products, either via the product form or by re-importing a CSV with a `cost` column.
- Until a product has a cost, its sales show "no cost" in the profit report rather than a misleading profit.

## 7. Questions for the owner

The plan assumes the answer in brackets.

1. Do you want a supplier list, or just type the supplier's name on each purchase? *(A list.)*
2. Do you buy on credit and need to track what you still owe suppliers? *(No. Left out for now.)*
3. Should cashiers ever see cost or profit? *(No.)*
4. Do you buy in boxes or packs and sell single pieces? *(Yes, so packs are supported.)*
5. What markup do you usually add when setting a selling price? *(25%, changeable in Settings.)*
6. Is there anything you get without paying (samples, gifts) that you still sell? *(Record it as a purchase with a cost of 0.)*

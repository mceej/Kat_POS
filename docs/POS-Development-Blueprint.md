# Kat App POS — Simple Development Plan

**Version 2 (simplified, free services only) · 15 November 2026 · planning only, no code written yet**

A point-of-sale system for one small business that costs **$0 a month** to run. Sections 1–15 follow the fifteen deliverables in the project brief.

## The plan in one page

- **What it is:** a web app for selling, managing products and stock, and viewing sales reports. It works in the browser on a phone, tablet or PC, from the shop or from home.
- **Running cost:** $0 a month. It uses only free plans and free software.
- **Three free services:** Supabase (cloud database, sign-in, live updates), Vercel (puts the app online), GitHub (stores the code and makes the nightly backup).
- **No server to run:** the app talks directly to the database service, and the database itself enforces who may see and change what.
- **Correct sales and stock:** a sale and its stock deduction are saved together in one all-or-nothing step, and the same sale can never be saved twice.
- **Backups:** automatic every night, manual at any time, restore from inside the app, kept for 30 days.
- **Roles:** Administrator, Manager, Cashier.
- **Build time:** about 7–8 weeks for one developer.
- **What "free" costs:** a few limits you should know about, listed in section 3.3.

---

## 1. Project overview and objectives

A web-based point-of-sale system for a small shop. Staff sell from any device with a browser. Products, stock and sales live in one cloud database, so every device shows the same information.

**Objectives**

1. **Quick to sell:** a cash sale takes a few taps.
2. **Stock stays right:** it goes down automatically with each sale and is never deducted twice.
3. **One copy of the data, in the cloud:** nothing is stored on the devices. A lost or broken device loses nothing.
4. **Safe:** a backup every night, a way to restore it, and a personal login with a role for each staff member.
5. **Free to run and simple to maintain:** few parts, all well known.
6. **Able to grow:** more users and products at any time, and more branches later without a rebuild.

**Left out of version 1 on purpose, to keep it simple**

| Left out | What happens instead |
|---|---|
| Selling without internet | The brief rules out storing data on devices. See section 15 for the fallback. |
| Taking card or e-wallet payments through the POS | Staff take the payment on the terminal or phone as usual. The POS records which method was used. |
| Paying one sale with two methods | One method per sale. |
| Tax breakdown on receipts | Prices are final prices. |
| Screens for several branches | Version 1 runs one store. The database already tags stock and sales with a branch, so a second branch is a small addition later. |
| Manager approval by PIN at the till | A manager signs in to do a void or refund. |
| Product variants, customer accounts, loyalty, purchase orders, email alerts | Can be added later if needed. |

---

## 2. Functional and non-functional requirements

### 2.1 What the system does

| Area | Requirements |
|---|---|
| Products | Add, edit and deactivate products. Each has a name, description, category, price and SKU or barcode. Import a product list from a CSV file. |
| Stock | A quantity for every product. It drops automatically when a sale is completed and returns on a void or refund. Record stock coming in, corrections and counts, each with a reason. Keep a history of every change. Set a low-stock level per product and show alerts on screen. |
| Selling | Find products by search, barcode scan or category. Cart with increase, decrease and remove. Automatic subtotal and total. Discount as a percentage or an amount. Payment by cash, card, e-wallet or other. Automatic change for cash. Confirmation and printed receipt. Sales history. Void and refund by a manager or administrator, with a reason. |
| Reports | Daily, weekly and monthly sales. Best and least selling products. Discounts and refunds. Sales by payment method. Stock on hand and stock movements. Date filters. Export to Excel, CSV and PDF. |
| Users | Three roles. The administrator creates and manages accounts. An audit log records important actions. |
| Backups | Automatic nightly backup, manual backup, restore, 30 days kept. |
| Settings | Store name and address, receipt text, payment methods, low-stock default, cashier discount limit, automatic sign-out time. |

### 2.2 How well it must do it

- **Fast:** product search is instant, and a sale is saved in about a second.
- **Any device:** current Chrome, Edge, Safari and Firefox on phones, tablets and PCs.
- **Always the same data:** a change on one device shows on the others within a couple of seconds.
- **Reliable saving:** a sale is saved completely or not at all.
- **Secure:** encrypted connections, personal logins, roles enforced by the database.
- **Free:** no monthly cost.
- **Maintainable by one person:** few parts, standard tools, this document.

---

## 3. Recommended technology stack

### 3.1 The stack

Everything here is free.

| Need | Choice | Why |
|---|---|---|
| Screens | React with Vite and TypeScript, styled with Tailwind CSS and shadcn/ui | The most widely used tools, with ready-made clean components. The result is a set of plain files that any host can serve. |
| Cloud database | Supabase (PostgreSQL) | A real relational database in the cloud. It handles two sales at the same moment correctly and makes reports easy. |
| Backend and API | Supabase's built-in API, four database functions and two small server functions | No server to build, host, pay for or keep running. |
| Sign-in | Supabase Auth | Password storage and login sessions are handled for us. |
| Live updates | Supabase Realtime | Changes are pushed to every open device. |
| Hosting | Vercel (free Hobby plan) | Puts the app online with HTTPS and a free `vercel.app` address, and republishes automatically when the code changes. |
| Code and backups | GitHub private repository with GitHub Actions | Stores the code and runs the nightly backup job. |
| Exports and charts | SheetJS for Excel and CSV, jsPDF for PDF, Recharts for charts | Free libraries that run in the browser, so exports need no server. |

### 3.2 Why this is the simplest free option

- There are only two things to look after: the app's files and the database. There is no server to patch, restart or pay for.
- One service (Supabase) provides the database, the API, sign-in and live updates, already connected to each other.
- **Not chosen:** Firebase, because its database is not relational, which makes stock rules and reports harder. A rented server, because it is not free and needs upkeep. A spreadsheet, because it cannot safely handle two sales at the same moment.

### 3.3 Free-plan limits

Checked on the providers' own pages on 15 November 2026.

| Service | Free allowance | What it means for the shop |
|---|---|---|
| Supabase | 500 MB database, 5 GB of data transfer a month, 50,000 users, 200 devices connected live, 2 projects | Room for several years of sales. A shop making 100 sales a day uses roughly 60–70 MB a year. One project is for live use and one for testing. |
| Supabase | No automatic backups | We make our own every night (section 11). |
| Supabase | A project is paused after one week with no activity, and can be restored for 90 days | A shop that sells every week is never paused. After a long closure, un-pause it from the Supabase dashboard. |
| Supabase | Community support only, shared computing power, no uptime guarantee | Acceptable for a small shop. |
| Vercel | 100 GB of data transfer and 1,000,000 requests a month, 100 publishes a day | Far more than a shop's own devices will use. If a limit were ever passed, Vercel makes you wait up to 30 days, so usage is checked every few months. |
| Vercel | The free plan is for "personal or non-commercial use", and Vercel may shut down a free project without notice | The app is used only by staff inside the business. See section 15 for the fallback if Vercel ever objects. |
| GitHub | 2,000 job minutes a month, 500 MB of stored job files | The nightly backup uses a small part of this. |

**What is still not free:** the devices, a receipt printer and the internet connection. A custom web address is optional at about $10–15 a year; the free `vercel.app` address works fine.

**If the shop outgrows the free plan:** Supabase's paid plan starts at $25 a month and adds its own daily backups and no pausing. Moving to it needs no rebuild.

---

## 4. System architecture

```
 Phone / tablet / PC   (any browser, any location)
        │  HTTPS
        ├─────────────►  Vercel              delivers the app's screens
        │
        └─────────────►  Supabase            one cloud project
                          ├─ Sign-in
                          ├─ Database (PostgreSQL) with security rules
                          ├─ 4 database functions:
                          │    checkout · void sale · refund · adjust stock
                          ├─ Live updates to every open device
                          └─ 2 small server functions:
                               manage users · backups
                                     ▲
 GitHub (private) ── nightly job ────┘   copies the whole database, keeps 30 days
```

**How the parts communicate**

1. The browser loads the app from Vercel.
2. The user signs in through Supabase and the browser receives a short-lived pass that proves who they are.
3. Every read and write goes to Supabase over HTTPS with that pass. The database checks the user's role on every request.
4. Anything that touches money or stock goes through one of four database functions. Each one either finishes completely or changes nothing.
5. When products or stock change, Supabase pushes the change to every open device.
6. Every night GitHub connects to the database and saves a copy.

**API design.** There is no custom API server. The app makes three kinds of calls:

| Kind of call | Used for | Protected by |
|---|---|---|
| Direct reads and simple edits | Product lists, categories, settings, sales history | The database's security rules for each role |
| Four database functions | `checkout`, `void_sale`, `refund_sale`, `adjust_stock` | A role check inside each function. The app cannot write to the sales or stock tables any other way. |
| Two server functions | Creating and managing user accounts, running backups and restores | Administrator only. These hold the master keys, which never reach the browser. |

---

## 5. Database schema

Twelve tables.

```
branches ──< profiles                    categories ──< products
branches ──< stock >── products          products ──< stock_movements
branches ──< sales ──< sale_items >── products
             sales ──< refunds ──< refund_items >── sale_items
settings                                  audit_log
```

`A ──< B` means one A has many B.

| Table | Holds | Important fields |
|---|---|---|
| `branches` | The store. One row now, more later. | name, address |
| `profiles` | Staff accounts, linked to sign-in | full_name, username, role, branch_id, is_active |
| `categories` | Product groups | name, sort_order |
| `products` | What is sold | sku, barcode, name, description, category_id, price, low_stock_level, is_active |
| `stock` | Current quantity of each product | branch_id, product_id, quantity |
| `stock_movements` | The history of every stock change | product_id, change, quantity_after, type, reason, sale_id, user_id, created_at |
| `sales` | One row per sale | id, receipt_no, branch_id, cashier_id, status, subtotal, discount, total, payment_method, payment_reference, cash_received, change_given, created_at, void details |
| `sale_items` | The lines of a sale | sale_id, product_id, product_name, unit_price, quantity, line_total, refunded_quantity |
| `refunds` | One row per refund | sale_id, total, method, reason, created_by, created_at |
| `refund_items` | What was refunded | refund_id, sale_item_id, quantity, amount, back_to_stock |
| `settings` | Store settings | key, value |
| `audit_log` | Who changed what | user_id, action, table_name, record_id, old_values, new_values, created_at |

**Rules built into the database**

- Money is stored as exact decimals and the database does the final arithmetic, so there are no rounding surprises.
- Each sale line keeps its own copy of the product name and price. Old receipts stay true when a product changes later.
- Nothing with history is deleted. Products and users are deactivated. Sales are voided, not erased.
- The database refuses bad data by itself: SKU and barcode must be unique, quantities must be above zero, stock cannot go below zero, and a refund cannot exceed what was sold.
- Every table has security rules switched on (section 12).

---

## 6. User roles and permissions

| Can do | Administrator | Manager | Cashier |
|---|---|---|---|
| Sell and print receipts | Yes | Yes | Yes |
| Give a discount | Yes | Yes | Up to the limit in Settings |
| See sales history | All sales | All sales | Own sales |
| Void or refund a sale | Yes | Yes | No |
| Add and edit products and categories | Yes | Yes | No |
| Stock in, adjust, count | Yes | Yes | No |
| Dashboard, reports, exports | Yes | Yes | No |
| Manage users | Yes | No | No |
| Change settings | Yes | No | No |
| Backup and restore | Yes | No | No |
| View the audit log | Yes | No | No |

- These rules are enforced by the database. Hiding a button is only a convenience; a cashier's account cannot perform a manager's action even with a tampered app.
- A void or refund always needs a reason and is recorded with the name of the person who did it.
- A deactivated user loses access immediately.

---

## 7. Application pages and navigation

| # | Section | What is on it | Who sees it |
|---|---|---|---|
| 1 | Dashboard | Today's sales, number of sales, low-stock items, a 7-day sales chart | Administrator, Manager |
| 2 | Point of Sale | Search or scan, categories, cart, payment, receipt | Everyone |
| 3 | Products | Product list, add and edit, categories, CSV import | Administrator, Manager |
| 4 | Inventory Management | Stock list with a low-stock filter, stock in, adjust or count, movement history | Administrator, Manager |
| 5 | Sales and Transactions | List and search, sale details, reprint, void, refund | Everyone (cashiers see their own) |
| 6 | Reports | Daily, Weekly and Monthly sales, products, payment methods, discounts and refunds, stock, with export buttons | Administrator, Manager |
| 7 | User Management | Add, edit, reset password, deactivate | Administrator |
| 8 | Database Backup and Restore | Last backup, list of backups, Back up now, Download, Restore | Administrator |
| 9 | System Settings | Store details, receipt text, payment methods, limits, audit log | Administrator |

```
Sign in ─► Cashier ─► Point of Sale ⇄ Sales
        ─► Manager ─► Dashboard ─► POS · Products · Inventory · Sales · Reports
        ─► Admin   ─► Dashboard ─► everything
```

**A sale:** add items, tap Charge, choose the payment method, enter the cash received, tap Confirm, print the receipt, start the next sale.

The menu is a sidebar on PCs and tablets and a bar at the bottom on phones. Each role sees only its own sections.

---

## 8. UI and UX recommendations

- **One main action per screen.** On the POS it is the Charge button, and it is the biggest thing on the screen.
- **Few steps.** Anything a cashier does all day takes one tap or one scan.
- **Plain words.** "Not enough stock: 2 left", never an error code.
- **Calm look.** White background, one accent colour, readable 16 px text, large prices and totals.
- **Big touch targets.** Buttons at least 44 px tall. Icons always have a label.
- **Same pattern everywhere.** Every list has search and filters in the same place, and every form saves the same way.
- **No clutter.** No decorative animation, no crowded dashboards, and a confirmation question only before something that cannot be undone.

**The POS screen**

```
┌───────────────────────────────────────────────┬────────────────────────────┐
│ Search or scan…                               │ Current sale    (3 items)  │
│ [All] [Drinks] [Snacks] [Household] [More ▾]  │ Cola 330ml     − 2 +  90.00│
│ ┌─────────┐ ┌─────────┐ ┌─────────┐ ┌───────┐ │ Bread          − 1 +  55.00│
│ │ Cola    │ │ Bread   │ │ Soap    │ │ Rice  │ │ Soap           − 1 +  38.00│
│ │ 45.00   │ │ 55.00   │ │ 38.00   │ │ 310.00│ │                            │
│ │ 24 left │ │ 3 left  │ │ 12 left │ │ Out   │ │ Subtotal            183.00 │
│ └─────────┘ └─────────┘ └─────────┘ └───────┘ │ Discount              0.00 │
│                                               │ TOTAL               183.00 │
│                                               │ [ Discount ]  [ Clear ]    │
│                                               │ [     CHARGE  183.00     ] │
└───────────────────────────────────────────────┴────────────────────────────┘
```

- The search box is always ready, so a barcode scanner works without touching the screen.
- Tapping a product adds one to the cart. Plus and minus change the quantity.
- The payment screen has large method buttons, quick cash amounts, and the change shown in large type.
- On a phone the products fill the screen and the cart opens from a bar at the bottom showing the item count and total.

---

## 9. Core features and implementation approach

### 9.1 Checkout

This is the one part that must be exactly right, so it runs inside the database as a single function called `checkout`. In one all-or-nothing step it:

1. Confirms the user is signed in and active.
2. Checks whether this sale was already saved. The app gives every sale a unique id before sending it and reuses that id if it has to retry. If the id is already in the database, the function returns the saved sale and stops. This is what prevents duplicate sales from a double tap or a weak connection.
3. Looks up the current prices itself. It does not trust prices sent by the device. If the total differs from what the cashier saw, it stops and the cashier reviews the cart.
4. Deducts stock for each item using a guarded update:

   ```sql
   UPDATE stock
      SET quantity = quantity - $qty
    WHERE branch_id = $branch
      AND product_id = $product
      AND quantity >= $qty;      -- only if enough is left
   ```

   If any item does not have enough stock, everything is cancelled and the cashier is told which item.
5. Saves the sale, its lines, and one stock-history row per item.
6. Returns the receipt. Other devices see the new stock figures through live updates.

**Why two tills cannot sell the same last item.** When two sales reach for the same product, the database makes the second one wait for the first, then checks the "only if enough is left" condition again. The second sale finds nothing left and is refused.

### 9.2 Discounts and payments

- One discount per sale, as a percentage or an amount. Cashiers can discount up to a limit set in Settings; above that, a manager or administrator makes the sale.
- One payment method per sale. For cash, the cashier enters the amount received and the change is shown. For card or e-wallet, staff take the payment as they do today and the POS records the method and an optional reference number.

### 9.3 Receipts

Printed from the saved sale using the browser's print function, with layouts for 58 mm and 80 mm receipt paper. It shows the store name, receipt number, date, cashier, items, discount, total, payment method, cash received and change, plus a footer message. Any receipt can be reprinted from the sales history.

### 9.4 Voids and refunds

- **Void** cancels a whole sale made by mistake. The stock returns, and the sale stays in the history marked as voided and leaves the day's totals.
- **Refund** is for items a customer brings back. The manager picks the items and quantities and says whether they go back on the shelf.
- Both run as database functions, need a manager or administrator and a reason, and are written to the audit log.

### 9.5 Products and stock

- Simple forms for products and categories. A product is deactivated instead of deleted, so old sales stay intact.
- CSV import checks every row first and shows any problems before saving.
- Stock in, corrections and counts all go through the `adjust_stock` function, which updates the quantity and adds a history row with who did it and why.

### 9.6 Low-stock alerts

Each product has a low-stock level. When its quantity reaches that level, it shows as a count on the Inventory menu, in a list on the dashboard, and as a marker on the POS. This is worked out live from the current stock, so it is never out of date.

### 9.7 Reports and exports

The database calculates each report straight from the sales data. Every report has date filters and three export buttons. Excel, CSV and PDF files are created in the browser from the same rows shown on screen, so an export always matches the screen.

| Report | Shows |
|---|---|
| Sales (Daily, Weekly, Monthly) | Total sales, number of transactions, items sold, discounts, refunds and net sales, with a comparison to the previous period |
| Products | Best and least sellers by quantity and by sales value, including products that sold nothing |
| Payment methods | Totals for cash, card, e-wallet and other |
| Discounts and refunds | Totals, plus each void and refund with who did it and why |
| Stock | Quantity on hand, low-stock items, and the movement history |

Net sales means sales minus discounts minus refunds. Voided sales are not counted.

### 9.8 Dashboard

Four numbers (today's sales, number of sales, average sale, low-stock items), one 7-day chart and a short low-stock list. Cashiers skip it and open straight to the POS.

### 9.9 Audit log

The database records changes automatically: products and prices, stock adjustments, users and roles, settings, voids, refunds, backups and restores. Each entry shows who, when, and the old and new values. The app cannot edit or delete entries.

---

## 10. Cloud database setup and synchronization

### 10.1 Setup

1. Create free accounts on GitHub, Supabase and Vercel, each with two-step sign-in turned on.
2. Create two Supabase projects in the region nearest the shop: one for live use and one for testing.
3. Create the tables, security rules and functions from SQL files kept in GitHub. The test and live databases are then identical, and every change is tracked.
4. Switch on security rules for every table and switch off public sign-up, so only the administrator can create accounts.
5. Switch on live updates for products and stock.
6. Connect Vercel to the GitHub repository, so every code update is published automatically. The person connecting it must be the repository's owner on GitHub.
7. Add the nightly backup job in GitHub.

### 10.2 Synchronization

- There is one database. Devices keep nothing except the cart that is being built.
- When the POS opens, it loads the products and stock and then listens for changes. A change made on any device appears on the others within a second or two.
- The app also reloads when it is reopened or the connection returns, so a missed update corrects itself.
- The database checks stock and price again at the moment of sale. A screen that is slightly out of date can cause a refused sale, never a wrong one.

| Situation | What happens |
|---|---|
| Two cashiers sell the last item at the same moment | One sale succeeds. The other is told the item is out of stock. |
| Confirm is tapped twice, or the connection drops while saving | The sale is saved once, because both attempts carry the same sale id. |
| A price changes while the item is in a cart | The sale is stopped and the cashier sees the new total to confirm. |
| The internet goes down | A clear message appears and selling pauses. The cart stays on screen. |
| A user is deactivated | They lose access on their next action. |

---

## 11. Backup and restoration

Supabase's free plan has no backups of its own, so the system makes them.

**How it works**

- **Automatic:** every night a free scheduled job on GitHub copies the whole database (structure, data and user accounts) and stores the copy in the private GitHub repository. The job then test-restores the copy to prove it is usable. If anything fails, GitHub emails the developer.
- **Manual:** the Back up now button runs the same job immediately. Use it before a big change such as a price update or a stock count.
- **Kept for:** 30 days. This is shortened if the backup files grow large, to stay inside GitHub's free 500 MB.
- **Extra copy:** once a month the administrator downloads a backup from the Backup screen and keeps it somewhere else, such as Google Drive.

**The Backup and Restore screen** shows the date of the last backup (in red if it is more than two days old), the list of backups, and the Back up now, Download and Restore buttons.

**Restoring**

1. Pick a backup. The screen shows its date and warns that sales made after it will be removed.
2. Type RESTORE to confirm.
3. The system first takes a fresh backup, so the restore itself can be undone. It then replaces all business data with the chosen backup in one all-or-nothing step. This takes about two minutes, and nobody should sell during it.
4. Everyone reopens the app.

**If something goes wrong**

| Problem | What to do |
|---|---|
| A wrong edit or deactivation | Usually fixed by hand from the audit log, which shows the old value. Otherwise restore. |
| The Supabase project was paused | Un-pause it from the Supabase dashboard within 90 days. |
| The Supabase project is lost | Create a new free project, load the latest backup, and point the app at it. A step-by-step guide will be kept in `docs/restore-guide.md`. At most one day of sales is lost. |
| The app's address does not load | The data is unaffected, because none of it is on Vercel. Wait for Vercel to recover, or publish the app on another free host. |

**Retention.** Sales and stock history are never deleted automatically. Nightly backups are kept 30 days. The monthly downloaded copies are kept as long as the owner wants.

The backup runs nightly, so the worst case is losing one day. If that is too much, the same free job can run twice a day.

---

## 12. Security considerations

- **Personal accounts.** Everyone has their own login. Supabase stores passwords hashed, never readable. Only the administrator can create accounts.
- **Roles enforced in the database.** Every table has security rules. Even a tampered app cannot read or change what the role does not allow.
- **Money and stock are protected twice.** The app cannot write to the sales or stock tables directly. It can only call the four functions, and each one checks the role again.
- **Encrypted connections.** HTTPS everywhere, provided automatically by Vercel and Supabase.
- **Automatic sign-out.** After 30 minutes without activity (changeable in Settings) the app signs the user out. Login passes expire every hour and renew only while the app is in use. The sign-out timer is run by the app, because Supabase's server-side inactivity limit is a paid feature.
- **Input checks.** Forms check what is typed, and the database checks again. The Supabase library sends values separately from commands, which blocks SQL injection, and React displays text safely, which blocks injected scripts.
- **Master keys stay out of the app.** The database password, the Supabase master key and the GitHub token live only in Supabase's and GitHub's secret stores. The key inside the app is the public one, which is safe because of the security rules.
- **Audit log** of important actions, which the app cannot change.
- **Duplicate protection** through the unique sale id.
- **No card details.** Card numbers are never typed into or stored by the system.
- **Clean failures.** When something fails the user gets a clear message and nothing is left half-saved.

---

## 13. Development phases and roadmap

| Phase | Time | What gets built | Finished when |
|---|---|---|---|
| 1. Setup and accounts | 1 week | The three accounts, test and live databases, tables and security rules, sign-in, user management, the app's frame and menu | Each role can sign in and sees only its own menu. |
| 2. Products and stock | 1 week | Categories, products, CSV import, stock in, adjust and count, movement history, low-stock alerts | The real product list is imported and stock can be counted. |
| 3. Selling | 2 weeks | POS screen, cart, discount, payment and change, the checkout function, receipts, sales history, live updates | A sale works on phone, tablet and PC, prints a receipt and updates stock on the other devices. |
| 4. Refunds and reports | 1.5 weeks | Void and refund, dashboard, all reports, exports | Report totals match a hand-checked day. |
| 5. Backups and finishing | 1 week | Nightly backup, Backup and Restore screen, audit log screen, settings, polish | A restore has been rehearsed on the test database. |
| 6. Trial and launch | 1 week | Staff training and a one-week trial alongside the current method | Daily totals match and the owner signs off. |

Total: about 7–8 weeks for one developer.

---

## 14. Testing and deployment

**Testing**

- **The four database functions** get automatic checks: totals are right; 20 sales at once for the last item give exactly one success; the same sale sent twice is saved once; a refund cannot exceed what was sold.
- **Access:** sign in as a cashier and as a manager and confirm that each can do only what section 6 allows. Confirm that every table has security rules switched on.
- **Hands-on:** a checklist run on a real phone, tablet and PC, with the real printer and scanner.
- **Backup:** a restore rehearsed on the test database.
- **Trial:** one week alongside the current method, comparing totals every day.

**Deployment**

- The code lives on GitHub. Every update to the main version is published by Vercel within a couple of minutes. A bad update is undone by rolling back to the previous version in Vercel's dashboard. After a rollback, Vercel holds new updates until one is promoted by hand.
- Database changes are SQL files, applied to the test database first and then to the live one. Press Back up now before any change to the live database.
- Before launch: real products and stock loaded, staff accounts created, receipts printing, restore rehearsed, and a one-page guide at the till that includes what to do when the internet is down.

---

## 15. Potential challenges and recommended solutions

| Challenge | Solution |
|---|---|
| The limits of free plans: 500 MB, pausing after a week unused, no provider backups, no support | Our own nightly backup, an un-pause step after long closures, and a storage check every few months. The first paid step is $25 a month and needs no rebuild. |
| Vercel's free plan is for personal or non-commercial use, and Vercel can shut down a free project without notice | The app is used only by staff inside the business. Vercel decides what counts as non-commercial, so there is a small risk it objects. None of the shop's data is on Vercel, so the fix is to publish the same files on another free host, which takes under an hour. Publishing a spare copy on a second free host in advance keeps a backup address ready. |
| No internet in the shop | Keep a phone hotspot as a second connection. Write sales on paper during an outage and enter them afterwards. |
| Security depends on the database rules being right | Rules on every table, money and stock changed only through the four functions, and the access test in section 14 before launch. |
| Receipt printers behave differently on different devices | Choose the device and printer together and test printing in the first week of Phase 3. A Windows PC or Android tablet using the printer's own driver is the easiest setup. Many low-cost receipt printers do not work with iPads. |
| Recorded stock drifts from the shelf | Count regularly using the stock count screen. The movement history shows where differences came from. |
| A backup fails without anyone noticing | GitHub emails on failure, and the Backup screen shows the last backup date in red when it is old. |
| Official receipt rules | Some countries require POS software that issues official invoices to be registered with the tax authority; the Philippines (BIR) is one example. This plan produces plain sales receipts. Check with an accountant if official ones are needed. |
| Only one person knows the system | A standard, widely used stack and this document mean another developer can take over. |

---

## Questions for you

The plan assumes the answer shown. Tell me if any is different.

| # | Question | Assumed |
|---|---|---|
| 1 | One store, or more than one at launch? | One. A second store adds about a week of work. |
| 2 | Which devices and receipt printer will be used? | An Android tablet or Windows PC with an 80 mm receipt printer. |
| 3 | May a cashier sell an item when its stock shows zero? | No. |
| 4 | How large a discount may a cashier give? | Up to 10%. |
| 5 | Is there a product list in a spreadsheet to import? | Yes. |
| 6 | Are plain sales receipts enough? | Yes. |

---

## Sources checked (15 November 2026)

- Supabase pricing and free-plan limits: https://supabase.com/pricing
- Supabase project pausing: https://supabase.com/docs/guides/platform/free-project-pausing
- Supabase guide to automated backups with GitHub Actions: https://supabase.com/docs/guides/deployment/ci/backups
- Supabase sessions: https://supabase.com/docs/guides/auth/sessions
- Vercel Hobby plan: https://vercel.com/docs/plans/hobby
- Vercel rollback: https://vercel.com/docs/instant-rollback
- Vercel with GitHub: https://vercel.com/docs/git/vercel-for-github
- GitHub Actions included minutes and storage: https://docs.github.com/en/billing/concepts/product-billing/github-actions
- Vercel terms of service: https://vercel.com/terms

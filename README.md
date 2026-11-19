# Kat POS

A web point-of-sale system for a small shop: selling, products, stock, sales history, refunds, reports, users and backups. It runs in any browser on a phone, tablet or PC and costs nothing to host. The plan behind it is in [docs/POS-Development-Blueprint.md](docs/POS-Development-Blueprint.md).

| Part | Where it runs | Folder |
|---|---|---|
| The app (screens) | Vercel, free Hobby plan | `src/` |
| Database, sign-in, live updates | Supabase, free plan | `supabase/migrations/` |
| User management and backup controls | Supabase Edge Functions | `supabase/functions/` |
| Nightly backup and restore | GitHub Actions | `.github/workflows/`, `scripts/` |

Money and stock only change through four database functions (`checkout`, `void_sale`, `refund_sale`, `adjust_stock`). Each runs as one all-or-nothing transaction, re-prices the cart itself, refuses to take stock below zero, and recognises a retried request so a sale is never saved twice. Every table has row-level security, so a cashier's account cannot do a manager's job even with a modified app.

---

## One-time setup

Allow about an hour. You need three free accounts: **GitHub**, **Supabase** and **Vercel**. Turn on two-step sign-in for each.

### 1. Put the code on GitHub

1. Create a **private** repository and push this folder to it. (Done: `mceej/Kat_POS`.)
2. Create a second, empty **private** repository for backups. Do not connect it to Vercel. (Done: `mceej/Kat_POS-backups`.)

### 2. Create the database (Supabase)

1. In Supabase, create a project in the region closest to the shop. Save the database password somewhere safe.
2. Open **SQL Editor** and run every file in `supabase/migrations/`, oldest first by file name (`…000001_schema.sql`, `…000002_functions.sql`, `…000003_delete_product.sql`, `…000004_purchases.sql`). Each should end with "Success".
3. **Authentication → Sign In / Providers → Email**: keep Email on, turn **off** "Allow new users to sign up", and set the minimum password length to 8.
4. **Create the first administrator**: **Authentication → Users → Add user → Create new user**. Use an email of the form `yourname@staff.katpos.local` (staff sign in with just the part before `@`), choose a password, and tick **Auto Confirm User**. The very first account automatically becomes the administrator. Every later account is created from the app's **Users** page.
5. **Project Settings → API**: copy the **Project URL** and the **publishable** (or `anon`) key for step 4.
6. **Settings** in the app (after step 4): set the store name, currency and time zone. The time zone decides which day a late sale belongs to. It starts as Asia/Manila with ₱.

### 3. Deploy the two server functions

With Node.js installed, from this folder:

```bash
npx supabase login
npx supabase link --project-ref <your-project-ref>      # the ref is in the Project URL
npx supabase functions deploy admin-users
npx supabase functions deploy backups
```

Then set the functions' secrets (**Edge Functions → Secrets**, or with `npx supabase secrets set NAME=value`):

| Secret | Value |
|---|---|
| `STAFF_EMAIL_DOMAIN` | `staff.katpos.local` (must match `VITE_STAFF_EMAIL_DOMAIN`) |
| `ALLOWED_ORIGIN` | Your app's address from Vercel, e.g. `https://kat-pos.vercel.app` (add after step 4) |
| `GITHUB_TOKEN` | The token from step 5 |
| `GITHUB_CODE_REPO` | `mceej/Kat_POS` |
| `GITHUB_BACKUP_REPO` | `mceej/Kat_POS-backups` |

### 4. Put the app online (Vercel)

1. In Vercel: **Add New → Project**, import the `Kat_POS` repository. Vercel detects Vite; keep the defaults.
2. Add two **Environment Variables**: `V_SUPABASE_URL` and `V_SUPABASE_KEY` (from step 2.5). Names starting with `VITE_` work too. Only add `V_STAFF_EMAIL_DOMAIN` if you change the staff email domain from `staff.katpos.local`.
3. Deploy. After changing a variable, use **Deployments → ⋯ → Redeploy**, because the values are built into the app. Open the `….vercel.app` address and sign in with the administrator's username.

Every push to the `main` branch republishes the app. **Deployments → Instant Rollback** undoes a bad update. Vercel's free plan is for personal or non-commercial use; this app is used only by staff inside the business. If Vercel ever objects, the `dist/` folder from `npm run build` can be published on any static host, and no data is affected.

### 5. Turn on backups (GitHub Actions)

1. Create a **fine-grained personal access token** (GitHub → Settings → Developer settings) limited to the two repositories, with **Contents: Read and write** and **Actions: Read and write**. Use it for `GITHUB_TOKEN` above and `BACKUP_REPO_TOKEN` below.
2. In the `Kat_POS` repository, **Settings → Secrets and variables → Actions**:
   - Secret `SUPABASE_DB_URL`: in Supabase, **Connect → Session pooler**, copy the connection string and put the database password in it. (GitHub's machines cannot reach the "direct" address.)
   - Secret `BACKUP_REPO_TOKEN`: the token.
   - Variable `BACKUP_REPO`: `mceej/Kat_POS-backups`. (Done.)
3. The nightly Backup job is paused until the two secrets above exist. Turn it on with **Actions → Backup → Enable workflow**, then **Run workflow** once and check it finishes. The app's Backup screen should then show the time.

The job runs every night at 02:00 Manila time (change the `cron` line in `.github/workflows/backup.yml` for another time zone). Each run makes two files, checks that the backup restores into a scratch database, keeps the last 30 days, and records the time in the app. That nightly write also keeps the free Supabase project from being paused.

Backups contain every sale and the staff accounts' password hashes. Keep the backup repository private, and download a copy once a month to keep somewhere else.

---

## Trying it on your own computer

Needs Docker Desktop running. Everything stays on this computer.

```bash
npx supabase start                      # local database, sign-in and live updates (first run downloads images)
npx supabase functions serve --env-file supabase/functions/.env.local   # in a second terminal
npx supabase status -o env              # shows the local URL and keys
```

Put the local `API_URL` and `ANON_KEY` into `.env.local` as `VITE_SUPABASE_URL` and `VITE_SUPABASE_KEY`, then load sample data and start the app:

```bash
SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=… SUPABASE_SERVICE_ROLE_KEY=… node scripts/seed-local.mjs
npm run dev                             # http://localhost:5173
npm run e2e                             # clicks through every role in a real browser
```

Sample sign-ins (password `demo1234`): `admin`, `manager`, `cashier`. `npx supabase stop` shuts it all down; `npx supabase db reset` wipes the local data. Backup & Restore cannot work locally because it needs GitHub.

## Working on the code

```bash
npm install
cp .env.example .env.local   # then fill in the two Supabase values
npm run dev                  # http://localhost:5173
```

| Command | What it does |
|---|---|
| `npm run build` | Type-checks and builds the app into `dist/` |
| `npm test` | Unit tests for the cart arithmetic |
| `npm run test:db` | 35 database tests: permissions, checkout, the last-unit race, duplicate sales, voids, refunds, stock, removing products, purchases and average cost, profit, reports, settings, audit log |

`npm run test:db` needs a throwaway PostgreSQL 15 or newer. It creates and deletes a database called `kat_pos_test`; point it at a server with `TEST_DB_URL=postgres://postgres@localhost:5432/postgres npm run test:db`. `supabase/tests/shim.sql` stands in for the parts of Supabase the migrations need.

**Changing the database later**: add a new numbered file in `supabase/migrations/`, run it on a test project first, press **Back up now**, then run it on the live project. New tables must get `enable row level security` and explicit grants, as in the first migration, because Supabase grants access to new tables by default.

---

## When something goes wrong

| Problem | What to do |
|---|---|
| The internet is down | The app shows a banner and stops charging; the cart is kept. Use a phone hotspot, or write sales on paper and enter them later. |
| A sale's answer never arrived | The till checks whether that sale was saved before allowing changes, so pressing Confirm again never charges twice. |
| "This account is not active" | An administrator activates the user under **Users**. |
| The app says it is not connected | `V_SUPABASE_URL` or `V_SUPABASE_KEY` is missing in Vercel. Add them and redeploy. |
| Supabase paused the project (after a week with no activity) | Supabase dashboard → the project → **Restore**. Possible for 90 days. The nightly backup normally prevents this. |
| A wrong price or product edit | **Settings → Audit log** shows the old value; put it back by hand. |
| Bigger mistakes | **Backup & Restore → Restore**. The screen shows how many sales would be removed. A fresh backup is taken first, so a restore can be undone. Users and the audit log are never rewound, and receipt numbers are never reused. |
| The Supabase project is lost | Create a new project. Download the latest `full-backup.tar.gz` from the backup repository; it holds `roles.sql`, `schema.sql` and `data.sql` made by the Supabase CLI, including the staff accounts. Load them into the new project with `psql` in that order, following Supabase's "Backup and restore using the CLI" guide. Then put the new project's URL and key in Vercel, redeploy the two functions, and update `SUPABASE_DB_URL` in GitHub. At most one day of sales is lost. |
| Supabase refuses the staff email address | Some address checks reject made-up domains. Use a domain the shop owns instead, for example `staff.yourshop.com`, in both `VITE_STAFF_EMAIL_DOMAIN` and `STAFF_EMAIL_DOMAIN`. No email is ever sent to it, because accounts are confirmed automatically. |
| Backups stopped | The Backup screen turns red after two days. Check **Actions** in the GitHub repository; GitHub also emails on failure. |
# Kat_POS

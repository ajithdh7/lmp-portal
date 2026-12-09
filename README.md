# Fabtech Engineering LLC — LMP Portal

Logistics Management Portal for import clearance and export documentation. It turns SAP Business One PO/SO exports into
work queues, tracks full and partial shipments, runs the customs clearance and export steps with receipts, and posts the
costs to project codes for Finance.

| Layer | Choice |
| --- | --- |
| Web app | React 19 + TypeScript + Vite, React Router |
| API | Node.js 22 + Express 5 + TypeScript, zod validation |
| Database | PostgreSQL 16 (plain SQL migrations in `server/migrations`) |
| Auth | Email + password (bcrypt), JWT in an httpOnly cookie, role-based permissions |
| Files | Receipts and shipping documents on a disk volume (`STORAGE_DIR`), metadata in Postgres |
| SAP import | `.csv` and `.xlsx` (exceljs / csv-parse) |
| Deploy | One Docker image (API serves the web app) + Postgres via Docker Compose |

## Quick start with Docker

```bash
cp .env.example .env          # then edit the CHANGE_ME values
docker compose up -d --build
```

Open http://localhost:8080 and sign in with `ADMIN_EMAIL` / `ADMIN_PASSWORD` from `.env`. Change the password under
Settings → My account, then add your team under Settings → Team / users.

To try it with the sample data from the original prototype, set `SEED_DEMO=true` in `.env` before the first start. Demo
users are `jyothish@` (Admin), `jeffrey@` (Customs Officer), `glorian@` (Logistics Officer) and `stephan@fabtech.ae`
(Finance), all with `DEMO_PASSWORD` (default `Fabtech@2025`). Don't enable demo data on a live system.

## Run in GitHub Codespaces

Click **Code → Codespaces → Create codespace on main**. The container installs everything, creates the database with
the demo data and starts the app; open the **LMP Portal** port (5173) from the Ports tab and sign in as
`jyothish@fabtech.ae` / `Fabtech@2025`. Run `bash .devcontainer/start.sh` to restart the app after a rebuild.

Each time the codespace opens, `start.sh` pulls the latest `main` first (only when you are on a clean `main`), so UAT always
runs the newest version; database migrations then apply on start. Set `LMP_AUTO_PULL=0` to turn this off.

## Email (booking requests and supplier links)

Booking requests to forwarders and supplier notification links can be sent two ways from the PO page:

- **Open in Outlook** always works: it opens the prepared message in the user's own mail app and LMP logs it as *prepared*
  (LMP cannot see whether it was actually sent).
- **Send from LMP** sends the email directly and logs it as *sent*, with the full text, on the PO's communication log.
  It turns on when `SMTP_HOST` is set (see `.env.example`). For Microsoft 365 use `smtp.office365.com`, port 587, and a
  mailbox with SMTP AUTH enabled. Set `PUBLIC_URL` so supplier links in emails point to the right address.

## Local development

Needs Node 22+ and a PostgreSQL 16 database.

```bash
npm run install:all
cp server/.env.example server/.env     # point DATABASE_URL at your database
npm --prefix server run seed:demo       # migrate + reference data (+ demo data)
npm run dev:api                          # API on :4000
npm run dev:web                          # web on :5173, proxies /api to :4000
```

`npm test` runs the API tests against `TEST_DATABASE_URL` (default `postgres://lmp:lmp@localhost:5432/lmp_test`;
the test run wipes that database). `npm run typecheck` checks both projects.

## Workflows

**Import**
1. *Upload PO / SO*: upload the SAP PO export. Each document is classified by its tax code (Settings → Tax code mappings:
   `IMPVAT` → Import, `EXPZERO` → Export, `STD5` → Local/excluded). A `U_LMPType` UDF column (IMPORT/EXPORT/LOCAL) overrides
   the tax code. Re-uploading updates header data and keeps shipment and clearance progress.
2. *PO queue → PO detail*: track the shipment. Full shipments have a status (Pending / In Transit / Arrived); partial
   shipments have consignments (BL/AWB, vessel, share %, ETA, weight) that are marked arrived one by one. A full shipment
   can be split to partial.
3. *Convert to clearance* once the PO or any consignment has arrived. This opens `CLR-YYYY-NNNN`, assigned to a
   Customs Officer, with six steps: DO Payment, MOFA / Duty Exemption, BOE, Duty Deposit, Port Charges, Freight Invoice.
4. Each step is recorded with reference, AED amount, payment date, payment account and receipt, or marked N/A.
5. *Mark as Cleared* (all steps Done or N/A) posts every paid amount to the PO's project code and locks the record.

**Export**
1. Upload the SAP SO export; SOs land in the SO queue with days left to the required ship date.
2. Track dispatch, including partial consignments (export BOE, carrier, dispatch date).
3. *Start export activities*: Export BOE, Port Charges, Freight Invoice, Certificate of Origin, GCC Certificate.
4. *Complete export* posts the costs to the SO's project code.

**Reports** show posted costs by project, payment account and activity, with date and project filters and a CSV export
of every posting.

### SAP file columns

Headers are matched case-insensitively. Download a ready template from the Upload page.

| Field | Accepted headers |
| --- | --- |
| Document number (required) | `DocNum`, `PO Number`, `SO Number` |
| Vendor / customer (required) | `CardName`, `Vendor`, `Customer` |
| Tax code | `TaxCode`, `VatGroup` |
| Value, currency | `DocTotal`, `DocCur` |
| Dates | `DocDate`; `DocDueDate` / `ETA` / `Ship Date` |
| Project, incoterms, destination | `Project`, `Incoterms`, `Destination` |
| Partial shipment | repeated `DocNum` rows, or `U_ConsNo`, `U_Partial=Y` |
| Consignment details | `U_BL` / `U_BOE`, `U_Vessel` / `U_Carrier`, `U_QtyPct`, `U_ConsETA` / `U_DispatchDate`, `U_Weight` |

Dates may be `YYYY-MM-DD`, `DD/MM/YYYY` or Excel dates. `.xls` files must be saved as `.xlsx` first.

## Roles

Defined in `server/src/permissions.ts`; the web app hides what a role can't do and the API enforces it.

| Action | Admin | Customs Officer | Logistics Officer | Finance |
| --- | :-: | :-: | :-: | :-: |
| View queues, clearances, dashboard | ✓ | ✓ | ✓ | ✓ |
| Upload SAP files | ✓ | | ✓ | |
| Update shipments / consignments | ✓ | | ✓ | |
| Upload shipping documents | ✓ | ✓ | ✓ | |
| Convert PO to clearance | ✓ | ✓ | ✓ | |
| Record clearance steps, mark Cleared | ✓ | ✓ | | |
| Record export steps, complete export | ✓ | ✓ | ✓ | |
| Reports and CSV | ✓ | | | ✓ |
| Settings (users, tax codes, accounts, steps) | ✓ | | | |

## Project layout

```
server/
  migrations/        SQL schema, applied automatically on start
  src/app.ts         Express app and route wiring
  src/routes/        auth, uploads, pos, clearances, sos, activities, reports, settings, files, dashboard
  src/sapParser.ts   SAP B1 CSV/XLSX reader and classifier
  src/workflow.ts    step creation, cost posting, locking rules
  src/seed.ts        reference data and optional demo data
  test/              API and parser tests (vitest + supertest)
web/
  src/pages/         one file per screen
  src/components/    layout, shared UI, activities, documents
Dockerfile, docker-compose.yml, .github/workflows/ci.yml
```

## Production notes

- Serve behind HTTPS (e.g. Caddy, Nginx or a cloud load balancer) and set `COOKIE_SECURE=true`.
- Back up the `pgdata` and `storage` volumes; receipts live in `storage`.
- Every change (uploads, activity records, postings, settings) is written to the `audit_log` table.

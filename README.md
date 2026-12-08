# Jura Mobile

The companion phone app for [Jura](https://github.com/juraapp/jura): the whole personal-finance app (accounts,
transactions, CSV import, buckets and cycles, cash flow, wish list and planner, savings goals, recurring
payments, reports with PDF/CSV export, notifications, English and Spanish, dark mode) running **entirely on
the device, fully offline**. There is no server and no sync: your data lives in a SQLite database on the
phone, and you keep it safe with backups you control.

Built with Vue 3, Inertia, Tailwind and Capacitor (iOS and Android).

## How it works

Jura's web app is Laravel + Inertia + Vue. This app keeps the Vue side and replaces Laravel with an
on-device "server" written in TypeScript:

```
Vue page (from Jura, nearly unchanged)
  → @inertiajs/vue3 (the real library) with a custom HTTP client      src/bridge/server.js
  → request kernel: Jura's route table, middleware, Form Request rules src/server/http/
  → controllers and services ported from app/Modules/*                 src/server/{ledger,planning,reporting,notifications}
  → SQLite (sql.js / WebAssembly) saved to the phone's private storage src/server/db, src/bridge/persistence.js
```

- **Same pages, same behaviour.** `src/Pages`, `src/Components` and `src/composables` come from Jura's
  `resources/js`. Pages keep importing `@/routes/*` and `@/actions/*` (Wayfinder helpers, generated here from
  the same route table) and receive the same props, so features stay in step with the web app.
- **Same maths.** Money is exact (integer cents, bcmath-style truncation), and the planning engines
  (waterfall, cycles, forecast engine, scenario suggester, yield simulator) are line-by-line ports. Jura's
  PHPUnit tests for them are ported too (`tests/`).
- **Offline by design.** Fonts, icons, translations and the SQLite engine are bundled. The daily jobs
  Jura runs with its scheduler (recurring transactions, bucket cycles, planned-event series, alerts) run
  when the app opens or returns to the foreground and catch up on anything missed while the phone was off.
  Upcoming recurring payments are also scheduled as system notifications.

### What is different on a phone

| Web app | Phone |
|---|---|
| Email verification and password reset by email | Accounts are local; "Forgot password" erases that profile so you can start again (restore a backup afterwards) |
| "Export my data" (coming soon) | **Backup & export**: full backup file, CSV of every transaction, restore a backup, load sample data |
| PDF and CSV downloads | Generated on the device and handed to the share sheet (Save to Files, Drive, email…) |
| Scheduler runs once a day on the server | Runs on app start/resume and catches up (e.g. every missed weekly payment) |
| Sidebar navigation | Bottom tab bar (Home, Activity, Add, Buckets, More) plus the full menu |
| Forms default to today's UTC date | Forms default to today's date on the phone |

## Getting started

Requires Node 22+ for development and **Node 24+** for the Capacitor CLI (`cap add/sync/open`).

```bash
npm install
npm run dev          # the app in a browser at http://localhost:5173 (data is kept in IndexedDB)
npm test             # 124 tests: ported Jura unit/feature tests + mobile flows
npm run build        # production web bundle in dist/
```

On a phone:

```bash
npm run android      # build, sync and open Android Studio
npm run ios          # build, sync and open Xcode (macOS)
```

The first launch asks you to register a local profile. To look around quickly, use **Explore with sample
data** on the empty dashboard (or under Backup & export).

## Keeping in step with Jura

- **Pages and components**: copy changes from Jura's `resources/js` into `src/`. The local changes are
  small and marked with comments (mobile shell, transaction list on phones, local dates).
- **Routes**: `php scripts/extract-routes.php ../jura > src/server/http/routeManifest.json`, then
  `npm run generate:routes`. Add the controller port in `src/server/http/controllers/`.
- **Translations**: `php scripts/dump-lang.php ../jura src/lang`. Phone-only strings live in
  `src/lang/mobile.json` (shown under `ui.mobile.*`).
- **Business logic**: services mirror `app/Modules/*/Services` one to one (same names and comments); port the
  change and its test.

See [`CLAUDE.md`](CLAUDE.md) and [`docs/architecture.md`](docs/architecture.md) for details.

## Project structure

```
src/
  Pages/ Components/ Layouts/ composables/   Jura's Vue frontend (plus DataExport/Index.vue and BottomNav.vue)
  server/
    db/            SQLite schema (Jura's migrations), connection, model layer
    support/       Money, bcmath, dates, translations
    ledger/        balances, transaction service, CSV import
    planning/      buckets, cycles, cash flow, planner, wish list (+ support/: pure engines)
    reporting/     reports, insights, PDF
    notifications/ alerts and scheduled checks
    http/          kernel, validation, controllers, route manifest
    app.ts         wiring (listeners, shared props)   scheduler.ts   demo.ts (sample data)
  bridge/          Inertia HTTP client, persistence, files/share sheet, notifications, app lifecycle
  routes/ actions/ generated Wayfinder-style helpers (npm run generate:routes)
  lang/            Jura's en/es strings (generated) and mobile.json
android/ ios/      Capacitor native projects
tests/             vitest: unit/ (engines, format) and feature/ (allocation, cycles, cash flow, every screen, mobile flows)
```

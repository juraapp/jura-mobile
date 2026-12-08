# Jura Mobile

Companion phone app for Jura (github.com/juraapp/jura). The full app runs on the device, offline: Jura's Vue
pages run unchanged on the real `@inertiajs/vue3`, whose HTTP client is swapped for an on-device TypeScript
port of the Laravel backend over SQLite (sql.js). Capacitor wraps it for iOS and Android.

## Where things live
- `src/Pages`, `src/Components`, `src/Layouts`, `src/composables`: Jura's `resources/js`, with small marked phone changes.
- `src/server/*`: the backend port. One file per Jura service group, keeping Jura's names (`TransactionService` ->
  `ledger/transactions.ts`, `BucketLedger`/`BucketManager`/`IncomeAllocator` -> `planning/buckets.ts`, ...).
  Controllers are in `src/server/http/controllers/` keyed by Jura's `Controller@method` action strings.
- `src/server/http/routeManifest.json` is extracted from Jura (`scripts/extract-routes.php`); phone-only routes are in
  `mobileRoutes.json`. `src/routes` and `src/actions` are generated (`npm run generate:routes`); never hand-edit them.
- `src/bridge/*`: browser/native glue (Inertia client, fetch for JSON endpoints, persistence, files, notifications, lifecycle).
- `src/lang/{en,es}.json` are generated from Jura (`scripts/dump-lang.php`); phone strings go in `src/lang/mobile.json` (`ui.mobile.*`).

## Rules
- Behaviour must match Jura. When porting, mirror the PHP (same order of operations, truncating money maths, same
  flash/validation messages) and port its tests to `tests/`. Deliberate differences are listed in README.md.
- Money is `Money` (integer cents, bcmath truncation). Money columns are INTEGER cents in SQLite; never sum floats.
- Dates are "Y-m-d" strings via `src/server/support/date.ts`; "today" is in the user's time zone.
- Every query is scoped to the user (`user_id = ?`), like Jura's `BelongsToUser`.
- UI text goes through vue-i18n (`$t('ui...')`) and server text through `__()`; formatting through `useFormat()`.
- Run `npm test`, `npx tsc -p .` and `npm run build` before committing.
- Commits are atomic Conventional Commits with no `Co-Authored-By` trailer (same rule as Jura).

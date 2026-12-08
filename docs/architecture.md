# Architecture

## Request flow

```
Page (Vue) ──router/useForm/Link──▶ @inertiajs/vue3 ──http.request()──▶ bridge/server.js (inertiaHttpClient)
                                                                         │
                         fetch('/finances/…') from a page ──▶ installFetch()│
                         <a href="…/pdf"> ──▶ installDownloadLinks()        ▼
                                                              server/http/kernel.ts handle()
                                                              match route → middleware (guest/auth, locale, timezone)
                                                              → controller → Response
                                                                 inertia | redirect | json | file
```

The client follows redirects like a browser follows them for an Inertia XHR: a `back()` goes to the page the
request came from, and the flash messages and validation errors are kept for exactly one page render
(`flashForNextPage`), so pages see `props.flash` and `props.errors` the way Laravel shares them.

Shared props (`server/app.ts`) are the ones of Jura's `HandleInertiaRequests`: `appName`, `i18n`, `auth.user`,
`flash`, `errors`, and the top bar's `netWorth` and `notifications` (sent eagerly instead of deferred).

## Data

- `server/db/schema.ts` is Jura's schema after all migrations. Money columns are INTEGER cents; decimal(15,4)
  rates are TEXT. System categories are seeded with the schema.
- `server/db/model.ts` is a tiny model layer (casts, timestamps, soft deletes). Queries are plain SQL.
- `bridge/persistence.js` saves the database file after changes settle (and when the app goes to the
  background): the app's private data directory on a phone (write-then-rename), IndexedDB in a browser.

## Events and jobs

Ledger events are dispatched synchronously (`server/events.ts`): `IncomeRecorded` → fill buckets,
`IncomeRemoved` → release, `TransactionsMutated` → budget and low-balance alerts. `server/scheduler.ts` runs
Jura's scheduled jobs once a day (goals weekly) when the app starts or resumes.

## Testing

`tests/unit` ports Jura's unit tests (waterfall, cycle periods, forecast engine, scenario suggester, yield
simulator, display formatting). `tests/feature` drives the kernel like Inertia does (`visit()` follows the
redirect) and covers income allocation, bucket cycles, cash-flow projection, every screen with sample data,
PDF/CSV exports and the phone-only flows.

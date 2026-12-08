import { all, run, transaction as dbTransaction, value } from '../db/connection';
import { insert, select, selectOne, tables, update } from '../db/model';
import { frequencyOccurrence } from '../enums';
import type { ForecastView, PlannedEvent, PlannedEventSeries, User } from '../models';
import { viewIncludesIncome } from '../models';
import * as D from '../support/date';
import { Money } from '../support/money';
import { accountCurrency, findSimilarTransactions, netWorthByCurrency, yieldBearing, type SimilarTransaction } from '../ledger/ledger';
import { record } from '../ledger/transactions';
import { withOverrides } from './buckets';
import { runYield } from './support/yieldSimulator';

/**
 * PlannedEventService (every write to projected money; realizing one records a real transaction)
 * and CashFlowProjector (month-by-month projected balances). Planned events never touch balances.
 */

export const SERIES_HORIZON_MONTHS = 12;
export const SERIES_MAX_OCCURRENCES = 120;
const MATCH_WINDOW_DAYS = 5;

export function findPlannedEvent(user: User, id: number | string): PlannedEvent | null {
    return selectOne<PlannedEvent>(tables.planned_events, 'SELECT * FROM planned_events WHERE id = ? AND user_id = ?', [id, user.id]);
}

function findSeries(id: number | null): PlannedEventSeries | null {
    if (id === null) return null;

    return selectOne<PlannedEventSeries>(tables.planned_event_series, 'SELECT * FROM planned_event_series WHERE id = ?', [id]);
}

function attributes(user: User, data: Record<string, any>) {
    const accountId = data.account_id ?? null;
    const currency = (accountId !== null ? accountCurrency(user, Number(accountId)) : null) ?? data.currency ?? user.currency_default;

    return {
        type: data.type,
        description: data.description,
        amount: Money.of(data.amount),
        currency,
        account_id: accountId === null ? null : Number(accountId),
        category_id: data.category_id === undefined || data.category_id === null ? null : Number(data.category_id),
        certainty: data.certainty ?? 'expected',
    };
}

/** Explicit per-bucket amounts for an income, or null (let the bucket rules decide). */
function overrides(data: Record<string, any>): { bucket_id: number; amount: string }[] | null {
    if ((data.type ?? null) !== 'income' || !data.allocation_overrides?.length) return null;

    return (data.allocation_overrides as { bucket_id: unknown; amount: unknown }[]).map((row) => ({
        bucket_id: Number(row.bucket_id),
        amount: Money.of(row.amount as string).toDecimalString(),
    }));
}

export function createEvent(user: User, data: Record<string, any>): PlannedEvent {
    return insert<PlannedEvent>(tables.planned_events, {
        ...attributes(user, data),
        user_id: user.id,
        date: String(data.date).slice(0, 10),
        notes: data.notes ?? null,
        allocation_overrides: overrides(data),
        status: 'planned',
    });
}

export function createSeries(user: User, data: Record<string, any>): PlannedEventSeries {
    return dbTransaction(() => {
        const series = insert<PlannedEventSeries>(tables.planned_event_series, {
            ...attributes(user, data),
            user_id: user.id,
            frequency: data.frequency,
            starts_on: String(data.date).slice(0, 10),
            ends_on: data.ends_on ? String(data.ends_on).slice(0, 10) : null,
        });

        materialize(series, D.addMonthsNoOverflow(D.today(), SERIES_HORIZON_MONTHS));

        return series;
    });
}

/**
 * Creates the missing occurrences of a series up to a date (or its end date). Occurrences are
 * computed from the start, so excluded (deleted) dates never come back and month ends do not drift.
 */
export function materialize(series: PlannedEventSeries, until: string): number {
    let limit = until;
    if (series.ends_on !== null && series.ends_on < limit) limit = series.ends_on;

    const lastDate = value<string>('SELECT MAX(date) FROM planned_events WHERE user_id = ? AND series_id = ?', [series.user_id, series.id]);
    let step = 0;
    if (lastDate !== null) {
        while (step < SERIES_MAX_OCCURRENCES && frequencyOccurrence(series.frequency, series.starts_on, step) <= lastDate) step++;
    }

    let created = 0;
    for (; step < SERIES_MAX_OCCURRENCES; step++) {
        const date = frequencyOccurrence(series.frequency, series.starts_on, step);
        if (date > limit) break;
        if ((series.excluded_dates ?? []).includes(date)) continue;

        insert(tables.planned_events, {
            user_id: series.user_id,
            series_id: series.id,
            type: series.type,
            description: series.description,
            amount: series.amount,
            currency: series.currency,
            date,
            account_id: series.account_id,
            category_id: series.category_id,
            certainty: series.certainty,
            status: 'planned',
        });
        created++;
    }

    return created;
}

/** Tops up every series to the standard horizon (the daily planning:extend-series job). */
export function extendAllSeries(): number {
    let created = 0;
    const until = D.addMonthsNoOverflow(D.today(), SERIES_HORIZON_MONTHS);
    for (const series of select<PlannedEventSeries>(tables.planned_event_series, 'SELECT * FROM planned_event_series ORDER BY id')) {
        created += materialize(series, until);
    }

    return created;
}

export function updateEvent(user: User, event: PlannedEvent, data: Record<string, any>, scope: 'this' | 'future'): void {
    const changes = attributes(user, data);
    const series = findSeries(event.series_id);

    if (scope === 'future' && series !== null) {
        dbTransaction(() => {
            update(tables.planned_event_series, series.id, changes);
            for (const occurrence of select<PlannedEvent>(
                tables.planned_events,
                `SELECT * FROM planned_events WHERE user_id = ? AND series_id = ? AND status = 'planned' AND date >= ?`,
                [event.user_id, series.id, event.date],
            )) {
                update(tables.planned_events, occurrence.id, changes);
            }
        });

        return;
    }

    update(tables.planned_events, event.id, {
        ...changes,
        date: String(data.date).slice(0, 10),
        notes: data.notes ?? null,
        allocation_overrides: overrides(data),
    });
}

export function deleteEvent(event: PlannedEvent, scope: 'this' | 'future'): void {
    const series = findSeries(event.series_id);

    if (series === null) {
        run('DELETE FROM planned_events WHERE id = ?', [event.id]);

        return;
    }

    if (scope === 'future') {
        dbTransaction(() => {
            run(
                `DELETE FROM planned_events WHERE user_id = ? AND series_id = ? AND status != 'realized' AND date >= ?`,
                [event.user_id, series.id, event.date],
            );
            update(tables.planned_event_series, series.id, { ends_on: D.subDays(event.date, 1) });
        });

        return;
    }

    dbTransaction(() => {
        const excluded = [...new Set([...(series.excluded_dates ?? []), event.date])].sort();
        update(tables.planned_event_series, series.id, { excluded_dates: excluded });
        run('DELETE FROM planned_events WHERE id = ?', [event.id]);
    });
}

export function reopenEvent(event: PlannedEvent): void {
    update(tables.planned_events, event.id, { status: 'planned' });
}

export function skipEvent(event: PlannedEvent): void {
    update(tables.planned_events, event.id, { status: 'skipped' });
}

/** Records the real transaction for a plan and closes it. */
export function realize(user: User, event: PlannedEvent, data: Record<string, any>): number {
    return dbTransaction(() => {
        const recordIt = () => record(user, event.type, {
            account_id: data.account_id,
            category_id: data.category_id,
            amount: data.amount ?? event.amount.toDecimalString(),
            date: data.date ?? D.today(),
            description: data.description ?? event.description,
            notes: event.notes,
        });

        const transactionId = event.type === 'income' && event.allocation_overrides?.length
            ? withOverrides(event.allocation_overrides, recordIt)
            : recordIt();

        update(tables.planned_events, event.id, {
            status: 'realized',
            realized_transaction_id: transactionId,
            account_id: Number(data.account_id),
            category_id: Number(data.category_id),
        });

        return transactionId;
    });
}

/** Closes a plan against a real transaction that already exists. */
export function link(event: PlannedEvent, transactionId: number): void {
    update(tables.planned_events, event.id, { status: 'realized', realized_transaction_id: transactionId });
}

/** Open planned expenses in one category and currency between two dates (inclusive). */
export function plannedExpenseTotal(userId: number, categoryId: number, currency: string, from: string, to: string): Money {
    return Money.fromCents(value<number>(
        `SELECT COALESCE(SUM(amount), 0) FROM planned_events WHERE user_id = ? AND status = 'planned' AND type = 'expense'
           AND category_id = ? AND currency = ? AND date BETWEEN ? AND ?`,
        [userId, categoryId, currency, from.slice(0, 10), to.slice(0, 10)],
    ));
}

/** The closest similar real transaction for each open event that is due soon or overdue, keyed by event id. */
export function suggestedMatches(user: User, events: PlannedEvent[], todayDate: string | null = null): Map<number, SimilarTransaction | null> {
    const today = todayDate ?? D.today();
    const linked = all<{ id: number }>(
        'SELECT realized_transaction_id AS id FROM planned_events WHERE user_id = ? AND realized_transaction_id IS NOT NULL',
        [user.id],
    ).map((row) => row.id);
    const matches = new Map<number, SimilarTransaction | null>();

    for (const event of events) {
        if (event.status !== 'planned' || event.date > D.addDays(today, MATCH_WINDOW_DAYS)) continue;

        const from = D.subDays(event.date, MATCH_WINDOW_DAYS);
        let to = D.addDays(event.date, MATCH_WINDOW_DAYS);
        if (to < today) to = today;

        matches.set(event.id, findSimilarTransactions(user, event.type, event.currency, event.amount, from, to, linked)[0] ?? null);
    }

    return matches;
}

// ---- CashFlowProjector ---------------------------------------------------------------------

export interface ProjectedMonth {
    month: string;
    income: Money;
    expense: Money;
    interest: Money;
    net: Money;
    closing: Money;
}

export interface CurrencyProjection {
    currency: string;
    opening: Money;
    months: ProjectedMonth[];
}

function openEventsUntil(user: User, until: string): PlannedEvent[] {
    return select<PlannedEvent>(
        tables.planned_events,
        `SELECT * FROM planned_events WHERE user_id = ? AND status = 'planned' AND date <= ? ORDER BY id`,
        [user.id, until],
    );
}

/** Planned money between two dates per currency; overdue open events count as the first day. */
export function cashFlowWindow(user: User, view: ForecastView, from: string, to: string): Map<string, { income: Money; expense: Money }> {
    const totals = new Map<string, { income: Money; expense: Money }>();

    for (const event of openEventsUntil(user, to)) {
        const date = event.date < from ? from : event.date;
        if (date > to) continue;

        const row = totals.get(event.currency) ?? { income: Money.zero(), expense: Money.zero() };
        if (event.type === 'income') {
            if (viewIncludesIncome(view, event.certainty)) row.income = row.income.add(event.amount);
        } else {
            row.expense = row.expense.add(event.amount);
        }
        totals.set(event.currency, row);
    }

    return new Map([...totals.entries()].sort(([a], [b]) => (a < b ? -1 : 1)));
}

export function cashFlowProject(user: User, view: ForecastView, months = 6, todayDate: string | null = null): Map<string, CurrencyProjection> {
    const today = todayDate ?? D.today();
    const firstMonth = D.startOfMonth(today);
    const horizonEnd = D.subDays(D.addMonthsNoOverflow(firstMonth, months), 1);

    const events = openEventsUntil(user, horizonEnd);
    const opening = netWorthByCurrency(user);
    const interest = interestByMonth(user, view, events, today, horizonEnd);
    const currencies = [...new Set([...opening.keys(), ...events.map((event) => event.currency)])].sort();

    const result = new Map<string, CurrencyProjection>();
    for (const currency of currencies) {
        let running = opening.get(currency) ?? Money.zero();
        const currencyEvents = events.filter((event) => event.currency === currency);
        const series: ProjectedMonth[] = [];

        for (let i = 0; i < months; i++) {
            const monthStart = D.addMonthsNoOverflow(firstMonth, i);
            let income = Money.zero();
            let expense = Money.zero();

            for (const event of currencyEvents) {
                const bucketMonth = D.startOfMonth(event.date < today ? today : event.date);
                if (bucketMonth !== monthStart) continue;

                if (event.type === 'income') {
                    if (viewIncludesIncome(view, event.certainty)) income = income.add(event.amount);
                } else {
                    expense = expense.add(event.amount);
                }
            }

            const earned = interest.get(currency)?.get(monthStart.slice(0, 7)) ?? Money.zero();
            const net = income.subtract(expense).add(earned);
            running = running.add(net);

            series.push({ month: monthStart.slice(0, 7), income, expense, interest: earned, net, closing: running });
        }

        result.set(currency, { currency, opening: opening.get(currency) ?? Money.zero(), months: series });
    }

    return result;
}

function interestByMonth(user: User, view: ForecastView, events: PlannedEvent[], today: string, horizonEnd: string): Map<string, Map<string, Money>> {
    const totals = new Map<string, Map<string, Money>>();

    for (const account of yieldBearing(user)) {
        const flows = new Map<string, Money>();
        for (const event of events.filter((candidate) => candidate.account_id === account.id)) {
            const isIncome = event.type === 'income';
            if (isIncome && !viewIncludesIncome(view, event.certainty)) continue;

            const date = event.date < today ? today : event.date;
            flows.set(date, (flows.get(date) ?? Money.zero()).add(isIncome ? event.amount : event.amount.negate()));
        }

        const months = runYield(account.balance, account.rate, account.compounding, today, horizonEnd, flows);
        const byMonth = totals.get(account.currency) ?? new Map<string, Money>();
        for (const [month, row] of months) byMonth.set(month, (byMonth.get(month) ?? Money.zero()).add(row.interest));
        totals.set(account.currency, byMonth);
    }

    return totals;
}

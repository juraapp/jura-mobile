import { all, placeholders } from '../db/connection';
import { find, select, tables } from '../db/model';
import type { Allocation, Bucket, ForecastView, PlannedEvent, Project, User, WishlistItem } from '../models';
import { viewIncludesIncome } from '../models';
import { label } from '../enums';
import { __, getLocale } from '../support/lang';
import * as D from '../support/date';
import { Money } from '../support/money';
import { available, balance, bucketsInPriorityOrder, receivedInCycle } from './buckets';
import { ForecastEngine, ScenarioSuggester, type EngineBucket, type EngineInput, type EngineLine, type EngineResult } from './support/forecast';

/**
 * PlannerService turns real buckets, planned incomes and the wish list into engine input and
 * presents results; PlanningOverviewService builds the read models for the planning reports.
 */

export interface PlannerContext {
    input: EngineInput;
    bucketNames: Map<number, string>;
    startBalances: Map<number, number>;
    hasFillRules: boolean;
}

const engine = new ForecastEngine();
const suggester = new ScenarioSuggester(engine);

export function plannerContext(user: User, currency: string, view: ForecastView, horizonMonths: number): PlannerContext {
    const start = D.today();
    const end = D.addMonthsNoOverflow(start, horizonMonths);
    const buckets = bucketsInPriorityOrder(user.id, currency);

    const bucketNames = new Map<number, string>();
    const startBalances = new Map<number, number>();
    const engineBuckets: EngineBucket[] = buckets.map((bucket) => {
        const funds = available(bucket);
        bucketNames.set(bucket.id, bucket.name);
        startBalances.set(bucket.id, funds.toFloat());

        return {
            id: bucket.id,
            rule: bucket.fill_rule,
            value: bucket.fill_value !== null ? String(bucket.fill_value) : null,
            target: bucket.cap_amount,
            isSavings: bucket.kind === 'savings',
            balance: funds,
            allowedAccountIds: bucket.allowed_account_ids,
            cycle: bucket.cycle,
            carryOver: bucket.carry_over,
            overflowBucketId: bucket.overflow_bucket_id,
            isDefault: bucket.is_default,
            cycleEvery: Number(bucket.cycle_every),
            cycleAnchor: bucket.cycle_anchor,
            receivedThisCycle: receivedInCycle(bucket, start),
            stepUpValue: bucket.step_up_value !== null ? String(bucket.step_up_value) : null,
            stepUpAfterBucketId: bucket.step_up_after_bucket_id,
            completesOnPurchase: bucket.completes_on_purchase,
            completedOn: bucket.completed_on,
        };
    });

    const incomes = select<PlannedEvent>(
        tables.planned_events,
        `SELECT * FROM planned_events WHERE user_id = ? AND status = 'planned' AND type = 'income' AND currency = ? AND date <= ? ORDER BY date`,
        [user.id, currency, end],
    )
        .filter((event) => viewIncludesIncome(view, event.certainty))
        .map((event) => ({ date: event.date, amount: event.amount, accountId: event.account_id }));

    return {
        input: { start, end, buckets: engineBuckets, incomes },
        bucketNames,
        startBalances,
        hasFillRules: buckets.some((bucket) => bucket.fill_rule !== null),
    };
}

export function plannerLines(user: User, currency: string, context: PlannerContext, rows: { item_id: number | string; not_before?: string | null }[]): EngineLine[] {
    const ids = rows.map((row) => Number(row.item_id));
    const items = new Map(select<WishlistItem>(
        tables.wishlist_items,
        `SELECT * FROM wishlist_items WHERE user_id = ? AND id IN (${placeholders(ids)}) AND status = 'wanted' AND currency = ?`,
        [user.id, ...ids, currency],
    ).map((item) => [item.id, item]));

    const buckets = new Map(context.input.buckets.map((bucket) => [bucket.id, bucket]));
    const defaultId = context.input.buckets.find((bucket) => bucket.isDefault)?.id ?? null;

    const lines: EngineLine[] = [];
    for (const row of rows) {
        const item = items.get(Number(row.item_id));
        if (!item) continue;

        const bucket = buckets.get((item.bucket_id ?? defaultId) as number) ?? null;
        let blocked: string | null = null;
        if (item.allowed_account_ids?.length && bucket !== null && bucket.allowedAccountIds?.length
            && !item.allowed_account_ids.some((id) => bucket.allowedAccountIds?.includes(id))) {
            blocked = 'accounts';
        }

        lines.push({
            itemId: item.id,
            name: item.name,
            price: item.price,
            bucketId: item.bucket_id,
            notBefore: row.not_before ? String(row.not_before).slice(0, 10) : null,
            desiredBy: item.desired_by,
            importance: item.importance,
            blocked,
        });
    }

    return lines;
}

function present(context: PlannerContext, result: EngineResult, score: number) {
    return {
        lines: result.lines.map((line) => ({
            itemId: line.itemId,
            name: line.name,
            price: line.price.toFloat(),
            purchaseDate: line.purchaseDate,
            delayDays: line.delayDays,
            shortfall: line.shortfall.toFloat(),
            blocked: line.blocked,
            late: line.late,
            importance: line.importance,
        })),
        buckets: [...context.bucketNames.entries()].map(([id, name]) => ({
            id,
            name,
            startBalance: context.startBalances.get(id) as number,
            endBalance: (result.endBalances.get(id) as Money).toFloat(),
        })),
        score: Math.round(score * 10) / 10,
        hasFillRules: context.hasFillRules,
    };
}

export function simulate(context: PlannerContext, lines: EngineLine[]) {
    const result = engine.run(context.input, lines);

    return present(context, result, suggester.score(context.input, result));
}

export function suggest(context: PlannerContext, items: EngineLine[], limit = 4) {
    return suggester.suggest(context.input, items, limit).map((suggestion) => ({
        ...present(context, suggestion.result, suggestion.score),
        strategy: suggestion.strategy,
        label: __(`planner.strategy.${suggestion.strategy}`),
        order: suggestion.order,
    }));
}

// ---- PlanningOverviewService ---------------------------------------------------------------

function groupByCurrency(buckets: Bucket[]): Map<string, Bucket[]> {
    const groups = new Map<string, Bucket[]>();
    for (const bucket of buckets) groups.set(bucket.currency, [...(groups.get(bucket.currency) ?? []), bucket]);

    return new Map([...groups.entries()].sort(([a], [b]) => (a < b ? -1 : 1)));
}

export function bucketsByCurrency(user: User) {
    const result = new Map<string, unknown[]>();
    for (const [currency, buckets] of groupByCurrency(bucketsInPriorityOrder(user.id))) {
        result.set(currency, buckets.map((bucket) => ({
            id: bucket.id,
            name: bucket.name,
            kind: bucket.kind,
            isDefault: bucket.is_default,
            balance: balance(bucket).toFloat(),
            available: available(bucket).toFloat(),
            cap: bucket.cap_amount?.toFloat() ?? null,
        })));
    }

    return result;
}

export function allocationHistory(user: User, months: number) {
    const start = D.subMonths(D.startOfMonth(D.today()), months - 1);
    const keys = Array.from({ length: months }, (_, i) => D.addMonths(start, i));
    const labels = keys.map((month) => D.shortMonthYear(month, getLocale()));

    const totals = new Map<number, Map<string, number>>();
    for (const row of all<{ bucket_id: number; ym: string; total: number }>(
        `SELECT bucket_id, substr(date, 1, 7) AS ym, SUM(amount) AS total FROM allocations WHERE user_id = ? AND date >= ? GROUP BY bucket_id, ym`,
        [user.id, start],
    )) {
        const byMonth = totals.get(row.bucket_id) ?? new Map<string, number>();
        byMonth.set(row.ym, Money.fromCents(row.total).toFloat());
        totals.set(row.bucket_id, byMonth);
    }

    const result = new Map<string, { labels: string[]; series: { name: string; data: number[] }[] }>();
    for (const [currency, buckets] of groupByCurrency(bucketsInPriorityOrder(user.id))) {
        const series: { name: string; data: number[] }[] = [];
        for (const bucket of buckets) {
            const byMonth = totals.get(bucket.id);
            if (!byMonth || byMonth.size === 0) continue;
            series.push({ name: bucket.name, data: keys.map((month) => byMonth.get(month.slice(0, 7)) ?? 0) });
        }
        result.set(currency, { labels, series });
    }

    return result;
}

export function projectedBucketBalances(user: User, view: ForecastView, months: number) {
    const result = new Map<string, { id: number; name: string; now: number; projected: number }[]>();
    const currencies = [...new Set(bucketsInPriorityOrder(user.id).map((bucket) => bucket.currency))].sort();

    for (const currency of currencies) {
        const context = plannerContext(user, currency, view, months);
        result.set(currency, simulate(context, []).buckets.map((bucket) => ({
            id: bucket.id,
            name: bucket.name,
            now: bucket.startBalance,
            projected: bucket.endBalance,
        })));
    }

    return result;
}

export function projectSummaries(user: User, view: ForecastView, months: number) {
    const items = select<WishlistItem>(tables.wishlist_items, 'SELECT * FROM wishlist_items WHERE user_id = ? ORDER BY id', [user.id]);
    const groups = new Map<number, WishlistItem[]>();
    for (const item of items) {
        const key = item.project_id ?? 0;
        groups.set(key, [...(groups.get(key) ?? []), item]);
    }

    const summaries = [...groups.entries()].map(([projectId, groupItems]) => {
        const project = projectId ? find<Project>(tables.projects, projectId) : null;

        return {
            id: project?.id ?? null,
            name: project?.name ?? null,
            kind: project?.kind ?? null,
            kindLabel: project ? label('project_kind', project.kind) : null,
            color: project?.color ?? null,
            counts: {
                wanted: groupItems.filter((item) => item.status === 'wanted').length,
                purchased: groupItems.filter((item) => item.status === 'purchased').length,
                dropped: groupItems.filter((item) => item.status === 'dropped').length,
            },
            totals: projectTotals(user, groupItems, view, months),
        };
    });

    summaries.sort((a, b) => {
        const left = [a.name === null ? 1 : 0, a.name ?? ''];
        const right = [b.name === null ? 1 : 0, b.name ?? ''];
        if (left[0] !== right[0]) return (left[0] as number) - (right[0] as number);

        return String(left[1]) < String(right[1]) ? -1 : String(left[1]) > String(right[1]) ? 1 : 0;
    });

    return summaries;
}

function projectTotals(user: User, items: WishlistItem[], view: ForecastView, months: number) {
    const byCurrency = new Map<string, WishlistItem[]>();
    for (const item of items) byCurrency.set(item.currency, [...(byCurrency.get(item.currency) ?? []), item]);

    return [...byCurrency.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([currency, currencyItems]) => {
        const wanted = currencyItems.filter((item) => item.status === 'wanted');
        const wantedTotal = Money.sum(wanted.map((item) => item.price));
        const purchasedTotal = Money.sum(currencyItems.filter((item) => item.status === 'purchased').map((item) => item.price));

        let covered = Money.zero();
        for (const item of wanted) {
            const bucket = item.bucket_id ? find<Bucket>(tables.buckets, item.bucket_id) : null;
            if (bucket) {
                const funds = available(bucket);
                covered = covered.add(funds.isPositive() ? Money.min(funds, item.price) : Money.zero());
            }
        }

        return {
            currency,
            wanted: wantedTotal.toFloat(),
            purchased: purchasedTotal.toFloat(),
            fundedPercent: wantedTotal.isPositive() ? Math.round(covered.percentageOf(wantedTotal) * 10) / 10 : 0,
            completion: completion(user, wanted, currency, view, months),
        };
    });
}

/** The date the last wanted item could be bought following the best order; null if some cannot be bought in time. */
function completion(user: User, wanted: WishlistItem[], currency: string, view: ForecastView, months: number): string | null {
    if (!wanted.length) return null;

    const context = plannerContext(user, currency, view, months);
    const lines = plannerLines(user, currency, context, wanted.map((item) => ({ item_id: item.id })));
    const best = suggest(context, lines, 1)[0] ?? null;
    if (best === null) return null;

    const dates = best.lines.map((line) => line.purchaseDate);

    return dates.includes(null) ? null : (dates as string[]).reduce((a, b) => (a > b ? a : b));
}

export type { Allocation };

import { transaction as dbTransaction } from '../db/connection';
import { find, insert, select, selectOne, tables, update } from '../db/model';
import type { Allocation, Bucket, BucketCycle, ForecastView, PlannedEvent, User } from '../models';
import { viewIncludesIncome } from '../models';
import * as D from '../support/date';
import { timestamp } from '../support/date';
import { Money } from '../support/money';
import { expenseTotal } from '../ledger/ledger';
import {
    acceptsAccount, available, bucketsInPriorityOrder, cyclePeriod, effectiveCap, ensureDefaultBucket, fillValueFor,
    findBucket, isCompletedOn, move, receivedInCycle, refreshBucket,
} from './buckets';
import { plannedExpenseTotal } from './plannedEvents';
import { CyclePeriod } from './support/cyclePeriod';
import { distribute, type WaterfallBucket } from './support/waterfall';

/**
 * BucketCycleService closes finished cycles oldest first, stores each as a snapshot and applies
 * carry-over; CycleProjector estimates the current cycle from planned income (never stored).
 */

export interface CycleFigures {
    opening: Money;
    filled: Money;
    moved_in: Money;
    moved_out: Money;
    spent: Money;
}

/** How the bucket moved in one cycle: opening + filled + moved in - moved out - spent = leftover. */
export function figures(bucket: Bucket, start: string, end: string): CycleFigures {
    let filled = Money.zero();
    let movedIn = Money.zero();
    let movedOut = Money.zero();

    const rows = select<Allocation>(
        tables.allocations,
        'SELECT * FROM allocations WHERE user_id = ? AND bucket_id = ? AND date BETWEEN ? AND ?',
        [bucket.user_id, bucket.id, start, end],
    );
    for (const allocation of rows) {
        if (allocation.source === 'income' || allocation.source === 'planned') filled = filled.add(allocation.amount);
        else if (allocation.amount.isPositive()) movedIn = movedIn.add(allocation.amount);
        else movedOut = movedOut.add(allocation.amount.abs());
    }

    let spent = Money.zero();
    if (bucket.kind === 'spending' && bucket.category_id !== null) {
        const from = start < bucket.tracking_started_on ? bucket.tracking_started_on : start;
        spent = from > end ? Money.zero() : expenseTotal(bucket.user_id, bucket.category_id, bucket.currency, from, end);
    }

    return {
        opening: available(bucket, D.subDays(start, 1)),
        filled,
        moved_in: movedIn,
        moved_out: movedOut,
        spent,
    };
}

/** Closes every finished cycle of every bucket. Returns how many were closed. */
export function closeDue(today: string | null = null): number {
    const day = today ?? D.today();
    let closed = 0;
    for (const bucket of select<Bucket>(tables.buckets, 'SELECT * FROM buckets WHERE cycle IS NOT NULL ORDER BY id')) {
        closed += closeBucket(bucket, day);
    }

    return closed;
}

export function closeBucket(bucket: Bucket, today: string): number {
    const period = cyclePeriod(bucket);
    if (period === null) return 0;

    let current = bucket;
    const from = current.cycle_closed_through ? D.addDays(current.cycle_closed_through, 1) : current.tracking_started_on;
    let closed = 0;

    for (const [start, end] of period.completedBetween(from, today)) {
        if (current.cycle_closed_through !== null && end <= current.cycle_closed_through) continue;
        closeCycle(current, start, end);
        current = refreshBucket(current);
        closed++;
    }

    return closed;
}

function closeCycle(bucket: Bucket, start: string, end: string): void {
    dbTransaction(() => {
        const cycleFigures = figures(bucket, start, end);
        const leftover = available(bucket, end);
        const released = applyCarryOver(bucket, end, leftover);

        const existing = selectOne<BucketCycle>(
            tables.bucket_cycles,
            'SELECT * FROM bucket_cycles WHERE user_id = ? AND bucket_id = ? AND starts_on = ?',
            [bucket.user_id, bucket.id, start],
        );
        const override = existing?.cap_override ?? null;

        const attributes = {
            ...cycleFigures,
            ends_on: end,
            status: 'closed',
            released,
            closing: leftover.subtract(released),
            cap: bucket.kind === 'savings' ? bucket.cycle_goal : (override ?? bucket.cap_amount),
            closed_at: timestamp(),
        };

        if (existing) update(tables.bucket_cycles, existing.id, attributes);
        else insert(tables.bucket_cycles, { ...attributes, user_id: bucket.user_id, bucket_id: bucket.id, starts_on: start });

        update(tables.buckets, bucket.id, { cycle_closed_through: end });
    });
}

/** Moves what is left according to the carry-over policy; returns what moved out. */
function applyCarryOver(bucket: Bucket, end: string, leftover: Money): Money {
    if (bucket.carry_over === 'carry' || !leftover.isPositive()) return Money.zero();

    let target = bucket.carry_over === 'overflow' ? findBucket(bucket.user_id, bucket.overflow_bucket_id) : null;
    target ??= ensureDefaultBucket(bucket.user_id, bucket.currency);

    if (target.id === bucket.id) return Money.zero();

    move(bucket, target, leftover, null, 'carry', D.addDays(end, 1));

    return leftover;
}

export function capFor(bucket: Bucket, date: string): Money | null {
    return effectiveCap(bucket, date);
}

export function cycleRow(bucket: Bucket, startsOn: string): BucketCycle | null {
    return selectOne<BucketCycle>(tables.bucket_cycles, 'SELECT * FROM bucket_cycles WHERE bucket_id = ? AND starts_on = ?', [bucket.id, startsOn]);
}

// ---- CycleProjector -----------------------------------------------------------------------

export interface CycleProjection {
    start: string;
    end: string;
    available: Money;
    provisional: Money;
    projectedEnd: Money;
    projectedRelease: Money;
    projectedIn: Money;
    projectedClose: Money;
}

function projectorRoom(bucket: Bucket, funds: Money, date: string): Money | null {
    const cap = effectiveCap(bucket, date);
    if (cap === null || (bucket.fill_rule !== 'fill_to_target' && bucket.kind !== 'savings')) return null;
    const missing = cap.subtract(funds);

    return missing.isPositive() ? missing : Money.zero();
}

/** The current cycle of each bucket of a currency, projected from open planned income. Keyed by bucket id. */
export function project(user: User, currency: string, view: ForecastView = 'conservative', todayDate: string | null = null): Map<number, CycleProjection> {
    const today = todayDate ?? D.today();
    const buckets = bucketsInPriorityOrder(user.id, currency);

    const windows = new Map<number, [string, string]>();
    const balances = new Map<number, Money>();
    for (const bucket of buckets) {
        const period = cyclePeriod(bucket) ?? new CyclePeriod('monthly');
        windows.set(bucket.id, [period.startOf(today), period.endOf(today)]);
        balances.set(bucket.id, available(bucket, today));
    }

    const horizon = windows.size === 0 ? today : [...windows.values()].map(([, end]) => end).reduce((a, b) => (a > b ? a : b));

    const fills = new Map(buckets.map((bucket) => [bucket.id, Money.zero()]));
    const atWindowEnd = new Map(balances);

    const incomes = select<PlannedEvent>(
        tables.planned_events,
        `SELECT * FROM planned_events WHERE user_id = ? AND status = 'planned' AND type = 'income' AND currency = ? AND date <= ? ORDER BY date, id`,
        [user.id, currency, horizon],
    ).filter((event) => viewIncludesIncome(view, event.certainty));

    const received = new Map<number, Map<string, Money>>();
    for (const bucket of buckets) {
        if (cyclePeriod(bucket) !== null) {
            received.set(bucket.id, new Map([[(windows.get(bucket.id) as [string, string])[0], receivedInCycle(bucket, today) ?? Money.zero()]]));
        }
    }

    const anyRule = buckets.some((bucket) => bucket.fill_rule !== null);
    const fallback = buckets.find((bucket) => bucket.is_default) ?? null;

    for (const event of incomes) {
        const date = event.date < today ? today : event.date;
        const overrides = new Map((event.allocation_overrides ?? []).map((row) => [Number(row.bucket_id), Money.of(row.amount)]));

        if (overrides.size === 0 && !anyRule) continue;

        const inputs: WaterfallBucket[] = buckets
            .filter((bucket) => acceptsAccount(bucket, event.account_id) && !isCompletedOn(bucket, date))
            .map((bucket) => ({
                id: bucket.id,
                rule: bucket.fill_rule,
                value: fillValueFor(bucket, date),
                room: projectorRoom(bucket, balances.get(bucket.id) as Money, date),
                received: receivedOnProjection(bucket, received, date),
            }));

        const result = distribute(event.amount, inputs, overrides);
        const allocations = new Map(result.allocations);

        if (result.leftover.isPositive() && fallback !== null && acceptsAccount(fallback, event.account_id)) {
            allocations.set(fallback.id, (allocations.get(fallback.id) ?? Money.zero()).add(result.leftover));
        }

        for (const [bucketId, amount] of allocations) {
            if (!balances.has(bucketId)) continue;
            balances.set(bucketId, (balances.get(bucketId) as Money).add(amount));

            const bucketReceived = received.get(bucketId);
            if (bucketReceived) {
                const bucket = buckets.find((candidate) => candidate.id === bucketId) as Bucket;
                const key = (cyclePeriod(bucket) as CyclePeriod).startOf(date);
                bucketReceived.set(key, (bucketReceived.get(key) ?? Money.zero()).add(amount));
            }

            if (date <= (windows.get(bucketId) as [string, string])[1]) {
                fills.set(bucketId, (fills.get(bucketId) as Money).add(amount));
                atWindowEnd.set(bucketId, (atWindowEnd.get(bucketId) as Money).add(amount));
            }
        }
    }

    const projection = new Map<number, CycleProjection>();
    const incoming = new Map(buckets.map((bucket) => [bucket.id, Money.zero()]));

    for (const bucket of buckets) {
        const [start, end] = windows.get(bucket.id) as [string, string];
        let expected = atWindowEnd.get(bucket.id) as Money;

        if (bucket.kind === 'spending' && bucket.category_id !== null) {
            expected = expected.subtract(plannedExpenseTotal(user.id, bucket.category_id, currency, today, end));
        }

        let release = Money.zero();
        if (bucket.cycle !== null && bucket.carry_over !== 'carry' && expected.isPositive()) {
            const targetId = bucket.carry_over === 'overflow' ? bucket.overflow_bucket_id : fallback?.id ?? null;
            if (targetId !== null && targetId !== bucket.id && incoming.has(targetId)) {
                release = expected;
                incoming.set(targetId, (incoming.get(targetId) as Money).add(release));
            }
        }

        projection.set(bucket.id, {
            start,
            end,
            available: available(bucket, today),
            provisional: fills.get(bucket.id) as Money,
            projectedEnd: expected,
            projectedRelease: release,
            projectedIn: Money.zero(),
            projectedClose: Money.zero(),
        });
    }

    for (const [bucketId, row] of projection) {
        row.projectedIn = incoming.get(bucketId) as Money;
        row.projectedClose = row.projectedEnd.subtract(row.projectedRelease).add(row.projectedIn);
    }

    return projection;
}

function receivedOnProjection(bucket: Bucket, received: Map<number, Map<string, Money>>, date: string): Money | null {
    const bucketReceived = received.get(bucket.id);
    if (!bucketReceived) return null;
    const key = (cyclePeriod(bucket) as CyclePeriod).startOf(date);

    return bucketReceived.get(key) ?? Money.zero();
}

export function findCycleBucket(user: User, id: number | string): Bucket | null {
    return findBucket(user.id, id);
}

export { find };

import { all, first, run, transaction as dbTransaction, value } from '../db/connection';
import { find, insert, select, selectOne, tables, update } from '../db/model';
import type { Allocation, AllocationSource, Bucket, User } from '../models';
import { __ } from '../support/lang';
import * as D from '../support/date';
import { Money } from '../support/money';
import { categoryName, expenseTotal } from '../ledger/ledger';
import { CyclePeriod } from './support/cyclePeriod';
import { distribute, type WaterfallBucket } from './support/waterfall';

/**
 * Buckets: the Bucket model helpers, BucketLedger (the virtual money ledger), BucketManager,
 * BucketService (spending limits) and IncomeAllocator (fills buckets when income is recorded).
 */

// ---- Bucket model helpers -------------------------------------------------------------

export function cyclePeriod(bucket: Bucket): CyclePeriod | null {
    if (bucket.cycle === null) return null;

    return new CyclePeriod(bucket.cycle, Math.max(1, Number(bucket.cycle_every ?? 1)), bucket.cycle_anchor);
}

/** The limit/target on a date: one set for that cycle only wins over the bucket's own. */
export function effectiveCap(bucket: Bucket, date: string): Money | null {
    const period = cyclePeriod(bucket);
    if (period !== null) {
        const override = value<number>(
            'SELECT cap_override FROM bucket_cycles WHERE user_id = ? AND bucket_id = ? AND starts_on = ?',
            [bucket.user_id, bucket.id, period.startOf(date)],
        );
        if (override !== null) return Money.fromCents(override);
    }

    return bucket.cap_amount;
}

export function isCompletedOn(bucket: Bucket, date: string): boolean {
    return bucket.completed_on !== null && bucket.completed_on <= date.slice(0, 10);
}

export function tracksLimit(bucket: Bucket): boolean {
    return bucket.kind === 'spending' && bucket.category_id !== null && bucket.cap_amount !== null && bucket.cycle !== null;
}

export function acceptsAccount(bucket: Pick<Bucket, 'allowed_account_ids'>, accountId: number | null): boolean {
    const allowed = bucket.allowed_account_ids;

    return !allowed?.length || (accountId !== null && allowed.includes(Number(accountId)));
}

export function findBucket(userId: number, id: number | string | null | undefined): Bucket | null {
    if (id === null || id === undefined || id === '') return null;

    return selectOne<Bucket>(tables.buckets, 'SELECT * FROM buckets WHERE id = ? AND user_id = ?', [id, userId]);
}

export function bucketsInPriorityOrder(userId: number, currency?: string): Bucket[] {
    return currency === undefined
        ? select<Bucket>(tables.buckets, 'SELECT * FROM buckets WHERE user_id = ? ORDER BY priority, id', [userId])
        : select<Bucket>(tables.buckets, 'SELECT * FROM buckets WHERE user_id = ? AND currency = ? ORDER BY priority, id', [userId, currency]);
}

export function refreshBucket(bucket: Bucket): Bucket {
    return find<Bucket>(tables.buckets, bucket.id) as Bucket;
}

// ---- BucketLedger -----------------------------------------------------------------------

/** Sum of all allocations (funded money), optionally up to a date. */
export function balance(bucket: Bucket, asOf: string | null = null): Money {
    return Money.fromCents(asOf === null
        ? value<number>('SELECT COALESCE(SUM(amount), 0) FROM allocations WHERE user_id = ? AND bucket_id = ?', [bucket.user_id, bucket.id])
        : value<number>('SELECT COALESCE(SUM(amount), 0) FROM allocations WHERE user_id = ? AND bucket_id = ? AND date <= ?', [bucket.user_id, bucket.id, asOf.slice(0, 10)]));
}

/** Funded money still available; a category-linked spending bucket also subtracts real spending since tracking began. */
export function available(bucket: Bucket, asOf: string | null = null): Money {
    let funds = balance(bucket, asOf);

    if (bucket.kind === 'spending' && bucket.category_id !== null) {
        funds = funds.subtract(expenseTotal(bucket.user_id, bucket.category_id, bucket.currency, bucket.tracking_started_on, asOf ?? D.today()));
    }

    return funds;
}

/** Income received in the cycle containing the date, or null when the bucket has no cycle. */
export function receivedInCycle(bucket: Bucket, date: string): Money | null {
    const period = cyclePeriod(bucket);
    if (period === null) return null;

    return Money.fromCents(value<number>(
        `SELECT COALESCE(SUM(amount), 0) FROM allocations WHERE user_id = ? AND bucket_id = ? AND source IN ('income', 'planned') AND date BETWEEN ? AND ?`,
        [bucket.user_id, bucket.id, period.startOf(date), period.endOf(date)],
    ));
}

/** The fill value on a date: the step-up value once the trigger bucket has reached its target, from the next cycle. */
export function fillValueFor(bucket: Bucket, date: string): string | null {
    const fill = bucket.fill_value !== null ? String(bucket.fill_value) : null;
    if (bucket.step_up_value === null || bucket.step_up_after_bucket_id === null) return fill;

    const trigger = find<Bucket>(tables.buckets, bucket.step_up_after_bucket_id);
    if (trigger === null) return fill;

    const period = cyclePeriod(bucket);
    const cutoff = period !== null ? D.subDays(period.startOf(date), 1) : date.slice(0, 10);

    const reached = (trigger.completed_on !== null && trigger.completed_on <= cutoff)
        || (trigger.cap_amount !== null && !balance(trigger, cutoff).lessThan(trigger.cap_amount));

    return reached ? String(bucket.step_up_value) : fill;
}

/** Closes a bucket whose goal is done: the rest moves to its overflow (or default) bucket. */
export function complete(bucket: Bucket, date: string): void {
    dbTransaction(() => {
        const left = balance(bucket);
        const target = bucket.carry_over === 'overflow' && bucket.overflow_bucket_id !== null
            ? findBucket(bucket.user_id, bucket.overflow_bucket_id)
            : defaultBucket(bucket.user_id, bucket.currency);

        if (left.isPositive() && target !== null && target.id !== bucket.id) {
            move(bucket, target, left, null, 'carry', date);
        }

        update(tables.buckets, bucket.id, { completed_on: date.slice(0, 10) });
    });
}

export function reopen(bucket: Bucket): void {
    update(tables.buckets, bucket.id, { completed_on: null });
}

export function hasFunding(bucket: Bucket): boolean {
    return bucket.fill_rule !== null
        || first('SELECT 1 FROM allocations WHERE user_id = ? AND bucket_id = ? LIMIT 1', [bucket.user_id, bucket.id]) !== undefined;
}

export function credit(
    bucket: Bucket,
    amount: Money,
    source: AllocationSource,
    sourceId: number | null = null,
    date: string | null = null,
    description: string | null = null,
): Allocation {
    return insert<Allocation>(tables.allocations, {
        user_id: bucket.user_id,
        bucket_id: bucket.id,
        amount,
        currency: bucket.currency,
        date: (date ?? D.today()).slice(0, 10),
        source,
        source_id: sourceId,
        description,
    });
}

/** Moves funded money between two different buckets of the same currency. */
export function move(
    from: Bucket,
    to: Bucket,
    amount: Money,
    description: string | null = null,
    source: AllocationSource = 'transfer',
    date: string | null = null,
): void {
    if (!amount.isPositive() || from.currency !== to.currency || from.id === to.id) {
        throw new Error('Money can only move between two different buckets of the same currency.');
    }

    dbTransaction(() => {
        credit(from, amount.negate(), source, to.id, date, description);
        credit(to, amount, source, from.id, date, description);
    });
}

export function openingBalance(bucket: Bucket): Money {
    return Money.fromCents(value<number>(
        `SELECT COALESCE(SUM(amount), 0) FROM allocations WHERE user_id = ? AND bucket_id = ? AND source = 'opening'`,
        [bucket.user_id, bucket.id],
    ));
}

/** The money a bucket started with: one allocation dated when tracking began; zero removes it. */
export function setOpeningBalance(bucket: Bucket, amount: Money): void {
    const existing = selectOne<Allocation>(
        tables.allocations,
        `SELECT * FROM allocations WHERE user_id = ? AND bucket_id = ? AND source = 'opening' ORDER BY id LIMIT 1`,
        [bucket.user_id, bucket.id],
    );

    if (!amount.isPositive()) {
        if (existing) run('DELETE FROM allocations WHERE id = ?', [existing.id]);

        return;
    }

    if (existing) {
        update(tables.allocations, existing.id, { amount });

        return;
    }

    credit(bucket, amount, 'opening', null, bucket.tracking_started_on, __('buckets.opening_balance'));
}

export function isRemovable(allocation: Allocation): boolean {
    return allocation.source === 'adjustment' || allocation.source === 'opening' || allocation.source === 'transfer';
}

/** Removes a manual allocation; a move between buckets is removed on both sides. */
export function removeAllocation(allocation: Allocation): void {
    dbTransaction(() => {
        if (allocation.source === 'transfer' && allocation.source_id !== null) {
            const counterpart = first<{ id: number }>(
                `SELECT id FROM allocations WHERE user_id = ? AND bucket_id = ? AND source = 'transfer' AND source_id = ? AND amount = ? AND date = ? LIMIT 1`,
                [allocation.user_id, allocation.source_id, allocation.bucket_id, allocation.amount.negate().toCents(), allocation.date],
            );
            if (counterpart) run('DELETE FROM allocations WHERE id = ?', [counterpart.id]);
        }

        run('DELETE FROM allocations WHERE id = ?', [allocation.id]);
    });
}

export function defaultBucket(userId: number, currency: string): Bucket | null {
    return selectOne<Bucket>(tables.buckets, 'SELECT * FROM buckets WHERE user_id = ? AND currency = ? AND is_default = 1 ORDER BY id LIMIT 1', [userId, currency]);
}

/** The currency's catch-all bucket, created on first need. */
export function ensureDefaultBucket(user: User | number, currency: string): Bucket {
    const userId = typeof user === 'number' ? user : user.id;
    const existing = defaultBucket(userId, currency);
    if (existing) return existing;

    return insert<Bucket>(tables.buckets, {
        user_id: userId,
        name: __('buckets.default_name'),
        kind: 'savings',
        currency,
        priority: 9999,
        is_default: true,
        tracking_started_on: D.today(),
        carry_over: 'carry',
        cycle_every: 1,
        completes_on_purchase: false,
    });
}

/** Before a bucket is deleted its positive funded money goes to the default bucket. */
export function releaseFunds(bucket: Bucket): void {
    const funds = balance(bucket);
    const fallback = defaultBucket(bucket.user_id, bucket.currency);

    if (funds.isPositive() && fallback !== null && fallback.id !== bucket.id) move(bucket, fallback, funds);
}

// ---- BucketManager ---------------------------------------------------------------------

/** Creates or updates a bucket, keeping one default per currency and one spending bucket per category/currency/cycle. */
export function saveBucket(user: User, data: Record<string, any>, bucket: Bucket | null = null): Bucket {
    return dbTransaction(() => {
        const kind = data.kind as Bucket['kind'];
        const fillRule = data.fill_rule ?? null;
        const carryOver = data.carry_over ?? 'carry';
        const hasCycle = data.cycle !== undefined && data.cycle !== null;
        const stepUp = fillRule !== null && fillRule !== 'fill_to_target' && !empty(data.step_up_after_bucket_id) && data.step_up_value !== undefined && data.step_up_value !== null;

        const attributes: Record<string, any> = {
            name: data.name ?? categoryName(user, Number(data.category_id ?? 0)) ?? __('buckets.untitled'),
            kind,
            currency: data.currency,
            priority: data.priority ?? bucket?.priority ?? 100,
            category_id: kind === 'spending' ? data.category_id : null,
            cycle: data.cycle ?? null,
            cycle_every: hasCycle ? Number(data.cycle_every ?? 1) : 1,
            cycle_anchor: hasCycle ? (data.cycle_anchor ? String(data.cycle_anchor).slice(0, 10) : null) : null,
            cycle_goal: hasCycle && kind === 'savings' && data.cycle_goal !== undefined && data.cycle_goal !== null ? Money.of(data.cycle_goal) : null,
            cap_amount: data.cap_amount !== undefined && data.cap_amount !== null ? Money.of(data.cap_amount) : null,
            fill_rule: fillRule,
            fill_value: fillRule !== null && fillRule !== 'fill_to_target' ? decimal4(data.fill_value) : null,
            step_up_value: stepUp ? decimal4(data.step_up_value) : null,
            step_up_after_bucket_id: stepUp ? Number(data.step_up_after_bucket_id) : null,
            completes_on_purchase: kind === 'savings' && Boolean(data.completes_on_purchase ?? false),
            carry_over: carryOver,
            overflow_bucket_id: carryOver === 'overflow' ? (data.overflow_bucket_id ?? null) : null,
            allowed_account_ids: !empty(data.allowed_account_ids) ? (data.allowed_account_ids as unknown[]).map((id) => Number(id)) : null,
            is_default: Boolean(data.is_default ?? false),
        };

        let target = bucket;
        if (target === null && kind === 'spending') {
            target = selectOne<Bucket>(
                tables.buckets,
                `SELECT * FROM buckets WHERE user_id = ? AND category_id IS ? AND currency = ? AND cycle IS ? LIMIT 1`,
                [user.id, attributes.category_id, String(attributes.currency).toUpperCase(), attributes.cycle],
            );
        }

        if (target === null) {
            target = insert<Bucket>(tables.buckets, { ...attributes, user_id: user.id, tracking_started_on: D.today() });
        } else {
            update(tables.buckets, target.id, attributes);
            target = refreshBucket(target);
        }

        if ('opening_balance' in data) setOpeningBalance(target, Money.of(data.opening_balance ?? 0));

        if (target.is_default) {
            run('UPDATE buckets SET is_default = 0 WHERE user_id = ? AND currency = ? AND id != ?', [user.id, target.currency, target.id]);
        }

        return target;
    });
}

export function deleteBucket(bucket: Bucket): void {
    dbTransaction(() => {
        releaseFunds(bucket);
        run('DELETE FROM buckets WHERE id = ?', [bucket.id]);
    });
}

function empty(value: unknown): boolean {
    return value === null || value === undefined || value === '' || value === 0 || value === '0' || value === false
        || (Array.isArray(value) && value.length === 0);
}

/** decimal(15,4) column: the value with four decimals, like MariaDB returns it. */
function decimal4(input: unknown): string | null {
    if (input === null || input === undefined || input === '') return null;
    const number = Number(input);

    return Number.isFinite(number) ? number.toFixed(4) : null;
}

// ---- BucketService (spending limits) --------------------------------------------------

const NEAR_LIMIT_THRESHOLD = 80;

/** The current cycle's first and last day (calendar months when the bucket has no cycle). */
export function periodBounds(bucket: Bucket, at: string | null = null): [string, string] {
    const date = at ?? D.today();
    const period = cyclePeriod(bucket) ?? new CyclePeriod('monthly');

    return [period.startOf(date), period.endOf(date)];
}

export interface LimitProgress {
    spent: Money;
    remaining: Money;
    percentage: number;
    status: 'on_track' | 'near_limit' | 'exceeded';
}

/** Limit progress of a spending bucket for its current cycle. */
export function progress(bucket: Bucket): LimitProgress {
    const [start, end] = periodBounds(bucket);
    const spent = expenseTotal(bucket.user_id, bucket.category_id as number, bucket.currency, start, end);
    const cap = effectiveCap(bucket, D.today()) as Money;
    const percentage = spent.percentageOf(cap);

    return {
        spent,
        remaining: cap.subtract(spent),
        percentage: Math.min(percentage, 999),
        status: percentage >= 100 ? 'exceeded' : percentage >= NEAR_LIMIT_THRESHOLD ? 'near_limit' : 'on_track',
    };
}

// ---- IncomeAllocator ---------------------------------------------------------------------

let pendingOverrides = new Map<number, Money>();

/** Runs a callback during which any recorded income uses these explicit amounts instead of the rules. */
export function withOverrides<T>(overrides: { bucket_id: number | string; amount: number | string }[], callback: () => T): T {
    pendingOverrides = new Map(overrides.map((row) => [Number(row.bucket_id), Money.of(row.amount)]));
    try {
        return callback();
    } finally {
        pendingOverrides = new Map();
    }
}

function allocationRoom(bucket: Bucket, date: string): Money | null {
    const cap = effectiveCap(bucket, date);
    if (cap === null) return null;
    if (bucket.fill_rule !== 'fill_to_target' && bucket.kind !== 'savings') return null;

    const missing = cap.subtract(available(bucket));

    return missing.isPositive() ? missing : Money.zero();
}

function alreadyAllocated(userId: number, transactionId: number): boolean {
    return first(
        `SELECT 1 FROM allocations WHERE user_id = ? AND source IN ('income', 'planned') AND source_id = ? LIMIT 1`,
        [userId, transactionId],
    ) !== undefined;
}

export function allocateIncome(user: User, transactionId: number, accountId: number, amount: Money, currency: string, date: string): void {
    if (!amount.isPositive() || alreadyAllocated(user.id, transactionId)) return;

    const buckets = bucketsInPriorityOrder(user.id, currency);
    const ids = new Set(buckets.map((bucket) => bucket.id));
    const overrides = new Map([...pendingOverrides].filter(([bucketId]) => ids.has(bucketId)));

    if (overrides.size === 0 && buckets.every((bucket) => bucket.fill_rule === null)) return;

    const inputs: WaterfallBucket[] = buckets
        .filter((bucket) => acceptsAccount(bucket, accountId) && !isCompletedOn(bucket, date))
        .map((bucket) => ({
            id: bucket.id,
            rule: bucket.fill_rule,
            value: fillValueFor(bucket, date),
            room: allocationRoom(bucket, date),
            received: receivedInCycle(bucket, date),
        }));

    const result = distribute(amount, inputs, overrides);
    const source: AllocationSource = overrides.size > 0 ? 'planned' : 'income';

    for (const [bucketId, money] of result.allocations) {
        credit(buckets.find((bucket) => bucket.id === bucketId) as Bucket, money, source, transactionId, date);
    }

    if (result.leftover.isPositive()) {
        const fallback = ensureDefaultBucket(user, currency);
        if (acceptsAccount(fallback, accountId)) credit(fallback, result.leftover, source, transactionId, date);
    }
}

export function releaseIncome(user: User, transactionId: number): void {
    run(`DELETE FROM allocations WHERE user_id = ? AND source IN ('income', 'planned') AND source_id = ?`, [user.id, transactionId]);
}

export function allocationsFor(bucketIds: number[]): Allocation[] {
    if (!bucketIds.length) return [];

    return select<Allocation>(
        tables.allocations,
        `SELECT * FROM allocations WHERE bucket_id IN (${bucketIds.map(() => '?').join(', ')}) ORDER BY date DESC, id DESC`,
        bucketIds,
    );
}

export function anyFillRule(userId: number): boolean {
    return all('SELECT 1 FROM buckets WHERE user_id = ? AND fill_rule IS NOT NULL LIMIT 1', [userId]).length > 0;
}

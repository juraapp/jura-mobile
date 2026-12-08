import { beforeEach, describe, expect, it } from 'vitest';
import { all, value } from '../../src/server/db/connection';
import { find, insert, tables } from '../../src/server/db/model';
import type { Account, Bucket, Category, PlannedEvent, User, WishlistItem } from '../../src/server/models';
import { credit, defaultBucket, reopen } from '../../src/server/planning/buckets';
import { purchase } from '../../src/server/planning/wishlist';
import { record } from '../../src/server/ledger/transactions';
import { Money } from '../../src/server/support/money';
import { setNow } from '../../src/server/support/date';
import { actingAs, makeAccount, makeBucket, makeCategory, makeUser, visit } from '../helpers';

// Port of tests/Feature/IncomeAllocationTest.php
let user: User;
let debit: Account;
let cash: Account;
let incomeCategory: Category;

beforeEach(() => {
    setNow('2026-10-12T09:00:00Z');
    user = actingAs(makeUser());
    debit = makeAccount(user, { name: 'Debit' });
    cash = makeAccount(user, { name: 'Cash' });
    incomeCategory = makeCategory(user, { type: 'income', name: 'Salary' });
});

function income(amount: number, account: Account | null = null, date = '2026-10-12'): number {
    return record(user, 'income', { account_id: (account ?? debit).id, category_id: incomeCategory.id, amount, date, description: 'Pay' });
}

const funded = (bucket: Bucket) => Money.fromCents(value<number>('SELECT COALESCE(SUM(amount), 0) FROM allocations WHERE bucket_id = ?', [bucket.id])).toFloat();

function bucket(name: string, priority: number, rule: string | null, fillValue: string | number | null = null, attributes: Record<string, unknown> = {}): Bucket {
    return makeBucket(user, {
        name, priority, fill_rule: rule, fill_value: fillValue === null ? null : String(fillValue), tracking_started_on: '2026-10-12', ...attributes,
    });
}

describe('Income allocation', () => {
    it('fills buckets in priority order and the rest goes to the default bucket', () => {
        const car = bucket('Car', 10, 'percent', 20);
        const trip = bucket('Trip', 20, 'fixed', 100);
        const transactionId = income(1000);

        expect(funded(car)).toBe(200);
        expect(funded(trip)).toBe(100);
        const fallback = defaultBucket(user.id, 'COP');
        expect(fallback).not.toBeNull();
        expect(funded(fallback!)).toBe(700);
        expect(value(`SELECT COUNT(*) FROM allocations WHERE source = 'income' AND source_id = ?`, [transactionId])).toBe(3);
    });

    it('allocates nothing when no bucket has a fill rule', () => {
        makeBucket(user);
        income(1000);
        expect(value('SELECT COUNT(*) FROM allocations')).toBe(0);
        expect(defaultBucket(user.id, 'COP')).toBeNull();
    });

    it('leaves expenses and buckets in other currencies alone', () => {
        const usd = bucket('Dollars', 10, 'percent', 50, { currency: 'USD' });
        const cop = bucket('Pesos', 20, 'percent', 10);
        record(user, 'expense', { account_id: debit.id, category_id: makeCategory(user).id, amount: 500, date: '2026-10-12' });
        expect(value('SELECT COUNT(*) FROM allocations')).toBe(0);

        income(1000);
        expect(funded(usd)).toBe(0);
        expect(funded(cop)).toBe(100);
    });

    it('a bucket restricted to other accounts does not receive this income', () => {
        const cashOnly = bucket('Cash stash', 10, 'percent', 50, { allowed_account_ids: [cash.id] });
        const anywhere = bucket('Anywhere', 20, 'percent', 10);
        income(1000, debit);
        expect(funded(cashOnly)).toBe(0);
        expect(funded(anywhere)).toBe(100);
        income(1000, cash);
        expect(funded(cashOnly)).toBe(500);
    });

    it('earlier buckets win when the income is too small', () => {
        const first = bucket('First', 1, 'fixed', 80);
        const second = bucket('Second', 2, 'fixed', 80);
        income(100);
        expect(funded(first)).toBe(80);
        expect(funded(second)).toBe(20);
    });

    it('fill to target only tops up what is missing', () => {
        const goal = bucket('Goal', 1, 'fill_to_target', null, { cap_amount: Money.of(500) });
        credit(goal, Money.of(300), 'adjustment');
        income(1000);
        expect(funded(goal)).toBe(500);
    });

    it('savings buckets stop filling at their target', () => {
        const goal = bucket('Goal', 1, 'percent', 50, { cap_amount: Money.of(120) });
        income(1000);
        expect(funded(goal)).toBe(120);
        income(1000);
        expect(funded(goal)).toBe(120);
    });

    it('editing an income reallocates it', async () => {
        const car = bucket('Car', 10, 'percent', 10);
        const transactionId = income(1000);
        expect(funded(car)).toBe(100);

        const result = await visit('PATCH', `/finances/transactions/${transactionId}`, {
            account_id: debit.id, category_id: incomeCategory.id, amount: 2000, date: '2026-10-12', type: 'income',
        });
        expect(result.response.kind).toBe('redirect');
        expect(funded(car)).toBe(200);
        expect(value('SELECT COUNT(*) FROM allocations WHERE bucket_id = ?', [car.id])).toBe(1);
    });

    it('deleting an income removes its allocations', async () => {
        const car = bucket('Car', 10, 'percent', 10);
        const transactionId = income(1000);
        credit(car, Money.of(5), 'adjustment');

        await visit('DELETE', `/finances/transactions/${transactionId}`);
        expect(funded(car)).toBe(5);
        expect(value('SELECT COUNT(*) FROM allocations WHERE source_id = ?', [transactionId])).toBe(0);
    });

    it('incomes created through the transactions page also fill buckets', async () => {
        const car = bucket('Car', 10, 'percent', 10);
        await visit('POST', '/finances/transactions', { type: 'income', account_id: debit.id, category_id: incomeCategory.id, amount: 3000, date: '2026-10-12' });
        expect(funded(car)).toBe(300);
    });

    it('realizing a planned income with overrides allocates exactly what was chosen', async () => {
        const car = bucket('Car', 10, 'percent', 90);
        const trip = bucket('Trip', 20, 'percent', 5);
        const event = insert<PlannedEvent>(tables.planned_events, {
            user_id: user.id, type: 'income', description: 'Client', amount: Money.of(1000), currency: 'COP', date: '2026-10-20',
            certainty: 'expected', status: 'planned',
            allocation_overrides: [{ bucket_id: trip.id, amount: 300 }, { bucket_id: car.id, amount: 100 }],
        });

        const result = await visit('POST', `/planning/cash-flow/${event.id}/realize`, { account_id: debit.id, category_id: incomeCategory.id });
        expect(result.errors).toEqual({});
        expect(funded(trip)).toBe(300);
        expect(funded(car)).toBe(100);
        expect(funded(defaultBucket(user.id, 'COP')!)).toBe(600);
        const realized = find<PlannedEvent>(tables.planned_events, event.id)!;
        const allocation = all<{ source_id: number; source: string }>('SELECT source_id, source FROM allocations WHERE bucket_id = ?', [trip.id])[0];
        expect(allocation.source_id).toBe(realized.realized_transaction_id);
        expect(allocation.source).toBe('planned');
        expect(value('SELECT COUNT(*) FROM transactions')).toBe(1);
    });

    it('a planned event can store allocation overrides but only for own buckets', async () => {
        const car = bucket('Car', 10, 'percent', 10);
        const stranger = makeUser();
        const foreign = makeBucket(stranger);

        let result = await visit('POST', '/planning/cash-flow', {
            type: 'income', description: 'Client', amount: 500, date: '2026-11-01', certainty: 'confirmed',
            allocation_overrides: [{ bucket_id: car.id, amount: 200 }],
        });
        expect(result.errors).toEqual({});
        const stored = all<{ allocation_overrides: string }>('SELECT allocation_overrides FROM planned_events')[0];
        expect(JSON.parse(stored.allocation_overrides)).toEqual([{ bucket_id: car.id, amount: '200.00' }]);

        result = await visit('POST', '/planning/cash-flow', {
            type: 'income', description: 'Client', amount: 500, date: '2026-11-01', certainty: 'confirmed',
            allocation_overrides: [{ bucket_id: foreign.id, amount: 200 }],
        });
        expect(Object.keys(result.errors)).toContain('allocation_overrides.0.bucket_id');
    });

    it('a fixed fill on a bucket with a cycle is per cycle, not per income', () => {
        const leisure = bucket('Leisure', 0, 'fixed', 150000, { cycle: 'monthly', cap_amount: Money.of(150000), kind: 'spending' });
        const savings = bucket('Savings', 1, 'fixed', 300000, { cycle: 'monthly' });
        const car = bucket('Purchase', 2, 'of_remaining', '80.952381', { cap_amount: Money.of(10000000) });
        const restoration = bucket('Restoration', 3, 'of_remaining', 100);

        for (const amount of [2000000, 1000000, 1500000]) income(amount);

        expect(funded(leisure)).toBe(150000);
        expect(funded(savings)).toBe(300000);
        expect(Math.abs(funded(car) - 3278571)).toBeLessThanOrEqual(2);
        expect(Math.abs(funded(restoration) - 771429)).toBeLessThanOrEqual(2);

        income(2000000, null, '2026-11-02');
        expect(funded(leisure)).toBe(300000);
        expect(funded(savings)).toBe(600000);
    });

    it('buying the item of a completing bucket closes it and a waiting bucket steps up', () => {
        const restoration = bucket('Restoration', 3, 'fixed', 10);
        const car = bucket('Car', 2, 'fixed', 500000, {
            cap_amount: Money.of(1000000), completes_on_purchase: true, carry_over: 'overflow', overflow_bucket_id: restoration.id,
        });
        const savings = bucket('Savings', 1, 'fixed', 100, { cycle: 'monthly', step_up_value: '300', step_up_after_bucket_id: car.id });

        credit(car, Money.of(1200000), 'adjustment', null, '2026-10-12');
        const expenseCategory = makeCategory(user);
        const item = insert<WishlistItem>(tables.wishlist_items, {
            user_id: user.id, name: 'Car', price: Money.of(1000000), currency: 'COP', bucket_id: car.id, importance: 3, status: 'wanted',
        });

        purchase(user, item, { account_id: debit.id, category_id: expenseCategory.id });

        expect(find<Bucket>(tables.buckets, car.id)!.completed_on).toBe('2026-10-12');
        expect(funded(car)).toBe(0);
        expect(funded(restoration)).toBe(200000);

        income(10000, null, '2026-10-20');
        expect(funded(car)).toBe(0);
        expect(funded(savings)).toBe(100);
        expect(funded(restoration)).toBe(200010);

        income(10000, null, '2026-11-03');
        expect(funded(savings)).toBe(400);

        reopen(find<Bucket>(tables.buckets, car.id)!);
        expect(find<Bucket>(tables.buckets, car.id)!.completed_on).toBeNull();
    });
});

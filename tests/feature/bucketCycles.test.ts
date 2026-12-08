import { beforeEach, describe, expect, it } from 'vitest';
import { value } from '../../src/server/db/connection';
import { find, insert, tables } from '../../src/server/db/model';
import type { Bucket, PlannedEvent, User } from '../../src/server/models';
import { closeDue } from '../../src/server/planning/cycles';
import { cashFlowProject } from '../../src/server/planning/plannedEvents';
import { run } from '../../src/server/db/connection';
import { Money } from '../../src/server/support/money';
import { setNow } from '../../src/server/support/date';
import { actingAs, expense, makeAccount, makeBucket, makeCategory, makeUser } from '../helpers';

// Ports of tests/Feature/BucketCycleTest.php and CashFlowProjectorTest.php
let user: User;

const funded = (bucket: Bucket) => Money.fromCents(value<number>('SELECT COALESCE(SUM(amount), 0) FROM allocations WHERE bucket_id = ?', [bucket.id])).toFloat();

function fund(bucket: Bucket, amount: number, date = '2026-10-10') {
    insert(tables.allocations, { user_id: user.id, bucket_id: bucket.id, amount: Money.of(amount), currency: bucket.currency, date, source: 'adjustment' });
}

describe('Bucket cycles', () => {
    beforeEach(() => {
        setNow('2026-11-02T08:00:00Z');
        user = actingAs(makeUser());
    });

    const bucket = (carry: string, attributes: Record<string, unknown> = {}) => makeBucket(user, {
        cycle: 'monthly', carry_over: carry, tracking_started_on: '2026-10-01', ...attributes,
    });
    const defaultBucket = () => makeBucket(user, { name: 'Unallocated', is_default: true, priority: 9999 });

    it('carry keeps the money and marks the cycle closed', () => {
        const b = bucket('carry');
        fund(b, 300);
        expect(closeDue()).toBe(1);
        expect(funded(b)).toBe(300);
        expect(find<Bucket>(tables.buckets, b.id)!.cycle_closed_through).toBe('2026-10-31');
    });

    it('release returns the leftover to the default bucket', () => {
        const fallback = defaultBucket();
        const b = bucket('release');
        fund(b, 300);
        closeDue();
        expect(funded(b)).toBe(0);
        expect(funded(fallback)).toBe(300);
        expect(value(`SELECT COUNT(*) FROM allocations WHERE source = 'carry'`)).toBe(2);
    });

    it('release creates the default bucket when there is none', () => {
        const b = bucket('release');
        fund(b, 300);
        closeDue();
        const fallback = find<Bucket>(tables.buckets, value<number>('SELECT id FROM buckets WHERE is_default = 1')!)!;
        expect(funded(fallback)).toBe(300);
    });

    it('overflow moves the leftover to the chosen bucket', () => {
        const target = makeBucket(user, { name: 'Target' });
        const b = bucket('overflow', { overflow_bucket_id: target.id });
        fund(b, 300);
        closeDue();
        expect(funded(b)).toBe(0);
        expect(funded(target)).toBe(300);
    });

    it('only positive leftovers move and money arriving in the new cycle stays', () => {
        const fallback = defaultBucket();
        const b = bucket('release');
        fund(b, 300, '2026-10-10');
        fund(b, 90, '2026-11-01');
        closeDue();
        expect(funded(b)).toBe(90);
        expect(funded(fallback)).toBe(300);

        const category = makeCategory(user);
        const overspent = bucket('release', { category_id: category.id, kind: 'spending', cap_amount: Money.of(100), name: 'Overspent' });
        fund(overspent, 50);
        expense(user, makeAccount(user), category, 80, '2026-10-20');
        closeDue();
        expect(funded(overspent)).toBe(50);
    });

    it('spending in the category reduces what is released', () => {
        const fallback = defaultBucket();
        const category = makeCategory(user);
        const b = bucket('release', { kind: 'spending', category_id: category.id, cap_amount: Money.of(500) });
        fund(b, 500);
        expense(user, makeAccount(user), category, 200, '2026-10-20');
        closeDue();
        expect(funded(fallback)).toBe(300);
        expect(funded(b)).toBe(200);
    });

    it('running twice does not move money twice', () => {
        const fallback = defaultBucket();
        const b = bucket('release');
        fund(b, 300);
        expect(closeDue()).toBe(1);
        expect(closeDue()).toBe(0);
        expect(funded(fallback)).toBe(300);
    });

    it('buckets without a cycle or created in the current cycle are skipped', () => {
        const noCycle = bucket('release', { cycle: null, name: 'No cycle' });
        const fresh = bucket('release', { tracking_started_on: '2026-11-01', name: 'Fresh' });
        fund(noCycle, 100);
        fund(fresh, 100, '2026-11-01');
        expect(closeDue()).toBe(0);
        expect(funded(noCycle)).toBe(100);
        expect(funded(fresh)).toBe(100);
    });

    it('yearly buckets close in the new year only', () => {
        const b = bucket('carry', { cycle: 'yearly', tracking_started_on: '2025-03-01' });
        expect(closeDue()).toBe(1);
        expect(find<Bucket>(tables.buckets, b.id)!.cycle_closed_through).toBe('2025-12-31');
        setNow('2027-01-03T08:00:00Z');
        expect(closeDue()).toBe(1);
        expect(find<Bucket>(tables.buckets, b.id)!.cycle_closed_through).toBe('2026-12-31');
    });
});

describe('Cash flow projector', () => {
    beforeEach(() => {
        setNow('2026-10-12T09:00:00Z');
        user = actingAs(makeUser());
        makeAccount(user, { initial_balance: Money.of(1000000) });
        plan('income', 500000, '2026-11-05', 'confirmed');
        plan('income', 300000, '2026-11-20', 'expected');
        plan('income', 200000, '2026-11-25', 'speculative');
        plan('expense', 100000, '2026-11-10', 'speculative');
        plan('expense', 50000, '2026-12-03', 'confirmed');
        plan('expense', 20000, '2026-10-10', 'expected');
        plan('income', 999999, '2026-11-06', 'confirmed', 'realized');
        plan('expense', 888888, '2026-11-07', 'confirmed', 'skipped');
        plan('income', 77, '2027-09-01', 'confirmed');
    });

    function plan(type: string, amount: number, date: string, certainty: string, status = 'planned', currency = 'COP') {
        insert<PlannedEvent>(tables.planned_events, { user_id: user.id, type, description: 'Plan', amount: Money.of(amount), date, certainty, status, currency });
    }

    const months = (view: 'conservative' | 'expected' | 'optimistic', count = 3) => cashFlowProject(user, view, count).get('COP')!.months;

    it('conservative view counts only confirmed income but all expenses', () => {
        const rows = months('conservative');
        expect(rows[0].month).toBe('2026-10');
        expect(rows[0].income.toDecimalString()).toBe('0.00');
        expect(rows[0].expense.toDecimalString()).toBe('20000.00');
        expect(rows[0].closing.toDecimalString()).toBe('980000.00');
        expect(rows[1].income.toDecimalString()).toBe('500000.00');
        expect(rows[1].expense.toDecimalString()).toBe('100000.00');
        expect(rows[1].closing.toDecimalString()).toBe('1380000.00');
        expect(rows[2].expense.toDecimalString()).toBe('50000.00');
        expect(rows[2].closing.toDecimalString()).toBe('1330000.00');
    });

    it('expected view adds expected income', () => {
        const rows = months('expected');
        expect(rows[1].income.toDecimalString()).toBe('800000.00');
        expect(rows[1].closing.toDecimalString()).toBe('1680000.00');
    });

    it('optimistic view adds speculative income', () => {
        const rows = months('optimistic');
        expect(rows[1].income.toDecimalString()).toBe('1000000.00');
        expect(rows[1].closing.toDecimalString()).toBe('1880000.00');
    });

    it('opening balance is the current net worth and events beyond the horizon are ignored', () => {
        const projection = cashFlowProject(user, 'optimistic', 3);
        expect(projection.get('COP')!.opening.toDecimalString()).toBe('1000000.00');
        expect(projection.get('COP')!.months).toHaveLength(3);
    });

    it('currencies are projected separately', () => {
        plan('income', 100, '2026-11-02', 'confirmed', 'planned', 'USD');
        const projection = cashFlowProject(user, 'conservative', 3);
        expect([...projection.keys()].sort()).toEqual(['COP', 'USD']);
        expect(projection.get('USD')!.opening.toDecimalString()).toBe('0.00');
        expect(projection.get('USD')!.months[1].closing.toDecimalString()).toBe('100.00');
    });

    it('yield bearing accounts add projected interest to the forecast', () => {
        run(`UPDATE accounts SET yield_rate = '9.3000', yield_compounding = 'daily'`);
        const rows = months('conservative');
        expect(rows[0].interest.isPositive()).toBe(true);
        expect(rows[1].interest.toFloat()).toBeGreaterThan(rows[0].interest.toFloat() * 0.9);
        expect(rows[0].net.toDecimalString()).toBe(rows[0].income.subtract(rows[0].expense).add(rows[0].interest).toDecimalString());
    });

    it('accounts without a rate earn nothing', () => {
        expect(months('conservative')[0].interest.toDecimalString()).toBe('0.00');
    });
});

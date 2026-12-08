import { describe, expect, it } from 'vitest';
import { ForecastEngine, type EngineBucket, type EngineIncome, type EngineLine } from '../../src/server/planning/support/forecast';
import { Money } from '../../src/server/support/money';
import type { CarryOverPolicy, CyclePeriodType, FillRule } from '../../src/server/models';

// Port of tests/Unit/ForecastEngineTest.php
const START = '2026-10-01';

interface BucketOptions {
    rule?: FillRule | null; value?: number | string | null; isDefault?: boolean; accounts?: number[] | null; target?: number | null;
    savings?: boolean; cycle?: CyclePeriodType | null; carry?: CarryOverPolicy; overflow?: number | null;
}

function bucket(id: number, balance: number = 0, options: BucketOptions = {}): EngineBucket {
    return {
        id,
        rule: options.rule ?? null,
        value: options.value === undefined || options.value === null ? null : String(options.value),
        target: options.target === undefined || options.target === null ? null : Money.of(options.target),
        isSavings: options.savings ?? true,
        balance: Money.of(balance),
        allowedAccountIds: options.accounts ?? null,
        cycle: options.cycle ?? null,
        carryOver: options.carry ?? 'carry',
        overflowBucketId: options.overflow ?? null,
        isDefault: options.isDefault ?? false,
    };
}

const income = (date: string, amount: number, accountId: number | null = null): EngineIncome => ({ date, amount: Money.of(amount), accountId });

function line(id: number, price: number, bucketId: number | null = null, options: { notBefore?: string; desiredBy?: string; importance?: number; blocked?: string } = {}): EngineLine {
    return {
        itemId: id, name: `Item ${id}`, price: Money.of(price), bucketId,
        notBefore: options.notBefore ?? null, desiredBy: options.desiredBy ?? null, importance: options.importance ?? 3, blocked: options.blocked ?? null,
    };
}

function simulate(buckets: EngineBucket[], incomes: EngineIncome[], lines: EngineLine[], end = '2027-03-31') {
    const result = new ForecastEngine().run({ start: START, end, buckets, incomes }, lines);

    return Object.fromEntries(result.lines.map((row) => [row.itemId, {
        date: row.purchaseDate, delay: row.delayDays, shortfall: row.shortfall.toDecimalString(), late: row.late,
    }]));
}

describe('ForecastEngine', () => {
    it('an item the bucket can already afford is bought today', () => {
        const out = simulate([bucket(1, 1000)], [], [line(1, 800, 1)]);
        expect(out[1].date).toBe(START);
        expect(out[1].delay).toBe(0);
    });

    it('an item waits for the income that funds it', () => {
        const out = simulate([bucket(1, 0, { rule: 'fixed', value: 500 })], [income('2026-10-10', 1000), income('2026-11-10', 1000)], [line(1, 900, 1)]);
        expect(out[1].date).toBe('2026-11-10');
        expect(out[1].delay).toBe(40);
    });

    it('items are bought strictly in the given order', () => {
        const buckets = [bucket(1, 100, { rule: 'fixed', value: 500 })];
        const incomes = [income('2026-10-20', 1000)];
        const expensiveFirst = simulate(buckets, incomes, [line(1, 500, 1), line(2, 50, 1)]);
        expect(expensiveFirst[1].date).toBe('2026-10-20');
        expect(expensiveFirst[2].date).toBe('2026-10-20');
        const cheapFirst = simulate(buckets, incomes, [line(2, 50, 1), line(1, 500, 1)]);
        expect(cheapFirst[2].date).toBe(START);
        expect(cheapFirst[1].date).toBe('2026-10-20');
    });

    it('not before delays a purchase even when funds exist', () => {
        expect(simulate([bucket(1, 1000)], [], [line(1, 100, 1, { notBefore: '2026-12-15' })])[1].date).toBe('2026-12-15');
    });

    it('an item that cannot be afforded before the horizon reports its shortfall', () => {
        const out = simulate([bucket(1, 100)], [], [line(1, 700, 1)]);
        expect(out[1].date).toBeNull();
        expect(out[1].delay).toBeNull();
        expect(out[1].shortfall).toBe('600.00');
    });

    it('items sharing a bucket spend the same money', () => {
        const out = simulate([bucket(1, 600, { rule: 'fixed', value: 300 })], [income('2026-11-01', 1000), income('2026-12-01', 1000)], [line(1, 500, 1), line(2, 500, 1)]);
        expect(out[1].date).toBe(START);
        expect(out[2].date).toBe('2026-12-01');
    });

    it('an item without a bucket draws from the default bucket', () => {
        const out = simulate([bucket(1, 0, { rule: 'fixed', value: 100 }), bucket(2, 50, { isDefault: true })], [income('2026-10-12', 1000)], [line(1, 800)]);
        expect(out[1].date).toBe('2026-10-12');
    });

    it('buckets restricted to other accounts do not receive the income', () => {
        const out = simulate([bucket(1, 0, { rule: 'percent', value: 100, accounts: [7] })], [income('2026-10-12', 1000, 8), income('2026-10-20', 1000, 7)], [line(1, 900, 1)]);
        expect(out[1].date).toBe('2026-10-20');
    });

    it('savings buckets stop filling at their target', () => {
        const out = simulate([bucket(1, 0, { rule: 'percent', value: 100, target: 300 })], [income('2026-10-12', 1000), income('2026-11-12', 1000)], [line(1, 600, 1)]);
        expect(out[1].date).toBeNull();
        expect(out[1].shortfall).toBe('300.00');
    });

    it('income fills nothing when no bucket has a rule', () => {
        expect(simulate([bucket(1, 0)], [income('2026-10-12', 1000)], [line(1, 100, 1)])[1].date).toBeNull();
    });

    it('priority order decides who gets a short income', () => {
        const out = simulate([bucket(1, 0, { rule: 'fixed', value: 400 }), bucket(2, 0, { rule: 'fixed', value: 400 })], [income('2026-10-12', 500)], [line(1, 400, 1), line(2, 400, 2)]);
        expect(out[1].date).toBe('2026-10-12');
        expect(out[2].date).toBeNull();
    });

    it('a blocked item is skipped and does not hold up the others', () => {
        const out = simulate([bucket(1, 1000)], [], [line(1, 100, 1, { blocked: 'accounts' }), line(2, 100, 1)]);
        expect(out[1].date).toBeNull();
        expect(out[2].date).toBe(START);
    });

    it('the late flag marks purchases after the wanted by date', () => {
        const out = simulate([bucket(1, 0, { rule: 'fixed', value: 1000 })], [income('2026-12-10', 1000)], [line(1, 800, 1, { desiredBy: '2026-11-30' }), line(2, 100, 1, { desiredBy: '2027-02-01' })]);
        expect(out[1].late).toBe(true);
        expect(out[2].late).toBe(false);
    });

    it('release at the end of a cycle moves leftovers to the default bucket', () => {
        const out = simulate([bucket(1, 300, { cycle: 'monthly', carry: 'release' }), bucket(2, 0, { isDefault: true })], [], [line(1, 300, 2)]);
        expect(out[1].date).toBe('2026-10-31');
    });

    it('overflow at the end of a cycle moves leftovers to the chosen bucket', () => {
        const out = simulate([bucket(1, 300, { cycle: 'monthly', carry: 'overflow', overflow: 3 }), bucket(2, 0, { isDefault: true }), bucket(3, 0)], [], [line(1, 300, 3)]);
        expect(out[1].date).toBe('2026-10-31');
    });

    it('the result reports each bucket balance at the end', () => {
        const result = new ForecastEngine().run({ start: START, end: '2026-12-31', buckets: [bucket(1, 1000), bucket(2, 5, { isDefault: true })], incomes: [] }, [line(1, 400, 1)]);
        expect(result.endBalances.get(1)!.toDecimalString()).toBe('600.00');
        expect(result.endBalances.get(2)!.toDecimalString()).toBe('5.00');
    });

    it('a fixed fill on a cycle bucket is topped up once per cycle in the simulation', () => {
        const result = new ForecastEngine().run({
            start: START,
            end: '2026-11-30',
            buckets: [bucket(1, 0, { rule: 'fixed', value: 150, savings: false, cycle: 'monthly' }), bucket(2, 0, { isDefault: true })],
            incomes: [income('2026-10-02', 1000), income('2026-10-10', 1000), income('2026-11-02', 1000)],
        }, []);
        expect(result.endBalances.get(1)!.toDecimalString()).toBe('300.00');
    });

    it('buying from a completing bucket closes it and steps up the bucket waiting for it', () => {
        const savings: EngineBucket = { ...bucket(1, 0, { rule: 'fixed', value: 100, cycle: 'monthly' }), stepUpValue: '300', stepUpAfterBucketId: 2 };
        const car: EngineBucket = { ...bucket(2, 0, { rule: 'fixed', value: 500, target: 1000, carry: 'overflow', overflow: 3 }), completesOnPurchase: true };
        const rest = bucket(3, 0, { rule: 'fixed', value: 50, isDefault: true });

        const result = new ForecastEngine().run({
            start: '2026-10-01', end: '2026-12-31', buckets: [savings, car, rest],
            incomes: [income('2026-10-02', 2000), income('2026-11-02', 2000), income('2026-12-02', 2000)],
        }, [{ itemId: 1, name: 'Car', price: Money.of(1000), bucketId: 2, notBefore: null, desiredBy: null, importance: 3, blocked: null }]);

        expect(result.lines[0].purchaseDate).toBe('2026-11-02');
        expect(result.endBalances.get(2)!.toDecimalString()).toBe('0.00');
        expect(result.endBalances.get(1)!.toDecimalString()).toBe('500.00');
    });
});

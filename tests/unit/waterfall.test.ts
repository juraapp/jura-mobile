import { describe, expect, it } from 'vitest';
import { distribute, type WaterfallBucket } from '../../src/server/planning/support/waterfall';
import { Money } from '../../src/server/support/money';
import type { FillRule } from '../../src/server/models';

// Port of tests/Unit/WaterfallTest.php
const bucket = (id: number, rule: FillRule | null, value: string | null = null, room: string | null = null): WaterfallBucket => ({
    id, rule, value, room: room === null ? null : Money.of(room),
});
const amounts = (allocations: Map<number, Money>) => Object.fromEntries([...allocations].map(([id, money]) => [id, money.toDecimalString()]));

describe('Waterfall', () => {
    it('fixed rules claim their amount in priority order', () => {
        const result = distribute(Money.of(1000), [bucket(1, 'fixed', '300'), bucket(2, 'fixed', '200')]);
        expect(amounts(result.allocations)).toEqual({ 1: '300.00', 2: '200.00' });
        expect(result.leftover.toDecimalString()).toBe('500.00');
    });

    it('percent rules take a share of the whole income, not of what is left', () => {
        const result = distribute(Money.of(1000), [bucket(1, 'percent', '50'), bucket(2, 'percent', '20')]);
        expect(amounts(result.allocations)).toEqual({ 1: '500.00', 2: '200.00' });
        expect(result.leftover.toDecimalString()).toBe('300.00');
    });

    it('earlier buckets get first claim when income runs out', () => {
        const result = distribute(Money.of(400), [bucket(1, 'fixed', '300'), bucket(2, 'fixed', '300'), bucket(3, 'fixed', '300')]);
        expect(amounts(result.allocations)).toEqual({ 1: '300.00', 2: '100.00' });
        expect(result.leftover.isZero()).toBe(true);
    });

    it('fill to target only tops up the missing room', () => {
        const result = distribute(Money.of(1000), [bucket(1, 'fill_to_target', null, '350')]);
        expect(amounts(result.allocations)).toEqual({ 1: '350.00' });
        expect(result.leftover.toDecimalString()).toBe('650.00');
    });

    it('fill to target with no room or no target gets nothing', () => {
        const result = distribute(Money.of(1000), [bucket(1, 'fill_to_target', null, '0'), bucket(2, 'fill_to_target', null, null)]);
        expect(amounts(result.allocations)).toEqual({});
        expect(result.leftover.toDecimalString()).toBe('1000.00');
    });

    it('room caps fixed and percent rules so goals stop at their target', () => {
        const result = distribute(Money.of(1000), [bucket(1, 'fixed', '400', '150'), bucket(2, 'percent', '50', '100')]);
        expect(amounts(result.allocations)).toEqual({ 1: '150.00', 2: '100.00' });
        expect(result.leftover.toDecimalString()).toBe('750.00');
    });

    it('buckets without a rule are skipped', () => {
        const result = distribute(Money.of(100), [bucket(1, null), bucket(2, 'fixed', '40')]);
        expect(amounts(result.allocations)).toEqual({ 2: '40.00' });
    });

    it('percentage cents that do not divide evenly stay in the leftover', () => {
        const result = distribute(Money.of('100.01'), [bucket(1, 'percent', '33.33')]);
        expect(amounts(result.allocations)).toEqual({ 1: '33.33' });
        expect(result.leftover.toDecimalString()).toBe('66.68');
    });

    it('overrides replace the rules and are capped by the income', () => {
        const result = distribute(Money.of(500), [bucket(1, 'percent', '100')], new Map([[2, Money.of(300)], [3, Money.of(400)]]));
        expect(amounts(result.allocations)).toEqual({ 2: '300.00', 3: '200.00' });
        expect(result.leftover.isZero()).toBe(true);
    });

    it('an income of zero or less allocates nothing', () => {
        const result = distribute(Money.zero(), [bucket(1, 'fixed', '50')]);
        expect(amounts(result.allocations)).toEqual({});
        expect(result.leftover.isZero()).toBe(true);
    });

    it('a fixed rule with a cycle only tops up what the cycle has not received yet', () => {
        const result = distribute(Money.of(1000), [
            { id: 1, rule: 'fixed', value: '150', room: null, received: Money.of(100) },
            { id: 2, rule: 'fixed', value: '150', room: null, received: Money.of(150) },
        ]);
        expect(amounts(result.allocations)).toEqual({ 1: '50.00' });
        expect(result.leftover.toDecimalString()).toBe('950.00');
    });

    it('share of what is left is taken after earlier buckets', () => {
        const result = distribute(Money.of(1000), [bucket(1, 'fixed', '200'), bucket(2, 'of_remaining', '50', '300'), bucket(3, 'of_remaining', '100')]);
        expect(amounts(result.allocations)).toEqual({ 1: '200.00', 2: '300.00', 3: '500.00' });
        expect(result.leftover.toDecimalString()).toBe('0.00');
    });
});

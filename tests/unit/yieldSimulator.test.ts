import { describe, expect, it } from 'vitest';
import { runYield } from '../../src/server/planning/support/yieldSimulator';
import { Money } from '../../src/server/support/money';

// Port of tests/Unit/YieldSimulatorTest.php
describe('YieldSimulator', () => {
    it('daily compounding grows the balance by the daily rate', () => {
        const months = runYield(Money.of(1000000), '9.3', 'daily', '2026-11-01', '2026-11-30');
        const expected = 1000000 * ((1 + 0.093 / 365) ** 30) - 1000000;
        expect(Math.abs(months.get('2026-11')!.interest.toFloat() - expected)).toBeLessThanOrEqual(1);
        expect(Math.abs(months.get('2026-11')!.closing.toFloat() - (1000000 + expected))).toBeLessThanOrEqual(1);
    });

    it('monthly compounding adds interest only at month end', () => {
        const months = runYield(Money.of(1000000), '12', 'monthly', '2026-11-01', '2026-12-31');
        expect(Math.abs(months.get('2026-11')!.interest.toFloat() - 1000000 * 0.12 / 365 * 30)).toBeLessThanOrEqual(1);
        expect(months.get('2026-12')!.interest.toFloat()).toBeGreaterThan(1000000 * 0.12 / 365 * 31);
    });

    it('money moving in starts earning from its date', () => {
        const months = runYield(Money.zero(), '36.5', 'daily', '2026-11-01', '2026-11-30', new Map([['2026-11-21', Money.of(1000000)]]));
        expect(Math.abs(months.get('2026-11')!.interest.toFloat() - (1000000 * 1.001 ** 10 - 1000000))).toBeLessThanOrEqual(1);
    });
});

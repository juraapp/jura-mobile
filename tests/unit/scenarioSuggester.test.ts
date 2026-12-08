import { describe, expect, it } from 'vitest';
import { ForecastEngine, ScenarioSuggester, type EngineInput, type EngineLine } from '../../src/server/planning/support/forecast';
import { Money } from '../../src/server/support/money';

// Port of tests/Unit/ScenarioSuggesterTest.php
function input(balance: number, fixed: string | null, incomes: [string, number][]): EngineInput {
    return {
        start: '2026-10-01',
        end: '2027-03-31',
        buckets: [{
            id: 1, rule: fixed !== null ? 'fixed' : null, value: fixed, target: null, isSavings: true, balance: Money.of(balance),
            allowedAccountIds: null, cycle: null, carryOver: 'carry', overflowBucketId: null, isDefault: true,
        }],
        incomes: incomes.map(([date, amount]) => ({ date, amount: Money.of(amount), accountId: null })),
    };
}

const item = (id: number, price: number, importance: number, desiredBy: string | null = null): EngineLine => ({
    itemId: id, name: `Item ${id}`, price: Money.of(price), bucketId: 1, notBefore: null, desiredBy, importance,
});

describe('ScenarioSuggester', () => {
    it('the best ordering minimises importance weighted waiting', () => {
        const suggestions = new ScenarioSuggester().suggest(input(0, '500', [['2026-10-11', 500], ['2026-11-10', 500]]), [item(1, 500, 1), item(2, 500, 5)]);
        expect(suggestions[0].strategy).toBe('best');
        expect(suggestions[0].order).toEqual([2, 1]);
    });

    it('a cheap item that is affordable now can beat the more important one', () => {
        const suggestions = new ScenarioSuggester().suggest(input(100, '900', [['2026-10-31', 900]]), [item(2, 900, 4), item(1, 100, 3)]);
        expect(suggestions[0].order).toEqual([1, 2]);
        const importanceFirst = suggestions.find((suggestion) => suggestion.strategy === 'importance');
        expect(importanceFirst).toBeDefined();
        expect(importanceFirst!.order).toEqual([2, 1]);
        expect(importanceFirst!.score).toBeGreaterThan(suggestions[0].score);
    });

    it('an item that can never be afforded is ordered last so it does not block the rest', () => {
        const suggestions = new ScenarioSuggester().suggest(input(1000, null, []), [item(1, 99999, 5), item(2, 100, 1)]);
        expect(suggestions[0].order).toEqual([2, 1]);
        expect(suggestions[0].result.lines[0].purchaseDate).not.toBeNull();
    });

    it('suggestions are distinct orderings and respect the limit', () => {
        const suggestions = new ScenarioSuggester().suggest(
            input(0, '300', [['2026-10-20', 1000], ['2026-12-20', 1000], ['2027-02-20', 1000]]),
            [item(1, 700, 2, '2026-12-31'), item(2, 300, 5), item(3, 500, 3, '2026-11-15')],
            3,
        );
        const orders = suggestions.map((suggestion) => suggestion.order.join(','));
        expect(suggestions.length).toBeLessThanOrEqual(3);
        expect(new Set(orders).size).toBe(orders.length);
        const scores = suggestions.map((suggestion) => suggestion.score);
        expect(scores[0]).toBe(Math.min(...scores));
    });

    it('many items still return a best effort suggestion', () => {
        const items = Array.from({ length: 8 }, (_, i) => item(i + 1, 100 * (i + 1), ((i + 1) % 5) + 1));
        const suggestions = new ScenarioSuggester().suggest(input(0, '200', [['2026-10-20', 1000], ['2026-12-20', 1000]]), items);
        expect(suggestions.length).toBeGreaterThan(0);
        expect([...suggestions[0].order].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    });

    it('scoring penalises unbought items more than any delay', () => {
        const data = input(0, '500', [['2026-10-11', 1000]]);
        const suggester = new ScenarioSuggester();
        const engine = new ForecastEngine();
        expect(suggester.score(data, engine.run(data, [item(1, 5000, 3)]))).toBeGreaterThan(suggester.score(data, engine.run(data, [item(1, 500, 3)])));
    });

    it('an empty selection has no suggestions', () => {
        expect(new ScenarioSuggester().suggest(input(0, null, []), [])).toEqual([]);
    });
});

import * as D from '../../support/date';
import { Money } from '../../support/money';
import type { CarryOverPolicy, CyclePeriodType, FillRule } from '../../models';
import { CyclePeriod } from './cyclePeriod';
import { distribute, type WaterfallBucket } from './waterfall';

/**
 * The planner's pure maths (Planning/Support/Forecast): ForecastEngine replays future incomes
 * through the priority waterfall, applies end-of-cycle carry-over and buys scenario items strictly
 * in order at the earliest date their bucket can pay; ScenarioSuggester scores orderings.
 */

export interface EngineBucket {
    id: number;
    rule: FillRule | null;
    value: string | null;
    target: Money | null;
    isSavings: boolean;
    balance: Money;
    allowedAccountIds: number[] | null;
    cycle: CyclePeriodType | null;
    carryOver: CarryOverPolicy;
    overflowBucketId: number | null;
    isDefault: boolean;
    cycleEvery?: number;
    cycleAnchor?: string | null;
    receivedThisCycle?: Money | null;
    stepUpValue?: string | null;
    stepUpAfterBucketId?: number | null;
    completesOnPurchase?: boolean;
    completedOn?: string | null;
}

export interface EngineIncome {
    date: string;
    amount: Money;
    accountId: number | null;
}

export interface EngineInput {
    start: string;
    end: string;
    buckets: EngineBucket[];
    incomes: EngineIncome[];
}

export interface EngineLine {
    itemId: number;
    name: string;
    price: Money;
    bucketId: number | null;
    notBefore: string | null;
    desiredBy: string | null;
    importance: number;
    blocked?: string | null;
}

export interface LineResult {
    itemId: number;
    name: string;
    price: Money;
    purchaseDate: string | null;
    delayDays: number | null;
    shortfall: Money;
    blocked: string | null;
    late: boolean;
    importance: number;
}

export interface EngineResult {
    lines: LineResult[];
    endBalances: Map<number, Money>;
}

export function cyclePeriodOf(bucket: EngineBucket): CyclePeriod | null {
    return bucket.cycle === null ? null : new CyclePeriod(bucket.cycle, bucket.cycleEvery ?? 1, bucket.cycleAnchor ?? null);
}

function acceptsAccount(bucket: EngineBucket, accountId: number | null): boolean {
    return !bucket.allowedAccountIds?.length || (accountId !== null && bucket.allowedAccountIds.includes(accountId));
}

/** How much more a bucket can take given its balance (null = no limit); mirrors the real allocator. */
function room(bucket: EngineBucket, currentBalance: Money): Money | null {
    if (bucket.target === null) return null;
    if (bucket.rule !== 'fill_to_target' && !bucket.isSavings) return null;
    const missing = bucket.target.subtract(currentBalance);

    return missing.isPositive() ? missing : Money.zero();
}

function defaultBucket(input: EngineInput): EngineBucket | null {
    return input.buckets.find((bucket) => bucket.isDefault) ?? null;
}

type EngineEvent =
    | { date: string; order: 0; type: 'income'; income: EngineIncome }
    | { date: string; order: 1; type: 'cycle'; bucketId: number }
    | { date: string; order: 2; type: 'check' };

interface PurchaseState {
    next: number;
    lastPurchase: string;
    results: Map<number, LineResult>;
}

export class ForecastEngine {
    private received = new Map<number, Map<string, Money>>();
    private completed = new Map<number, string>();
    private reached = new Map<number, string>();

    run(input: EngineInput, lines: EngineLine[]): EngineResult {
        const buckets = new Map<number, EngineBucket>();
        const balances = new Map<number, Money>();
        this.received = new Map();
        this.completed = new Map();
        this.reached = new Map();

        for (const bucket of input.buckets) {
            const period = cyclePeriodOf(bucket);
            if (period !== null) {
                this.received.set(bucket.id, new Map([[period.startOf(input.start), bucket.receivedThisCycle ?? Money.zero()]]));
            }
            buckets.set(bucket.id, bucket);
            balances.set(bucket.id, bucket.balance);
            if (bucket.completedOn) this.completed.set(bucket.id, bucket.completedOn);
        }

        const state: PurchaseState = { next: 0, lastPurchase: input.start, results: new Map() };

        this.noteReached(input, balances, input.start);
        this.buy(input, lines, balances, state, input.start);

        for (const event of this.events(input, lines)) {
            if (event.type === 'income') this.applyIncome(input, buckets, balances, event.income);
            else if (event.type === 'cycle') this.closeCycle(input, buckets.get(event.bucketId) as EngineBucket, balances);

            this.noteReached(input, balances, event.date);
            this.buy(input, lines, balances, state, event.date);
            this.noteReached(input, balances, event.date);
        }

        while (state.next < lines.length) {
            this.recordUnbought(input, lines[state.next], balances, state);
            state.next++;
        }

        const results = [...state.results.entries()].sort(([a], [b]) => a - b).map(([, result]) => result);

        return { lines: results, endBalances: balances };
    }

    private events(input: EngineInput, lines: EngineLine[]): EngineEvent[] {
        const events: EngineEvent[] = [];

        for (const income of input.incomes) {
            const date = income.date < input.start ? input.start : income.date;
            if (date <= input.end) events.push({ date, order: 0, type: 'income', income });
        }

        for (const bucket of input.buckets) {
            if (bucket.cycle === null || bucket.carryOver === 'carry') continue;

            const period = new CyclePeriod(bucket.cycle, bucket.cycleEvery ?? 1, bucket.cycleAnchor ?? null);
            let cursor = period.endOf(input.start);
            while (cursor <= input.end) {
                events.push({ date: cursor, order: 1, type: 'cycle', bucketId: bucket.id });
                cursor = period.endOf(D.addDays(cursor, 1));
            }
        }

        for (const line of lines) {
            if (line.notBefore !== null && line.notBefore > input.start && line.notBefore <= input.end) {
                events.push({ date: line.notBefore, order: 2, type: 'check' });
            }
        }

        return events.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.order - b.order));
    }

    private applyIncome(input: EngineInput, buckets: Map<number, EngineBucket>, balances: Map<number, Money>, income: EngineIncome): void {
        let anyRule = false;
        for (const bucket of buckets.values()) anyRule = anyRule || bucket.rule !== null;
        if (!anyRule) return;

        const inputs: WaterfallBucket[] = [];
        for (const bucket of input.buckets) {
            if (acceptsAccount(bucket, income.accountId) && !this.isCompleted(bucket.id, income.date)) {
                inputs.push({
                    id: bucket.id,
                    rule: bucket.rule,
                    value: this.valueOn(bucket, income.date),
                    room: room(bucket, balances.get(bucket.id) as Money),
                    received: this.receivedOn(bucket, income.date),
                });
            }
        }

        const result = distribute(income.amount, inputs);

        for (const [bucketId, amount] of result.allocations) {
            balances.set(bucketId, (balances.get(bucketId) as Money).add(amount));

            const received = this.received.get(bucketId);
            if (received) {
                const key = (cyclePeriodOf(buckets.get(bucketId) as EngineBucket) as CyclePeriod).startOf(income.date);
                received.set(key, (received.get(key) ?? Money.zero()).add(amount));
            }
        }

        const fallback = defaultBucket(input);
        if (result.leftover.isPositive() && fallback !== null && acceptsAccount(fallback, income.accountId)) {
            balances.set(fallback.id, (balances.get(fallback.id) as Money).add(result.leftover));
        }
    }

    private isCompleted(bucketId: number, date: string): boolean {
        const completedOn = this.completed.get(bucketId);

        return completedOn !== undefined && completedOn <= date;
    }

    /** The step-up value once the bucket it waits for has held its target, counted from the start of the cycle. */
    private valueOn(bucket: EngineBucket, date: string): string | null {
        const after = bucket.stepUpAfterBucketId ?? null;
        if (!bucket.stepUpValue || after === null || !this.reached.has(after)) return bucket.value;

        const period = cyclePeriodOf(bucket);
        const cutoff = period !== null ? D.subDays(period.startOf(date), 1) : date;

        return (this.reached.get(after) as string) <= cutoff ? bucket.stepUpValue : bucket.value;
    }

    private noteReached(input: EngineInput, balances: Map<number, Money>, date: string): void {
        for (const bucket of input.buckets) {
            if (!this.reached.has(bucket.id) && bucket.target !== null && !(balances.get(bucket.id) as Money).lessThan(bucket.target)) {
                this.reached.set(bucket.id, date);
            }
        }
    }

    /** A "completes on purchase" bucket closes when something is bought from it. */
    private completeIfDone(input: EngineInput, bucketId: number, balances: Map<number, Money>, date: string): void {
        for (const bucket of input.buckets) {
            if (bucket.id !== bucketId || !bucket.completesOnPurchase || this.completed.has(bucketId)) continue;

            this.completed.set(bucketId, date);
            if (!this.reached.has(bucketId)) this.reached.set(bucketId, date);
            this.closeCycle(input, bucket, balances);
        }
    }

    private receivedOn(bucket: EngineBucket, date: string): Money | null {
        const received = this.received.get(bucket.id);
        if (!received) return null;
        const key = (cyclePeriodOf(bucket) as CyclePeriod).startOf(date);

        return received.get(key) ?? Money.zero();
    }

    private closeCycle(input: EngineInput, bucket: EngineBucket, balances: Map<number, Money>): void {
        const leftover = balances.get(bucket.id) as Money;
        if (!leftover.isPositive()) return;

        const target = bucket.carryOver === 'overflow' && bucket.overflowBucketId !== null
            ? bucket.overflowBucketId
            : defaultBucket(input)?.id ?? null;

        if (target === null || target === bucket.id || !balances.has(target)) return;

        balances.set(bucket.id, (balances.get(bucket.id) as Money).subtract(leftover));
        balances.set(target, (balances.get(target) as Money).add(leftover));
    }

    private buy(input: EngineInput, lines: EngineLine[], balances: Map<number, Money>, state: PurchaseState, date: string): void {
        while (state.next < lines.length) {
            const line = lines[state.next];

            if (line.blocked) {
                this.recordUnbought(input, line, balances, state);
                state.next++;
                continue;
            }

            let earliest = state.lastPurchase;
            if (line.notBefore !== null && line.notBefore > earliest) earliest = line.notBefore;

            const bucketId = line.bucketId ?? defaultBucket(input)?.id ?? null;
            if (date < earliest || bucketId === null || !balances.has(bucketId) || (balances.get(bucketId) as Money).lessThan(line.price)) {
                return;
            }

            balances.set(bucketId, (balances.get(bucketId) as Money).subtract(line.price));
            this.completeIfDone(input, bucketId, balances, date);
            state.lastPurchase = date;
            state.results.set(state.next, {
                itemId: line.itemId,
                name: line.name,
                price: line.price,
                purchaseDate: date,
                delayDays: Math.round(D.diffInDays(input.start, date)),
                shortfall: Money.zero(),
                blocked: null,
                late: line.desiredBy !== null && date > line.desiredBy,
                importance: line.importance,
            });
            state.next++;
        }
    }

    private recordUnbought(input: EngineInput, line: EngineLine, balances: Map<number, Money>, state: PurchaseState): void {
        const bucketId = line.bucketId ?? defaultBucket(input)?.id ?? null;
        const available = bucketId !== null && balances.has(bucketId) ? (balances.get(bucketId) as Money) : Money.zero();
        const missing = line.price.subtract(available);
        const blocked = line.blocked ?? null;

        state.results.set(state.next, {
            itemId: line.itemId,
            name: line.name,
            price: line.price,
            purchaseDate: null,
            delayDays: null,
            shortfall: blocked !== null || missing.isPositive() ? (blocked !== null ? line.price : missing) : Money.zero(),
            blocked,
            late: false,
            importance: line.importance,
        });
    }
}

export interface Suggestion {
    strategy: string;
    order: number[];
    result: EngineResult;
    score: number;
}

const EXHAUSTIVE_LIMIT = 6;
const UNBOUGHT_PENALTY_DAYS = 180;
const LATE_WEIGHT = 0.5;
const INT_MAX = Number.MAX_SAFE_INTEGER;

type Compare = (a: EngineLine, b: EngineLine) => number;

/** PHP's [a, b] <=> [c, d]. */
function spaceship(left: number[], right: number[]): number {
    for (let i = 0; i < left.length; i++) {
        if (left[i] < right[i]) return -1;
        if (left[i] > right[i]) return 1;
    }

    return 0;
}

export class ScenarioSuggester {
    constructor(private readonly engine = new ForecastEngine()) {}

    suggest(input: EngineInput, items: EngineLine[], limit = 4): Suggestion[] {
        if (!items.length) return [];

        const heuristics = this.heuristics(input, items);
        const best = items.length <= EXHAUSTIVE_LIMIT
            ? this.exhaustive(input, items, heuristics.get('importance') as number[])
            : this.localSearch(input, items, heuristics);

        const candidates = new Map<string, number[]>([['best', best], ...heuristics]);
        const suggestions: Suggestion[] = [];
        const seen = new Set<string>();

        for (const [strategy, order] of candidates) {
            const key = order.join(',');
            if (seen.has(key)) continue;
            seen.add(key);

            const result = this.engine.run(input, this.linesFor(items, order));
            suggestions.push({ strategy, order, result, score: this.score(input, result) });
        }

        const first = suggestions.shift() as Suggestion;
        suggestions.sort((a, b) => a.score - b.score);

        return [first, ...suggestions].slice(0, limit);
    }

    score(input: EngineInput, result: EngineResult): number {
        const horizonDays = Math.round(D.diffInDays(input.start, input.end));
        let score = 0;

        for (const line of result.lines) {
            if (line.purchaseDate === null) {
                score += line.importance * (horizonDays + UNBOUGHT_PENALTY_DAYS);
                continue;
            }
            score += line.importance * (line.delayDays as number);
        }

        let penalty = 0;
        for (const line of result.lines) if (line.late) penalty += line.importance * LATE_WEIGHT * 30;

        return score + penalty;
    }

    private heuristics(input: EngineInput, items: EngineLine[]): Map<string, number[]> {
        const standalone = new Map<number, number>();
        for (const item of items) {
            const line = this.engine.run(input, [item]).lines[0];
            standalone.set(item.itemId, line.purchaseDate ? D.toUtc(line.purchaseDate).getTime() : INT_MAX);
        }

        const sort = (compare: Compare): number[] => [...items]
            .sort((a, b) => compare(a, b) || a.itemId - b.itemId)
            .map((line) => line.itemId);
        const time = (value: string | null) => (value ? D.toUtc(value).getTime() : INT_MAX);

        return new Map([
            ['importance', sort((a, b) => spaceship([b.importance, a.price.toFloat()], [a.importance, b.price.toFloat()]))],
            ['cheapest', sort((a, b) => spaceship([a.price.toFloat(), b.importance], [b.price.toFloat(), a.importance]))],
            ['deadline', sort((a, b) => spaceship([time(a.desiredBy), b.importance], [time(b.desiredBy), a.importance]))],
            ['affordable', sort((a, b) => spaceship([standalone.get(a.itemId) as number, b.importance], [standalone.get(b.itemId) as number, a.importance]))],
        ]);
    }

    private exhaustive(input: EngineInput, items: EngineLine[], start: number[]): number[] {
        let best = start;
        let bestScore = this.scoreOrder(input, items, start);

        for (const order of permutations(start)) {
            const score = this.scoreOrder(input, items, order);
            if (score < bestScore - 1e-9) {
                best = order;
                bestScore = score;
            }
        }

        return best;
    }

    private localSearch(input: EngineInput, items: EngineLine[], heuristics: Map<string, number[]>): number[] {
        let best: number[] = [];
        let bestScore = Infinity;
        for (const order of heuristics.values()) {
            const score = this.scoreOrder(input, items, order);
            if (score < bestScore) {
                best = order;
                bestScore = score;
            }
        }

        for (let pass = 0; pass < 50; pass++) {
            let improved = false;
            for (let i = 0; i < best.length - 1; i++) {
                const candidate = [...best];
                [candidate[i], candidate[i + 1]] = [candidate[i + 1], candidate[i]];
                const score = this.scoreOrder(input, items, candidate);
                if (score < bestScore - 1e-9) {
                    best = candidate;
                    bestScore = score;
                    improved = true;
                }
            }
            if (!improved) break;
        }

        return best;
    }

    private scoreOrder(input: EngineInput, items: EngineLine[], order: number[]): number {
        return this.score(input, this.engine.run(input, this.linesFor(items, order)));
    }

    private linesFor(items: EngineLine[], order: number[]): EngineLine[] {
        const byId = new Map(items.map((item) => [item.itemId, item]));

        return order.map((id) => byId.get(id) as EngineLine);
    }
}

function* permutations(items: number[]): Generator<number[]> {
    if (items.length <= 1) {
        yield items;

        return;
    }

    for (let index = 0; index < items.length; index++) {
        const rest = [...items.slice(0, index), ...items.slice(index + 1)];
        for (const permutation of permutations(rest)) yield [items[index], ...permutation];
    }
}

import { Money } from '../../support/money';
import type { FillRule } from '../../models';

/** A bucket as the waterfall sees it: its rule and how much more it can take. */
export interface WaterfallBucket {
    id: number;
    rule: FillRule | null;
    value: string | null;
    /** How much it can still receive before reaching its target (null = no limit). */
    room: Money | null;
    /** Income already received in its current cycle; a fixed rule then tops up instead of repeating. */
    received?: Money | null;
}

export interface WaterfallResult {
    allocations: Map<number, Money>;
    leftover: Money;
}

/**
 * Splits one income across buckets in priority order: each takes what its rule asks for,
 * limited by its room and by what is still unclaimed. Explicit overrides replace the rules.
 */
export function distribute(income: Money, buckets: WaterfallBucket[], overrides: Map<number, Money> = new Map()): WaterfallResult {
    if (!income.isPositive()) return { allocations: new Map(), leftover: Money.zero() };

    let remaining = income;
    const allocations = new Map<number, Money>();

    if (overrides.size > 0) {
        for (const [bucketId, amount] of overrides) {
            const granted = Money.min(amount, remaining);
            if (granted.isPositive()) {
                allocations.set(bucketId, granted);
                remaining = remaining.subtract(granted);
            }
        }

        return { allocations, leftover: remaining };
    }

    for (const bucket of buckets) {
        if (bucket.rule === null) continue;

        let wanted: Money;
        switch (bucket.rule) {
            case 'fixed':
                wanted = fixedAmount(bucket);
                break;
            case 'percent':
                wanted = income.multiply(bucket.value ?? 0).divide(100);
                break;
            case 'of_remaining':
                wanted = remaining.multiply(bucket.value ?? 0).divide(100);
                break;
            default:
                wanted = bucket.room ?? Money.zero();
        }

        if (bucket.room !== null) wanted = Money.min(wanted, bucket.room);

        const granted = Money.min(wanted, remaining);
        if (granted.isPositive()) {
            allocations.set(bucket.id, granted);
            remaining = remaining.subtract(granted);
        }
    }

    return { allocations, leftover: remaining };
}

function fixedAmount(bucket: WaterfallBucket): Money {
    const amount = Money.of(bucket.value ?? 0);
    if (bucket.received === null || bucket.received === undefined) return amount;

    const missing = amount.subtract(bucket.received);

    return missing.isPositive() ? missing : Money.zero();
}

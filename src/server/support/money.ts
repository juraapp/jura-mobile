import { bcdiv, bcmul, format, parse } from './bc';

/**
 * Immutable money value (Jura's Shared\Support\Money): a fixed two-decimal amount, never a float.
 * Internally an exact count of cents; every operation truncates like bcmath does.
 */
export class Money {
    private constructor(readonly cents: bigint) {}

    static of(amount: string | number | bigint | Money | null | undefined): Money {
        if (amount instanceof Money) return amount;
        if (amount === null || amount === undefined || amount === '') return Money.zero();
        const scaled = parse(typeof amount === 'bigint' ? amount.toString() : amount);
        const cents = scaled.scale >= 2
            ? scaled.value / 10n ** BigInt(scaled.scale - 2)
            : scaled.value * 10n ** BigInt(2 - scaled.scale);

        return new Money(cents);
    }

    static fromCents(cents: number | bigint | null | undefined): Money {
        return new Money(BigInt(cents ?? 0));
    }

    static zero(): Money {
        return new Money(0n);
    }

    add(other: Money): Money {
        return new Money(this.cents + other.cents);
    }

    subtract(other: Money): Money {
        return new Money(this.cents - other.cents);
    }

    multiply(factor: string | number): Money {
        return Money.of(bcmul(this.toDecimalString(), factor, 2));
    }

    divide(divisor: string | number): Money {
        if (parse(divisor).value === 0n) throw new Error('Cannot divide an amount by zero.');

        return Money.of(bcdiv(this.toDecimalString(), divisor, 2));
    }

    isNegative(): boolean {
        return this.cents < 0n;
    }

    isPositive(): boolean {
        return this.cents > 0n;
    }

    isZero(): boolean {
        return this.cents === 0n;
    }

    abs(): Money {
        return this.isNegative() ? this.negate() : this;
    }

    negate(): Money {
        return new Money(-this.cents);
    }

    greaterThan(other: Money): boolean {
        return this.cents > other.cents;
    }

    lessThan(other: Money): boolean {
        return this.cents < other.cents;
    }

    equals(other: Money): boolean {
        return this.cents === other.cents;
    }

    /** Percentage this amount is of `whole` (0 when whole is zero), like bcmath with scale 6 then 2. */
    percentageOf(whole: Money): number {
        if (whole.isZero()) return 0;

        return Number(bcmul(bcdiv(this.toDecimalString(), whole.toDecimalString(), 6), '100', 2));
    }

    toFloat(): number {
        return Number(this.toDecimalString());
    }

    toDecimalString(): string {
        return format(this.cents, 2);
    }

    /** Cents as a JS number, for storage in an INTEGER column. */
    toCents(): number {
        return Number(this.cents);
    }

    toString(): string {
        return this.toDecimalString();
    }

    static min(a: Money, b: Money): Money {
        return a.lessThan(b) ? a : b;
    }

    static sum(values: Iterable<Money>): Money {
        let total = Money.zero();
        for (const value of values) total = total.add(value);

        return total;
    }
}

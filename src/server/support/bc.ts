/**
 * Arbitrary-precision decimal arithmetic on strings, with PHP bcmath semantics:
 * results are truncated (not rounded) toward zero at the requested scale.
 * Jura's server does all money maths with bcmath; this keeps the numbers identical.
 */

type Scaled = { value: bigint; scale: number };

const TEN = 10n;

function pow10(n: number): bigint {
    return TEN ** BigInt(n);
}

/** Parses "-12.345", "12", ".5", 12.5 or "1e-7" into an exact scaled integer. */
export function parse(input: string | number | bigint): Scaled {
    if (typeof input === 'bigint') return { value: input, scale: 0 };

    let text = typeof input === 'number' ? numberToString(input) : String(input).trim();
    if (/e/i.test(text)) text = numberToString(Number(text));
    if (text === '' || text === '-' || text === '+') text = '0';

    const match = /^([+-])?(\d*)(?:\.(\d*))?$/.exec(text);
    if (!match) throw new Error(`Not a number: "${input}"`);

    const [, sign, whole = '', fraction = ''] = match;
    const digits = (whole || '0') + fraction;
    let value = BigInt(digits);
    if (sign === '-') value = -value;

    return { value, scale: fraction.length };
}

function numberToString(value: number): string {
    if (!Number.isFinite(value)) throw new Error(`Not a finite number: ${value}`);
    const plain = String(value);
    if (!/e/i.test(plain)) return plain;

    return value.toFixed(20).replace(/\.?0+$/, '');
}

function rescale(number: Scaled, scale: number): bigint {
    if (scale === number.scale) return number.value;
    if (scale > number.scale) return number.value * pow10(scale - number.scale);

    return number.value / pow10(number.scale - scale); // BigInt division truncates toward zero
}

export function format(value: bigint, scale: number): string {
    const negative = value < 0n;
    let digits = (negative ? -value : value).toString();

    if (scale === 0) return (negative && digits !== '0' ? '-' : '') + digits;

    digits = digits.padStart(scale + 1, '0');
    const whole = digits.slice(0, -scale);
    const fraction = digits.slice(-scale);
    const isZero = /^0*$/.test(whole + fraction);

    return (negative && !isZero ? '-' : '') + whole + '.' + fraction;
}

export function bcadd(a: string | number, b: string | number, scale = 0): string {
    const x = parse(a);
    const y = parse(b);
    const common = Math.max(x.scale, y.scale);
    const sum = rescale(x, common) + rescale(y, common);

    return format(rescale({ value: sum, scale: common }, scale), scale);
}

export function bcsub(a: string | number, b: string | number, scale = 0): string {
    const y = parse(b);

    return bcadd(a, format(-y.value, y.scale), scale);
}

export function bcmul(a: string | number, b: string | number, scale = 0): string {
    const x = parse(a);
    const y = parse(b);
    const product = { value: x.value * y.value, scale: x.scale + y.scale };

    return format(rescale(product, scale), scale);
}

export function bcdiv(a: string | number, b: string | number, scale = 0): string {
    const x = parse(a);
    const y = parse(b);
    if (y.value === 0n) throw new Error('Division by zero');

    // a / b = (X / 10^sx) / (Y / 10^sy) = X * 10^sy / (Y * 10^sx); scaled by 10^scale.
    const numerator = x.value * pow10(y.scale + scale);
    const denominator = y.value * pow10(x.scale);

    return format(numerator / denominator, scale);
}

export function bccomp(a: string | number, b: string | number, scale = 0): number {
    const x = rescale(parse(a), scale);
    const y = rescale(parse(b), scale);

    return x === y ? 0 : x < y ? -1 : 1;
}

/**
 * Calendar-date helpers on plain "Y-m-d" strings (what Carbon dates are in Jura's server).
 * All arithmetic is done in UTC so there are no daylight-saving surprises.
 */

export type Ymd = string;

const DAY_MS = 86_400_000;

let currentTimezone = 'America/Bogota';
let frozenNow: Date | null = null;

export function setTimezone(timezone: string | null | undefined): void {
    if (timezone) currentTimezone = timezone;
}

export function getTimezone(): string {
    return currentTimezone;
}

/** Freezes "now" (tests), or unfreezes with null. */
export function setNow(value: Date | string | null): void {
    frozenNow = value === null ? null : new Date(value);
}

export function nowInstant(): Date {
    return frozenNow ? new Date(frozenNow) : new Date();
}

function partsInZone(instant: Date, timezone: string) {
    try {
        const parts = new Intl.DateTimeFormat('en-CA', {
            timeZone: timezone,
            year: 'numeric', month: '2-digit', day: '2-digit',
            hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
        }).formatToParts(instant);
        const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '00';

        return { date: `${get('year')}-${get('month')}-${get('day')}`, time: `${get('hour')}:${get('minute')}:${get('second')}` };
    } catch {
        const iso = instant.toISOString();

        return { date: iso.slice(0, 10), time: iso.slice(11, 19) };
    }
}

/** Today's date where the user is. */
export function today(): Ymd {
    return partsInZone(nowInstant(), currentTimezone).date;
}

/** The current wall-clock time where the user is, "H:i:s". */
export function nowTime(): string {
    return partsInZone(nowInstant(), currentTimezone).time;
}

/** A UTC timestamp for created_at/updated_at columns: "Y-m-d H:i:s". */
export function timestamp(): string {
    return nowInstant().toISOString().slice(0, 19).replace('T', ' ');
}

export function toUtc(value: Ymd): Date {
    const [y, m, d] = value.slice(0, 10).split('-').map(Number);

    return new Date(Date.UTC(y, m - 1, d));
}

export function fromUtc(date: Date): Ymd {
    return date.toISOString().slice(0, 10);
}

export function make(year: number, month: number, day: number): Ymd {
    return fromUtc(new Date(Date.UTC(year, month - 1, day)));
}

export function year(value: Ymd): number {
    return Number(value.slice(0, 4));
}

export function month(value: Ymd): number {
    return Number(value.slice(5, 7));
}

export function day(value: Ymd): number {
    return Number(value.slice(8, 10));
}

/** 0 = Sunday ... 6 = Saturday. */
export function dayOfWeek(value: Ymd): number {
    return toUtc(value).getUTCDay();
}

export function daysInMonth(yearOrDate: number | Ymd, monthNumber?: number): number {
    const y = typeof yearOrDate === 'string' ? year(yearOrDate) : yearOrDate;
    const m = typeof yearOrDate === 'string' ? month(yearOrDate) : (monthNumber as number);

    return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function addDays(value: Ymd, days: number): Ymd {
    return fromUtc(new Date(toUtc(value).getTime() + days * DAY_MS));
}

export function subDays(value: Ymd, days: number): Ymd {
    return addDays(value, -days);
}

/** Carbon addMonthsNoOverflow: the day clamps to the end of a shorter month. */
export function addMonthsNoOverflow(value: Ymd, months: number): Ymd {
    const total = year(value) * 12 + (month(value) - 1) + months;
    const y = Math.floor(total / 12);
    const m = total - y * 12 + 1;

    return make(y, m, Math.min(day(value), daysInMonth(y, m)));
}

export function subMonthsNoOverflow(value: Ymd, months: number): Ymd {
    return addMonthsNoOverflow(value, -months);
}

/** Carbon addMonths: a day past the end of the month overflows into the next one. */
export function addMonths(value: Ymd, months: number): Ymd {
    const total = year(value) * 12 + (month(value) - 1) + months;
    const y = Math.floor(total / 12);
    const m = total - y * 12 + 1;

    return make(y, m, day(value));
}

export function subMonths(value: Ymd, months: number): Ymd {
    return addMonths(value, -months);
}

export function addYearsNoOverflow(value: Ymd, years: number): Ymd {
    return addMonthsNoOverflow(value, years * 12);
}

export function addWeeks(value: Ymd, weeks: number): Ymd {
    return addDays(value, weeks * 7);
}

export function startOfMonth(value: Ymd): Ymd {
    return value.slice(0, 8) + '01';
}

export function endOfMonth(value: Ymd): Ymd {
    return make(year(value), month(value), daysInMonth(value));
}

export function startOfYear(value: Ymd): Ymd {
    return value.slice(0, 4) + '-01-01';
}

/** Whole days from a to b (negative when b is earlier). */
export function diffInDays(a: Ymd, b: Ymd): number {
    return Math.round((toUtc(b).getTime() - toUtc(a).getTime()) / DAY_MS);
}

export function min(a: Ymd, b: Ymd): Ymd {
    return a <= b ? a : b;
}

export function max(a: Ymd, b: Ymd): Ymd {
    return a >= b ? a : b;
}

/**
 * Carbon's floatDiffInMonths: whole months between the dates plus the fraction of the
 * month that is left. Signed when `absolute` is false.
 */
export function floatDiffInMonths(from: Ymd, to: Ymd, absolute = true): number {
    let start = from;
    let end = to;
    let sign = 1;
    if (end < start) {
        [start, end] = [end, start];
        sign = -1;
    }

    let whole = (year(end) - year(start)) * 12 + (month(end) - month(start));
    if (addMonthsNoOverflow(start, whole) > end) whole--;
    const anchor = addMonthsNoOverflow(start, whole);
    const next = addMonthsNoOverflow(start, whole + 1);
    const span = diffInDays(anchor, next) || 1;
    const result = whole + diffInDays(anchor, end) / span;

    return absolute ? result : sign * result;
}

/** "Y-m-d" if the text is a real calendar date (also accepts a leading date in a datetime). */
export function parseDate(input: unknown): Ymd | null {
    if (input === null || input === undefined) return null;
    const text = String(input).trim();
    const match = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s].*)?$/.exec(text);
    if (match) {
        const [, y, m, d] = match.map(Number);
        if (m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m)) return null;

        return make(y, m, d);
    }

    const slash = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
    if (slash) {
        const [, m, d, y] = slash.map(Number); // PHP's strtotime reads n/j/Y as month/day/year
        if (m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m)) return null;

        return make(y, m, d);
    }

    const relative = text.toLowerCase();
    if (relative === 'today' || relative === 'now') return today();
    if (relative === 'tomorrow') return addDays(today(), 1);
    if (relative === 'yesterday') return addDays(today(), -1);

    return null;
}

export function isValidDate(input: unknown): boolean {
    return parseDate(input) !== null;
}

/** Month names in the user's language, like Carbon's translatedFormat. */
export function monthName(value: Ymd, locale: string, style: 'long' | 'short' = 'long'): string {
    const name = new Intl.DateTimeFormat(locale, { month: style, timeZone: 'UTC' }).format(toUtc(value));

    return name.replace(/\.$/, '');
}

/** translatedFormat('M Y'), e.g. "Dec 2026". */
export function shortMonthYear(value: Ymd, locale: string): string {
    return `${capitalizeFirst(monthName(value, locale, 'short'), locale)} ${year(value)}`;
}

/** translatedFormat('F Y'), e.g. "December 2026" / "diciembre 2026". */
export function longMonthYear(value: Ymd, locale: string): string {
    const name = monthName(value, locale, 'long');

    return `${locale.startsWith('en') ? capitalizeFirst(name, locale) : name} ${year(value)}`;
}

/** translatedFormat('M'), e.g. "Dec". */
export function shortMonth(value: Ymd, locale: string): string {
    return capitalizeFirst(monthName(value, locale, 'short'), locale);
}

function capitalizeFirst(text: string, locale: string): string {
    return locale.startsWith('en') ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

/** An ISO-8601 string for a "Y-m-d H:i:s" UTC timestamp column. */
export function iso8601(value: string | null | undefined): string | null {
    if (!value) return null;

    return value.replace(' ', 'T') + '+00:00';
}

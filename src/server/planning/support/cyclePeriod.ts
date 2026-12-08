import * as D from '../../support/date';
import type { CyclePeriodType } from '../../models';

/**
 * The repeating window a bucket works in: every N days, weeks, months or years from an anchor.
 * Monthly and yearly windows keep the anchor's day; a day past the end of a short month falls
 * on its last day (the 31st becomes the 28th). Pure date arithmetic on "Y-m-d" strings.
 */
export class CyclePeriod {
    private static readonly MAX_STEPS = 100000;

    readonly anchor: string;

    constructor(readonly unit: CyclePeriodType, readonly every = 1, anchor: string | null = null) {
        if (every < 1) throw new Error('A cycle repeats every 1 or more units.');
        this.anchor = (anchor ?? (unit === 'weekly' ? '2000-01-03' : '2000-01-01')).slice(0, 10);
    }

    private isDayBased(): boolean {
        return this.unit === 'daily' || this.unit === 'weekly';
    }

    private days(): number {
        return this.unit === 'weekly' ? 7 * this.every : this.every;
    }

    private monthStep(): number {
        return this.unit === 'yearly' ? 12 * this.every : this.every;
    }

    private monthsFromAnchor(date: string): number {
        return (D.year(date) - D.year(this.anchor)) * 12 + (D.month(date) - D.month(this.anchor));
    }

    /** The start of the cycle containing the date. */
    startOf(date: string): string {
        const day = date.slice(0, 10);

        if (this.isDayBased()) {
            const length = this.days();
            const elapsed = D.diffInDays(this.anchor, day);
            const offset = Math.trunc(elapsed / length) * length - (elapsed < 0 && elapsed % length !== 0 ? length : 0);

            return D.addDays(this.anchor, offset);
        }

        const step = this.monthStep();
        const months = this.monthsFromAnchor(day);
        let index = Math.trunc(months / step) - (months < 0 && months % step !== 0 ? 1 : 0);

        for (let guard = 0; guard < 4; guard++) {
            const start = this.startAt(index);
            if (start > day) {
                index--;
            } else if (this.startAt(index + 1) <= day) {
                index++;
            } else {
                return start;
            }
        }

        throw new Error('Could not locate the cycle.');
    }

    /** The last day of the cycle containing the date. */
    endOf(date: string): string {
        return D.subDays(this.nextStart(this.startOf(date)), 1);
    }

    /** The first day of the cycle after the one starting at `start`. */
    nextStart(start: string): string {
        if (this.isDayBased()) return D.addDays(start, this.days());

        return this.startAt(Math.trunc(this.monthsFromAnchor(start) / this.monthStep()) + 1);
    }

    /** Every cycle that ended completely before `today` and began on or after `from`, oldest first. */
    completedBetween(from: string, today: string): [string, string][] {
        const cycles: [string, string][] = [];
        let start = this.startOf(from);

        for (let i = 0; i < CyclePeriod.MAX_STEPS; i++) {
            const next = this.nextStart(start);
            if (next > today.slice(0, 10)) break;
            cycles.push([start, D.subDays(next, 1)]);
            start = next;
        }

        return cycles;
    }

    /** Plain-language summary, e.g. "Every 2 weeks from Monday" (English, like the server). */
    describe(): string {
        const count = this.every === 1 ? '' : `${this.every} `;
        const plural = this.every === 1 ? '' : 's';
        const anchor = D.toUtc(this.anchor);

        switch (this.unit) {
            case 'daily':
                return this.every === 1 ? 'Every day' : `Every ${this.every} days`;
            case 'weekly':
                return `Every ${count}week${plural} from ${anchor.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' })}`;
            case 'monthly':
                return `Every ${count}month${plural} from the ${ordinal(D.day(this.anchor))}`;
            default:
                return `Every ${count}year${plural} from ${anchor.toLocaleDateString('en-US', { month: 'long', timeZone: 'UTC' })} ${D.day(this.anchor)}`;
        }
    }

    /** Start of the cycle `index` steps after the anchor's cycle (months/years only). */
    private startAt(index: number): string {
        const totalMonths = (D.month(this.anchor) - 1) + index * this.monthStep();
        const year = D.year(this.anchor) + Math.trunc(totalMonths / 12) - (totalMonths < 0 && totalMonths % 12 !== 0 ? 1 : 0);
        const month = (((totalMonths % 12) + 12) % 12) + 1;

        return D.make(year, month, Math.min(D.day(this.anchor), D.daysInMonth(year, month)));
    }
}

function ordinal(day: number): string {
    let suffix = 'th';
    if (!(day % 100 >= 11 && day % 100 <= 13)) {
        if (day % 10 === 1) suffix = 'st';
        else if (day % 10 === 2) suffix = 'nd';
        else if (day % 10 === 3) suffix = 'rd';
    }

    return `${day}${suffix}`;
}

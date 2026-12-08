import { meta, setMeta } from './db/connection';
import * as D from './support/date';
import { closeDue } from './planning/cycles';
import { extendAllSeries } from './planning/plannedEvents';
import { generateDueRecurring } from './planning/wishlist';
import { notifyBehindSavingsGoals, notifyUpcomingRecurringPayments } from './notifications/notifications';

/**
 * Jura's console schedule (routes/console.php), run on the phone whenever the app opens or comes back
 * to the foreground. A job runs at most once per day (once per week for the goals check); if the
 * phone was off, the first run catches up.
 */

interface Job {
    key: string;
    /** "daily" or "weekly" (Mondays, like weeklyOn(1)). */
    every: 'daily' | 'weekly';
    run: () => number;
}

const JOBS: Job[] = [
    { key: 'planning:extend-series', every: 'daily', run: extendAllSeries },
    { key: 'planning:close-bucket-cycles', every: 'daily', run: closeDue },
    { key: 'recurring:generate-due', every: 'daily', run: generateDueRecurring },
    { key: 'app:notify-upcoming-recurring-payments', every: 'daily', run: notifyUpcomingRecurringPayments },
    { key: 'app:notify-behind-savings-goals', every: 'weekly', run: notifyBehindSavingsGoals },
];

/** The Monday on or before a date. */
function weekStart(date: string): string {
    const weekday = D.dayOfWeek(date);

    return D.subDays(date, (weekday + 6) % 7);
}

export function isDue(job: Job, today: string, lastRun: string | null): boolean {
    if (lastRun === null) return true;
    if (job.every === 'daily') return lastRun < today;

    return lastRun < weekStart(today);
}

/** Runs every job that is due. Returns what each one did. */
export function runScheduledJobs(force = false): Record<string, number> {
    const today = D.today();
    const results: Record<string, number> = {};

    for (const job of JOBS) {
        const metaKey = `schedule:${job.key}`;
        if (!force && !isDue(job, today, meta(metaKey))) continue;
        try {
            results[job.key] = job.run();
            setMeta(metaKey, today);
        } catch (error) {
            console.error(`Scheduled job ${job.key} failed`, error);
        }
    }

    return results;
}

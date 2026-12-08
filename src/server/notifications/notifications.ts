import { all, first, run } from '../db/connection';
import { find, select, tables } from '../db/model';
import type { Account, Bucket, Category, RecurringTransaction, SavingsGoal, User } from '../models';
import type { TransactionsMutated as TransactionsMutatedLike } from '../events';
import { createFormat } from '../../format.js';
import * as D from '../support/date';
import { __ } from '../support/lang';
import { Money } from '../support/money';
import { accountBalance } from '../ledger/ledger';
import { progress, tracksLimit } from '../planning/buckets';
import { trailingDailyExpenseAverage } from '../reporting/reports';

/**
 * The Notifications module: database notifications for the bell, the listeners that raise them
 * after transactions change, and the scheduled checks. Each alert is raised once per episode:
 * never again while an unread one for the same thing is still in the bell.
 */

const NAMESPACE = 'App\\Modules\\Notifications\\Notifications\\';
const USER_TYPE = 'App\\Modules\\Identity\\Models\\User';

export type NotificationKind = 'BudgetThresholdReached' | 'GoalBehindSchedule' | 'LowAccountBalance' | 'UpcomingRecurringPayment';

export interface NotificationData {
    type: string;
    severity: 'warning' | 'critical';
    message: string;
    url: string;
    [key: string]: unknown;
}

const createdListeners = new Set<(user: User, data: NotificationData) => void>();

/** Lets the app mirror new alerts as system notifications. */
export function onNotificationCreated(listener: (user: User, data: NotificationData) => void): () => void {
    createdListeners.add(listener);

    return () => createdListeners.delete(listener);
}

function formatterFor(user: User) {
    return createFormat(user, user.locale ?? 'en');
}

function alreadyNotified(user: User, kind: NotificationKind, key: string, id: number): boolean {
    return first(
        `SELECT 1 FROM notifications WHERE notifiable_type = ? AND notifiable_id = ? AND read_at IS NULL AND type = ?
           AND json_extract(data, '$.${key}') = ? LIMIT 1`,
        [USER_TYPE, user.id, NAMESPACE + kind, id],
    ) !== undefined;
}

export function notify(user: User, kind: NotificationKind, data: NotificationData): void {
    const now = D.timestamp();
    run(
        'INSERT INTO notifications (id, type, notifiable_type, notifiable_id, data, read_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?)',
        [crypto.randomUUID(), NAMESPACE + kind, USER_TYPE, user.id, JSON.stringify(data), now, now],
    );
    for (const listener of createdListeners) listener(user, data);
}

export function latestNotifications(user: User, limit = 10) {
    return all<{ id: string; data: string; read_at: string | null; created_at: string }>(
        'SELECT id, data, read_at, created_at FROM notifications WHERE notifiable_type = ? AND notifiable_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?',
        [USER_TYPE, user.id, limit],
    ).map((row) => {
        const data = JSON.parse(row.data) as Partial<NotificationData>;

        return {
            id: row.id,
            message: data.message ?? '',
            severity: data.severity ?? 'warning',
            url: data.url ?? '#',
            readAt: D.iso8601(row.read_at),
            createdAt: D.iso8601(row.created_at),
        };
    });
}

export function unreadCount(user: User): number {
    return Number(all<{ n: number }>(
        'SELECT COUNT(*) AS n FROM notifications WHERE notifiable_type = ? AND notifiable_id = ? AND read_at IS NULL',
        [USER_TYPE, user.id],
    )[0].n);
}

export function markAsRead(user: User, id: string): boolean {
    return run(
        'UPDATE notifications SET read_at = COALESCE(read_at, ?), updated_at = ? WHERE id = ? AND notifiable_type = ? AND notifiable_id = ?',
        [D.timestamp(), D.timestamp(), id, USER_TYPE, user.id],
    ).changes > 0;
}

export function markAllAsRead(user: User): void {
    run(
        'UPDATE notifications SET read_at = ?, updated_at = ? WHERE notifiable_type = ? AND notifiable_id = ? AND read_at IS NULL',
        [D.timestamp(), D.timestamp(), USER_TYPE, user.id],
    );
}

// ---- Listeners on TransactionsMutated ------------------------------------------------------

/** Re-checks the user's spending limits and alerts once per threshold crossing. */
export function checkBudgetThreshold(event: TransactionsMutatedLike): void {
    const buckets = select<Bucket>(tables.buckets, 'SELECT * FROM buckets WHERE user_id = ? ORDER BY id', [event.user.id]).filter(tracksLimit);

    for (const bucket of buckets) {
        const limit = progress(bucket);
        if (limit.status === 'on_track') continue;
        if (alreadyNotified(event.user, 'BudgetThresholdReached', 'budget_id', bucket.id)) continue;

        const category = find<Category>(tables.categories, bucket.category_id, { withTrashed: true });
        const exceeded = limit.status === 'exceeded';
        const percentage = numberFormat0(limit.percentage);

        notify(event.user, 'BudgetThresholdReached', {
            type: 'budget_alert',
            severity: exceeded ? 'critical' : 'warning',
            message: exceeded
                ? __('notifications.budget_exceeded', { category: category?.name ?? '', percentage })
                : __('notifications.budget_threshold', { category: category?.name ?? '', percentage }),
            budget_id: bucket.id,
            url: '/planning/buckets',
        });
    }
}

/** Flags an account whose balance cannot cover about three days of recent spending. */
export function checkLowAccountBalance(event: TransactionsMutatedLike): void {
    const averages = new Map<string, Money>();

    for (const listed of event.accounts) {
        const account = find<Account>(tables.accounts, listed.id, { withTrashed: true });
        if (!account || !account.is_active) continue;

        if (!averages.has(account.currency)) averages.set(account.currency, trailingDailyExpenseAverage(event.user, account.currency));
        const dailyAverage = averages.get(account.currency) as Money;
        if (dailyAverage.isZero()) continue;

        const threshold = dailyAverage.multiply(3);
        const balance = accountBalance(account);
        if (balance.greaterThan(threshold) || balance.isNegative()) continue;
        if (alreadyNotified(event.user, 'LowAccountBalance', 'account_id', account.id)) continue;

        notify(event.user, 'LowAccountBalance', {
            type: 'low_balance',
            severity: 'warning',
            message: __('notifications.low_balance', {
                account: account.name,
                amount: formatterFor(event.user).money(balance.toFloat(), account.currency),
            }),
            account_id: account.id,
            url: '/accounts',
        });
    }
}

// ---- Scheduled checks -----------------------------------------------------------------------

/** app:notify-upcoming-recurring-payments: recurring items due within the next 3 days. */
export function notifyUpcomingRecurringPayments(): number {
    const today = D.today();
    const due = select<RecurringTransaction>(
        tables.recurring_transactions,
        'SELECT * FROM recurring_transactions WHERE is_active = 1 AND next_due_date BETWEEN ? AND ? ORDER BY id',
        [today, D.addDays(today, 3)],
    );

    for (const recurring of due) {
        const user = find<User>(tables.users, recurring.user_id);
        if (!user || alreadyNotified(user, 'UpcomingRecurringPayment', 'recurring_transaction_id', recurring.id)) continue;

        const account = find<Account>(tables.accounts, recurring.account_id, { withTrashed: true });
        const category = find<Category>(tables.categories, recurring.category_id, { withTrashed: true });
        const format = formatterFor(user);

        notify(user, 'UpcomingRecurringPayment', {
            type: 'upcoming_payment',
            severity: 'warning',
            message: __('notifications.upcoming_payment', {
                label: recurring.description || category?.name || '',
                amount: format.money(recurring.amount.toFloat(), account?.currency ?? user.currency_default),
                date: format.date(recurring.next_due_date, { year: false }),
            }),
            recurring_transaction_id: recurring.id,
            url: '/planning/recurring',
        });
    }

    return due.length;
}

/** Whether a goal is behind the pace needed to reach its target by its date. */
export function goalSchedule(goal: SavingsGoal, saved: Money, now: string = D.today()): 'ahead' | 'behind' {
    const percentage = saved.percentageOf(goal.target_amount);
    const created = (goal.created_at ?? now).slice(0, 10);
    const totalMonths = Math.max(1, D.floatDiffInMonths(created, goal.target_date as string));
    const elapsedMonths = Math.min(totalMonths, Math.max(0, D.floatDiffInMonths(created, now)));
    const expectedPercentage = (elapsedMonths / totalMonths) * 100;

    return percentage + 2 >= expectedPercentage ? 'ahead' : 'behind';
}

export function savedFor(goalId: number): Money {
    return Money.fromCents(all<{ total: number }>(
        'SELECT COALESCE(SUM(amount), 0) AS total FROM savings_goal_contributions WHERE savings_goal_id = ?',
        [goalId],
    )[0].total);
}

/** app:notify-behind-savings-goals: active goals falling behind their target date. */
export function notifyBehindSavingsGoals(): number {
    const today = D.today();
    const goals = select<SavingsGoal>(
        tables.savings_goals,
        `SELECT * FROM savings_goals WHERE deleted_at IS NULL AND status = 'active' AND target_date IS NOT NULL AND target_date > ? ORDER BY id`,
        [today],
    );
    let flagged = 0;

    for (const goal of goals) {
        if (goalSchedule(goal, savedFor(goal.id), today) === 'ahead') continue;

        const user = find<User>(tables.users, goal.user_id);
        if (!user || alreadyNotified(user, 'GoalBehindSchedule', 'savings_goal_id', goal.id)) continue;

        notify(user, 'GoalBehindSchedule', {
            type: 'goal_behind',
            severity: 'warning',
            message: __('notifications.goal_behind_schedule', { goal: goal.name }),
            savings_goal_id: goal.id,
            url: '/planning/goals',
        });
        flagged++;
    }

    return flagged;
}

function numberFormat0(value: number): string {
    return Math.round(value).toLocaleString('en-US');
}

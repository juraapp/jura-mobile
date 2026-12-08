// Mirrors Jura's alerts as system notifications on the phone, and schedules reminders for
// upcoming recurring payments so they arrive even when the app is closed.
import { Capacitor } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import { all } from '@/server/db/connection';
import { createFormat } from '@/format';
import { __ } from '@/server/support/lang';
import * as D from '@/server/support/date';
import { Money } from '@/server/support/money';

const REMINDER_ID_BASE = 500000;
const REMINDER_DAYS_BEFORE = 3;
const REMINDER_HOUR = 9;
const HORIZON_DAYS = 60;

let permission = null;

async function allowed() {
    if (!Capacitor.isNativePlatform()) return false;
    if (permission !== null) return permission;
    try {
        let status = await LocalNotifications.checkPermissions();
        if (status.display === 'prompt' || status.display === 'prompt-with-rationale') status = await LocalNotifications.requestPermissions();
        permission = status.display === 'granted';
    } catch {
        permission = false;
    }

    return permission;
}

let counter = 1;

/** A new alert in the bell also shows as a system notification. */
export async function showAlert(data) {
    // Upcoming payments already have their own scheduled reminder.
    if (data.type === 'upcoming_payment' || !(await allowed())) return;
    await LocalNotifications.schedule({
        notifications: [{
            id: (Date.now() % 100000) * 10 + (counter++ % 10),
            title: 'Jura',
            body: data.message,
            extra: { url: data.url },
        }],
    }).catch(() => {});
}

/** Reminders 3 days before each active recurring payment in the next two months (local time, 9:00). */
export async function scheduleRecurringReminders(user) {
    if (!user || !(await allowed())) return;

    const pending = await LocalNotifications.getPending().catch(() => ({ notifications: [] }));
    const stale = pending.notifications.filter((notification) => notification.id >= REMINDER_ID_BASE);
    if (stale.length) await LocalNotifications.cancel({ notifications: stale.map(({ id }) => ({ id })) }).catch(() => {});

    const today = D.today();
    const rows = all(
        `SELECT r.id, r.description, r.amount, r.next_due_date, a.currency, c.name AS category
         FROM recurring_transactions r JOIN accounts a ON a.id = r.account_id LEFT JOIN categories c ON c.id = r.category_id
         WHERE r.user_id = ? AND r.is_active = 1 AND r.next_due_date BETWEEN ? AND ? ORDER BY r.next_due_date LIMIT 50`,
        [user.id, D.addDays(today, REMINDER_DAYS_BEFORE + 1), D.addDays(today, HORIZON_DAYS)],
    );
    const format = createFormat(user, user.locale);

    const notifications = rows.map((row) => {
        const [y, m, d] = D.subDays(row.next_due_date, REMINDER_DAYS_BEFORE).split('-').map(Number);

        return {
            id: REMINDER_ID_BASE + row.id,
            title: 'Jura',
            body: __('notifications.upcoming_payment', {
                label: row.description || row.category || '',
                amount: format.money(Money.fromCents(row.amount).toFloat(), row.currency),
                date: format.date(row.next_due_date, { year: false }),
            }, user.locale),
            schedule: { at: new Date(y, m - 1, d, REMINDER_HOUR, 0, 0), allowWhileIdle: true },
            extra: { url: '/planning/recurring' },
        };
    });

    if (notifications.length) await LocalNotifications.schedule({ notifications }).catch(() => {});
}

/** Tapping a notification opens the page it is about. */
export function onNotificationTap(open) {
    if (!Capacitor.isNativePlatform()) return;
    LocalNotifications.addListener('localNotificationActionPerformed', (event) => {
        const url = event.notification?.extra?.url;
        if (url) open(url);
    });
}

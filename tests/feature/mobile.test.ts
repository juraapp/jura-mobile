import { describe, expect, it } from 'vitest';
import { all, first, meta, value } from '../../src/server/db/connection';
import { insert, tables } from '../../src/server/db/model';
import { handle, session } from '../../src/server/http/kernel';
import type { RecurringTransaction } from '../../src/server/models';
import { runScheduledJobs } from '../../src/server/scheduler';
import { setNow } from '../../src/server/support/date';
import { Money } from '../../src/server/support/money';
import { actingAs, makeAccount, makeCategory, makeUser, visit } from '../helpers';

describe('signing in on the device', () => {
    it('registers, logs out and logs back in', async () => {
        let result = await visit('POST', '/register', { name: 'Ana', email: 'ana@example.com', password: 'password123', password_confirmation: 'password123' });
        expect(result.page?.component).toBe('Dashboard');
        expect(session.userId).not.toBeNull();

        result = await visit('POST', '/logout');
        expect(result.page?.component).toBe('Auth/Login');
        expect(session.userId).toBeNull();

        result = await visit('POST', '/login', { email: 'ana@example.com', password: 'wrong' }, '/login');
        expect(result.errors.email).toBe('These credentials do not match our records.');

        result = await visit('POST', '/login', { email: 'ANA@example.com', password: 'password123', remember: true }, '/login');
        expect(result.page?.component).toBe('Dashboard');
    });

    it('validates registration like Laravel', async () => {
        makeUser({ email: 'taken@example.com' });
        const result = await visit('POST', '/register', { name: '', email: 'taken@example.com', password: 'short', password_confirmation: 'other' }, '/register');
        expect(result.errors).toEqual({
            name: 'The name field is required.',
            email: 'The email has already been taken.',
            password: 'The password field must be at least 8 characters.',
        });
    });

    it('guests are sent to log in and signed-in users skip the guest pages', async () => {
        expect((await visit('GET', '/dashboard')).page?.component).toBe('Auth/Register');
        makeUser();
        expect((await visit('GET', '/dashboard')).page?.component).toBe('Auth/Login');
        actingAs(makeUser());
        expect((await visit('GET', '/login')).page?.component).toBe('Dashboard');
    });

    it('a forgotten password erases that profile instead of emailing a link', async () => {
        const user = makeUser({ email: 'ana@example.com' });
        makeAccount(user);
        const result = await visit('POST', '/forgot-password', { email: 'ana@example.com', confirm: true }, '/forgot-password');
        expect(result.page?.component).toBe('Auth/Register');
        expect(value('SELECT COUNT(*) FROM users')).toBe(0);
        expect(value('SELECT COUNT(*) FROM accounts')).toBe(0);
    });
});

describe('backups and sample data', () => {
    it('a full backup is the sqlite database file', async () => {
        actingAs(makeUser());
        const response = await handle({ method: 'GET', url: '/settings/export/backup' });
        expect(response.kind).toBe('file');
        if (response.kind !== 'file') return;
        expect(new TextDecoder().decode((response.data as Uint8Array).slice(0, 15))).toBe('SQLite format 3');
        expect(meta('last_backup_at')).not.toBeNull();
    });

    it('rejects a restore file that is not a backup', async () => {
        actingAs(makeUser());
        const body = new FormData();
        body.append('file', new Blob(['not a database']), 'notes.txt');
        const result = await visit('POST', '/settings/export/restore', body, '/settings/export');
        expect(result.errors.file).toBe('That file is not a Jura backup.');
    });

    it('sample data fills an empty profile once', async () => {
        const user = actingAs(makeUser());
        await visit('POST', '/settings/export/sample');
        await visit('POST', '/settings/export/sample');
        expect(value('SELECT COUNT(*) FROM accounts WHERE user_id = ?', [user.id])).toBe(2);
        expect(value('SELECT COUNT(*) FROM wishlist_items WHERE user_id = ?', [user.id])).toBe(5);
    });
});

describe('the daily jobs on a phone', () => {
    it('catch up every recurring payment missed while the app was closed, once', () => {
        const user = actingAs(makeUser());
        const account = makeAccount(user);
        const category = makeCategory(user);
        insert<RecurringTransaction>(tables.recurring_transactions, {
            user_id: user.id, account_id: account.id, category_id: category.id, type: 'expense', amount: Money.of(100),
            frequency: 'weekly', next_due_date: '2026-02-20', is_active: true,
        });

        setNow('2026-03-15T12:00:00Z');
        runScheduledJobs();
        expect(all('SELECT date FROM transactions ORDER BY date').map((row: any) => row.date)).toEqual(['2026-02-20', '2026-02-27', '2026-03-06', '2026-03-13']);
        expect(first<{ next_due_date: string }>('SELECT next_due_date FROM recurring_transactions')!.next_due_date).toBe('2026-03-20');

        runScheduledJobs();
        expect(value('SELECT COUNT(*) FROM transactions')).toBe(4);
    });
});

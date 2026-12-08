import { all, exportDatabase, meta, setMeta } from '../../db/connection';
import { label } from '../../enums';
import * as D from '../../support/date';
import { __ } from '../../support/lang';
import { Money } from '../../support/money';
import { csvLine } from '../../ledger/import';
import { seedDemoData } from '../../demo';
import { back, download, inertia, json, redirect, session, type Handler } from '../kernel';
import { user } from '../support';
import { ValidationError } from '../validation';

/**
 * Phone-only: "Export my data" (a web placeholder) becomes backups. Everything lives on the device,
 * so a full backup file, a CSV of every transaction and restoring a backup are provided here.
 */

type Restorer = (bytes: Uint8Array) => Promise<void>;

let restorer: Restorer | null = null;

/** The app installs the function that swaps in a restored database file. */
export function onRestore(callback: Restorer): void {
    restorer = callback;
}

const SQLITE_HEADER = 'SQLite format 3\u0000';

function isSqlite(bytes: Uint8Array): boolean {
    return new TextDecoder().decode(bytes.slice(0, 16)) === SQLITE_HEADER;
}

export const mobileHandlers: Record<string, Handler> = {
    'closure:/settings/export': (request) => {
        const owner = user(request);
        const count = (sql: string) => Number(all<{ n: number }>(sql, [owner.id])[0].n);

        return inertia('DataExport/Index', {
            stats: {
                accounts: count('SELECT COUNT(*) AS n FROM accounts WHERE user_id = ? AND deleted_at IS NULL'),
                transactions: count('SELECT COUNT(*) AS n FROM transactions WHERE user_id = ? AND deleted_at IS NULL'),
                buckets: count('SELECT COUNT(*) AS n FROM buckets WHERE user_id = ?'),
                plannedEvents: count('SELECT COUNT(*) AS n FROM planned_events WHERE user_id = ?'),
                wishlistItems: count('SELECT COUNT(*) AS n FROM wishlist_items WHERE user_id = ?'),
            },
            lastBackupAt: D.iso8601(meta('last_backup_at')),
        });
    },

    'Mobile/DataExportController@backup': () => {
        setMeta('last_backup_at', D.timestamp());

        return download(`jura-backup-${D.today()}.sqlite`, 'application/vnd.sqlite3', exportDatabase());
    },

    'Mobile/DataExportController@transactions': (request) => {
        const owner = user(request);
        const rows = all<any>(
            `SELECT t.date, t.time, t.type, t.description, t.notes, t.amount, a.name AS account, a.currency, c.name AS category
             FROM transactions t JOIN accounts a ON a.id = t.account_id LEFT JOIN categories c ON c.id = t.category_id
             WHERE t.user_id = ? AND t.deleted_at IS NULL ORDER BY t.date, t.id`,
            [owner.id],
        );
        const lines = [
            [__('messages.csv.date'), 'time', __('messages.csv.type'), __('messages.csv.description'), __('messages.csv.category'),
                __('messages.csv.account'), __('messages.csv.currency'), __('messages.csv.notes'), __('messages.csv.amount')],
            ...rows.map((row) => [
                row.date, row.time ? String(row.time).slice(0, 5) : '', label('transaction_type', row.type), row.description, row.category,
                row.account, row.currency, row.notes, Money.fromCents(row.amount).toDecimalString(),
            ]),
        ];

        return download(`jura-transactions-${D.today()}.csv`, 'text/csv', '﻿' + lines.map(csvLine).join('\n') + '\n');
    },

    'Mobile/DataExportController@sample': (request) => {
        seedDemoData(user(request));

        return redirect('/dashboard', { success: __('ui.mobile.sample.loaded') });
    },

    'Mobile/DataExportController@restore': async (request) => {
        const file = request.files.file;
        if (!file) throw new ValidationError({ file: [__('ui.mobile.backup.choose_file')] });

        const bytes = new Uint8Array(await file.arrayBuffer());
        if (!isSqlite(bytes)) throw new ValidationError({ file: [__('ui.mobile.backup.invalid_file')] });
        if (!restorer) return back({ error: __('ui.mobile.backup.restore_failed') });

        try {
            await restorer(bytes);
        } catch {
            return request.expectsJson ? json({ message: __('ui.mobile.backup.restore_failed') }, 422) : back({ error: __('ui.mobile.backup.restore_failed') });
        }

        session.logout();

        return redirect('/login');
    },
};

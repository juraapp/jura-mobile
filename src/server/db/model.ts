import { Money } from '../support/money';
import { timestamp } from '../support/date';
import { all, first, run, type Param, type Row } from './connection';

/**
 * A minimal model layer: per-table casts (Money columns are INTEGER cents, JSON and
 * booleans are converted), timestamps and soft deletes, mirroring the Eloquent models.
 */

type Cast = 'money' | 'bool' | 'json' | 'int' | 'upper';

export interface TableDefinition {
    name: string;
    casts: Record<string, Cast>;
    timestamps?: boolean;
    softDeletes?: boolean;
}

export const tables = {
    users: { name: 'users', casts: { fraction_digits: 'int' }, timestamps: true },
    accounts: {
        name: 'accounts',
        casts: { initial_balance: 'money', is_active: 'bool', currency: 'upper' },
        timestamps: true,
        softDeletes: true,
    },
    categories: { name: 'categories', casts: { is_system: 'bool' }, timestamps: true, softDeletes: true },
    transactions: {
        name: 'transactions',
        casts: { amount: 'money', is_recurring_generated: 'bool' },
        timestamps: true,
        softDeletes: true,
    },
    recurring_transactions: {
        name: 'recurring_transactions',
        casts: { amount: 'money', is_active: 'bool' },
        timestamps: true,
    },
    savings_goals: {
        name: 'savings_goals',
        casts: { target_amount: 'money', currency: 'upper' },
        timestamps: true,
        softDeletes: true,
    },
    savings_goal_contributions: { name: 'savings_goal_contributions', casts: { amount: 'money' }, timestamps: true },
    planned_event_series: {
        name: 'planned_event_series',
        casts: { amount: 'money', excluded_dates: 'json' },
        timestamps: true,
    },
    planned_events: {
        name: 'planned_events',
        casts: { amount: 'money', allocation_overrides: 'json', currency: 'upper' },
        timestamps: true,
    },
    buckets: {
        name: 'buckets',
        casts: {
            cycle_every: 'int', cycle_goal: 'money', cap_amount: 'money', allowed_account_ids: 'json', is_default: 'bool',
            completes_on_purchase: 'bool', priority: 'int', currency: 'upper',
        },
        timestamps: true,
    },
    allocations: { name: 'allocations', casts: { amount: 'money', currency: 'upper' }, timestamps: true },
    bucket_cycles: {
        name: 'bucket_cycles',
        casts: {
            opening: 'money', filled: 'money', moved_in: 'money', moved_out: 'money', spent: 'money',
            released: 'money', closing: 'money', cap: 'money', cap_override: 'money',
        },
        timestamps: true,
    },
    projects: { name: 'projects', casts: {}, timestamps: true },
    wishlist_items: {
        name: 'wishlist_items',
        casts: { price: 'money', importance: 'int', allowed_account_ids: 'json', currency: 'upper' },
        timestamps: true,
    },
    scenarios: { name: 'scenarios', casts: { horizon_months: 'int', currency: 'upper' }, timestamps: true },
    scenario_lines: { name: 'scenario_lines', casts: { position: 'int' }, timestamps: true },
} satisfies Record<string, TableDefinition>;

export type TableName = keyof typeof tables;

export function hydrate<T = Row>(table: TableDefinition, row: Row | undefined | null): T | null {
    if (!row) return null;
    const result: Row = { ...row };
    for (const [column, cast] of Object.entries(table.casts)) {
        if (!(column in result)) continue;
        const raw = result[column];
        switch (cast) {
            case 'money':
                result[column] = raw === null ? null : Money.fromCents(raw);
                break;
            case 'bool':
                result[column] = raw === null ? null : Boolean(raw);
                break;
            case 'json':
                result[column] = raw === null || raw === '' ? null : JSON.parse(raw);
                break;
            case 'int':
                result[column] = raw === null ? null : Number(raw);
                break;
            default:
                break;
        }
    }

    return result as T;
}

export function hydrateAll<T = Row>(table: TableDefinition, rows: Row[]): T[] {
    return rows.map((row) => hydrate<T>(table, row) as T);
}

function dehydrateValue(cast: Cast | undefined, value: any): Param {
    if (value === undefined) return null;
    if (value === null) return null;
    switch (cast) {
        case 'money':
            return (value instanceof Money ? value : Money.of(value)).toCents();
        case 'bool':
            return value ? 1 : 0;
        case 'json':
            return JSON.stringify(value);
        case 'int':
            return Number(value);
        case 'upper':
            return String(value).trim().toUpperCase();
        default:
            if (value instanceof Money) return value.toDecimalString();
            if (typeof value === 'boolean') return value ? 1 : 0;

            return value;
    }
}

export function dehydrate(table: TableDefinition, attributes: Row): Row {
    const result: Row = {};
    for (const [column, value] of Object.entries(attributes)) {
        if (value === undefined) continue;
        result[column] = dehydrateValue(table.casts[column], value);
    }

    return result;
}

export function insert<T = Row>(table: TableDefinition, attributes: Row): T {
    const values = dehydrate(table, attributes);
    if (table.timestamps) {
        const now = timestamp();
        values.created_at ??= now;
        values.updated_at ??= now;
    }
    const columns = Object.keys(values);
    const { lastInsertId } = run(
        `INSERT INTO ${table.name} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
        columns.map((column) => values[column]),
    );

    return find<T>(table, lastInsertId, { withTrashed: true }) as T;
}

export function update(table: TableDefinition, id: number, attributes: Row): void {
    const values = dehydrate(table, attributes);
    if (table.timestamps && !('updated_at' in values)) values.updated_at = timestamp();
    const columns = Object.keys(values);
    if (!columns.length) return;
    run(
        `UPDATE ${table.name} SET ${columns.map((column) => `${column} = ?`).join(', ')} WHERE id = ?`,
        [...columns.map((column) => values[column]), id],
    );
}

export function find<T = Row>(table: TableDefinition, id: number | string | null | undefined, options: { withTrashed?: boolean; onlyTrashed?: boolean } = {}): T | null {
    if (id === null || id === undefined || id === '') return null;
    let sql = `SELECT * FROM ${table.name} WHERE id = ?`;
    if (table.softDeletes && options.onlyTrashed) sql += ' AND deleted_at IS NOT NULL';
    else if (table.softDeletes && !options.withTrashed) sql += ' AND deleted_at IS NULL';

    return hydrate<T>(table, first(sql, [id]));
}

export function select<T = Row>(table: TableDefinition, sql: string, params: Param[] = []): T[] {
    return hydrateAll<T>(table, all(sql, params));
}

export function selectOne<T = Row>(table: TableDefinition, sql: string, params: Param[] = []): T | null {
    return hydrate<T>(table, first(sql, params));
}

export function softDelete(table: TableDefinition, id: number): void {
    const now = timestamp();
    run(`UPDATE ${table.name} SET deleted_at = ?, updated_at = ? WHERE id = ?`, [now, now, id]);
}

export function restore(table: TableDefinition, id: number): void {
    run(`UPDATE ${table.name} SET deleted_at = NULL, updated_at = ? WHERE id = ?`, [timestamp(), id]);
}

export function destroy(table: TableDefinition, id: number): void {
    run(`DELETE FROM ${table.name} WHERE id = ?`, [id]);
}

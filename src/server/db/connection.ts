import type { Database, SqlValue, Statement } from 'sql.js';
import { MIGRATIONS, SYSTEM_CATEGORIES } from './schema';
import { timestamp } from '../support/date';

/**
 * A thin synchronous wrapper around a sql.js (SQLite/WASM) database: the device's
 * stand-in for Jura's MariaDB. Writes mark the database dirty so the persistence
 * layer can save it.
 */

export type Param = SqlValue | boolean | undefined;
export type Row = Record<string, any>;

let database: Database | null = null;
const statements = new Map<string, Statement>();
const changeListeners = new Set<() => void>();
let transactionDepth = 0;
let savepointCounter = 0;

export function useDatabase(db: Database): void {
    for (const statement of statements.values()) {
        try {
            statement.free();
        } catch {
            // already freed with its database
        }
    }
    statements.clear();
    database = db;
    transactionDepth = 0;
    db.exec('PRAGMA foreign_keys = ON;');
}

export function rawDatabase(): Database {
    if (!database) throw new Error('The database is not open yet.');

    return database;
}

export function onDatabaseChange(listener: () => void): () => void {
    changeListeners.add(listener);

    return () => changeListeners.delete(listener);
}

function notifyChange(): void {
    if (transactionDepth > 0) return;
    for (const listener of changeListeners) listener();
}

function normalize(params: Param[]): SqlValue[] {
    return params.map((value) => {
        if (value === undefined) return null;
        if (typeof value === 'boolean') return value ? 1 : 0;

        return value;
    });
}

function prepare(sql: string): Statement {
    let statement = statements.get(sql);
    if (!statement) {
        statement = rawDatabase().prepare(sql);
        statements.set(sql, statement);
    }

    return statement;
}

export function all<T = Row>(sql: string, params: Param[] = []): T[] {
    const statement = prepare(sql);
    try {
        statement.bind(normalize(params));
        const rows: T[] = [];
        while (statement.step()) rows.push(statement.getAsObject() as T);

        return rows;
    } finally {
        statement.reset();
    }
}

export function first<T = Row>(sql: string, params: Param[] = []): T | undefined {
    return all<T>(sql, params)[0];
}

export function value<T = any>(sql: string, params: Param[] = []): T | null {
    const row = first(sql, params);
    if (!row) return null;
    const keys = Object.keys(row);

    return (keys.length ? row[keys[0]] : null) as T | null;
}

export function run(sql: string, params: Param[] = []): { lastInsertId: number; changes: number } {
    const statement = prepare(sql);
    try {
        statement.run(normalize(params));
    } finally {
        statement.reset();
    }
    const db = rawDatabase();
    const changes = db.getRowsModified();
    const lastInsertId = Number(db.exec('SELECT last_insert_rowid() AS id')[0]?.values[0]?.[0] ?? 0);
    notifyChange();

    return { lastInsertId, changes };
}

/** Runs the callback atomically; nested calls use savepoints, like Laravel's DB::transaction. */
export function transaction<T>(callback: () => T): T {
    const db = rawDatabase();
    const name = `sp_${++savepointCounter}`;
    const outer = transactionDepth === 0;

    db.exec(outer ? 'BEGIN' : `SAVEPOINT ${name}`);
    transactionDepth++;
    try {
        const result = callback();
        transactionDepth--;
        db.exec(outer ? 'COMMIT' : `RELEASE SAVEPOINT ${name}`);
        if (outer) notifyChange();

        return result;
    } catch (error) {
        transactionDepth--;
        db.exec(outer ? 'ROLLBACK' : `ROLLBACK TO SAVEPOINT ${name}; RELEASE SAVEPOINT ${name}`);
        throw error;
    }
}

/** The whole database file. sql.js frees prepared statements when exporting, so the cache is reset. */
export function exportDatabase(): Uint8Array {
    const db = rawDatabase();
    for (const statement of statements.values()) {
        try {
            statement.free();
        } catch {
            // already freed
        }
    }
    statements.clear();
    const bytes = db.export();
    db.exec('PRAGMA foreign_keys = ON;');

    return bytes;
}

export function placeholders(values: unknown[]): string {
    return values.length ? values.map(() => '?').join(', ') : 'NULL';
}

/** Creates or upgrades the schema and seeds the system categories. */
export function migrate(): void {
    const db = rawDatabase();
    db.exec('CREATE TABLE IF NOT EXISTS migrations (id INTEGER PRIMARY KEY, ran_at TEXT)');
    const ran = new Set(all<{ id: number }>('SELECT id FROM migrations').map((row) => row.id));

    MIGRATIONS.forEach((sql, index) => {
        if (ran.has(index)) return;
        transaction(() => {
            db.exec(sql);
            run('INSERT INTO migrations (id, ran_at) VALUES (?, ?)', [index, timestamp()]);
            if (index === 0) seedSystemCategories();
        });
    });
}

function seedSystemCategories(): void {
    const now = timestamp();
    for (const [type, categories] of Object.entries(SYSTEM_CATEGORIES)) {
        for (const category of categories) {
            run(
                'INSERT INTO categories (user_id, name, type, icon, color, is_system, created_at, updated_at) VALUES (NULL, ?, ?, ?, ?, 1, ?, ?)',
                [category.name, type, category.icon, category.color, now, now],
            );
        }
    }
}

export function meta(key: string): string | null {
    return value<string>('SELECT value FROM app_meta WHERE key = ?', [key]);
}

export function setMeta(key: string, val: string | null): void {
    run('INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [key, val]);
}

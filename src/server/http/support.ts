import { first } from '../db/connection';
import type { User } from '../models';
import type { Request } from './kernel';
import { exists, type ExistsRule } from './validation';

/** Helpers shared by the controllers: the signed-in user and the scoped "exists" rules of the Form Requests. */

export function user(request: Request): User {
    return request.user as User;
}

const id = (value: unknown) => Number(value);

/** Rule::exists('accounts', 'id')->where('user_id', ...) (a raw query: archived and trashed rows count). */
export function userAccountExists(owner: User): ExistsRule {
    return exists((value) => first('SELECT 1 FROM accounts WHERE id = ? AND user_id = ?', [id(value), owner.id]) !== undefined);
}

/** Categories that are the user's own or system ones. */
export function visibleCategoryExists(owner: User, type?: 'income' | 'expense'): ExistsRule {
    return exists((value) => first(
        `SELECT 1 FROM categories WHERE id = ? AND (user_id = ? OR user_id IS NULL) ${type ? 'AND type = ?' : ''}`,
        type ? [id(value), owner.id, type] : [id(value), owner.id],
    ) !== undefined);
}

export function userBucketExists(owner: User, where: { currency?: string; kind?: string; withCap?: boolean } = {}): ExistsRule {
    return exists((value) => {
        const clauses = ['id = ?', 'user_id = ?'];
        const params: unknown[] = [id(value), owner.id];
        if (where.currency !== undefined) {
            clauses.push('currency = ?');
            params.push(where.currency);
        }
        if (where.kind !== undefined) {
            clauses.push('kind = ?');
            params.push(where.kind);
        }
        if (where.withCap) clauses.push('cap_amount IS NOT NULL');

        return first(`SELECT 1 FROM buckets WHERE ${clauses.join(' AND ')}`, params as never[]) !== undefined;
    });
}

export function userRowExists(owner: User, table: string, extra = '', extraParams: unknown[] = []): ExistsRule {
    return exists((value) => first(`SELECT 1 FROM ${table} WHERE id = ? AND user_id = ? ${extra}`, [id(value), owner.id, ...extraParams] as never[]) !== undefined);
}

/** $request->boolean(). */
export function bool(value: unknown): boolean {
    return [true, 1, '1', 'true', 'on', 'yes'].includes(value as never);
}

/** $request->integer() with a default. */
export function integer(value: unknown, fallback: number): number {
    const number = Number.parseInt(String(value ?? ''), 10);

    return Number.isNaN(number) ? fallback : number;
}

export function filled(value: unknown): boolean {
    return !(value === null || value === undefined || (typeof value === 'string' && value.trim() === '') || (Array.isArray(value) && value.length === 0));
}

/** Laravel's model JSON timestamp format. */
export function modelTimestamp(value: string | null | undefined): string | null {
    if (!value) return null;

    return value.replace(' ', 'T') + '.000000Z';
}

import initSqlJs, { type SqlJsStatic } from 'sql.js';
import bcrypt from 'bcryptjs';
import { migrate, useDatabase } from '../src/server/db/connection';
import { insert, tables } from '../src/server/db/model';
import { bootServer } from '../src/server/app';
import { flashForNextPage, handle, session, type Response } from '../src/server/http/kernel';
import type { Account, Bucket, Category, User } from '../src/server/models';
import { setNow, setTimezone } from '../src/server/support/date';
import { setLocale } from '../src/server/support/lang';
import { Money } from '../src/server/support/money';
import { createExpense, createIncome } from '../src/server/ledger/transactions';

let SQL: SqlJsStatic | null = null;

export const TODAY = '2026-03-15';

export async function freshDatabase(): Promise<void> {
    SQL ??= await initSqlJs();
    useDatabase(new SQL.Database());
    migrate();
    bootServer();
    session.logout();
    setTimezone('UTC');
    setLocale('en');
    setNow(`${TODAY}T12:00:00Z`);
}

let userCounter = 0;
const hashed = bcrypt.hashSync('password', 4);

export function makeUser(attributes: Partial<User> = {}): User {
    userCounter++;

    return insert<User>(tables.users, {
        name: 'Test User',
        email: `user${userCounter}@example.com`,
        password: hashed,
        email_verified_at: '2026-01-01 00:00:00',
        currency_default: 'COP',
        locale: 'en',
        timezone: 'UTC',
        ...attributes,
    });
}

export function actingAs(user: User): User {
    session.userId = user.id;

    return user;
}

export function makeAccount(user: User, attributes: Partial<Record<keyof Account, unknown>> = {}): Account {
    return insert<Account>(tables.accounts, {
        user_id: user.id,
        name: 'Bank',
        type: 'bank',
        initial_balance: Money.of(0),
        currency: 'COP',
        color: '#2563eb',
        is_active: true,
        ...attributes,
    });
}

export function makeCategory(user: User | null, attributes: Partial<Record<keyof Category, unknown>> = {}): Category {
    return insert<Category>(tables.categories, {
        user_id: user?.id ?? null,
        name: 'Groceries',
        type: 'expense',
        icon: 'tag',
        color: '#6b7280',
        is_system: false,
        ...attributes,
    });
}

export function makeBucket(user: User, attributes: Partial<Record<keyof Bucket, unknown>> = {}): Bucket {
    return insert<Bucket>(tables.buckets, {
        user_id: user.id,
        name: 'Savings',
        kind: 'savings',
        currency: 'COP',
        priority: 100,
        carry_over: 'carry',
        cycle_every: 1,
        is_default: false,
        completes_on_purchase: false,
        tracking_started_on: TODAY,
        ...attributes,
    });
}

export function income(user: User, account: Account, category: Category, amount: string | number, date = TODAY) {
    return createIncome(user, { account_id: account.id, category_id: category.id, amount: String(amount), date });
}

export function expense(user: User, account: Account, category: Category, amount: string | number, date = TODAY) {
    return createExpense(user, { account_id: account.id, category_id: category.id, amount: String(amount), date });
}

export interface Result {
    response: Response;
    page: Extract<Response, { kind: 'inertia' }> | null;
    flash: Record<string, unknown>;
    errors: Record<string, string>;
}

/** Sends a request the way Inertia would, from `referer`, and follows the redirect like the browser does. */
export async function visit(method: string, url: string, data: unknown = undefined, referer = '/dashboard'): Promise<Result> {
    const headers = { 'X-Inertia': 'true', 'X-Requested-With': 'XMLHttpRequest', Accept: 'text/html, application/xhtml+xml' };
    let response = await handle({ method, url, body: data, headers });
    const first = response;
    let hops = 0;
    while (response.kind === 'redirect' && hops < 5) {
        flashForNextPage(response);
        response = await handle({ method: 'GET', url: response.to === 'back' ? referer : response.to, headers });
        hops++;
    }

    const page = response.kind === 'inertia' ? response : null;

    return {
        response: first,
        page,
        flash: (page?.props.flash ?? {}) as Record<string, unknown>,
        errors: (page?.props.errors ?? {}) as Record<string, string>,
    };
}

/** A plain fetch()-style JSON call. */
export async function fetchJson(method: string, url: string, data: unknown = undefined) {
    const response = await handle({ method, url, body: data, headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' } });
    if (response.kind !== 'json') throw new Error(`Expected JSON, got ${response.kind}`);

    return response;
}

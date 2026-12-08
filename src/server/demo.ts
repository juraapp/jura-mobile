import { first, transaction as dbTransaction, value } from './db/connection';
import { insert, tables } from './db/model';
import type { Account, Bucket, Project, User } from './models';
import * as D from './support/date';
import { Money } from './support/money';
import { createEvent, createSeries } from './planning/plannedEvents';
import { credit, ensureDefaultBucket } from './planning/buckets';

/**
 * Port of database/seeders/DemoDataSeeder.php: realistic sample data for exploring the app.
 * Only fills what the user does not have yet.
 */

function systemCategory(name: string, type = 'expense'): number {
    return value<number>('SELECT id FROM categories WHERE user_id IS NULL AND name = ? AND type = ? ORDER BY id LIMIT 1', [name, type]) as number;
}

export function seedDemoData(user: User): void {
    dbTransaction(() => {
        if (!first('SELECT 1 FROM accounts WHERE user_id = ?', [user.id])) seedLedgerAndPlans(user);
        if (!first('SELECT 1 FROM buckets WHERE user_id = ?', [user.id])) seedBuckets(user);
        if (!first('SELECT 1 FROM projects WHERE user_id = ?', [user.id])) seedWishlist(user);
    });
}

function account(user: User, attributes: Record<string, unknown>): Account {
    return insert<Account>(tables.accounts, { user_id: user.id, currency: 'COP', is_active: true, yield_compounding: 'daily', ...attributes });
}

function seedLedgerAndPlans(user: User): void {
    const today = D.today();
    const cash = account(user, { name: 'Physical Money', type: 'cash', initial_balance: Money.of(250000), color: '#16a34a', icon: 'banknotes' });
    const debit = account(user, { name: 'Debit card', type: 'bank', initial_balance: Money.of(1800000), color: '#2563eb', icon: 'wallet' });

    const spend: [Account, string, number, number, string][] = [
        [debit, 'Housing', 1200000, -20, 'Rent'],
        [debit, 'Food', 180000, -14, 'Groceries'],
        [cash, 'Transportation', 45000, -9, 'Transit'],
        [debit, 'Utilities', 210000, -6, 'Utilities'],
        [cash, 'Food', 62000, -3, 'Street food'],
    ];
    for (const [target, categoryName, amount, days, description] of spend) {
        insert(tables.transactions, {
            user_id: user.id, account_id: target.id, type: 'expense', category_id: systemCategory(categoryName), amount: Money.of(amount),
            date: D.addDays(today, days), description, is_recurring_generated: false,
        });
    }

    const incomeCategory = value<number>(`SELECT id FROM categories WHERE user_id IS NULL AND type = 'income' ORDER BY id LIMIT 1`);
    insert(tables.transactions, {
        user_id: user.id, account_id: debit.id, type: 'income', category_id: incomeCategory, amount: Money.of(3200000),
        date: D.subDays(today, 18), description: 'Salary', is_recurring_generated: false,
    });

    const base = { currency: 'COP', account_id: debit.id };
    createSeries(user, { ...base, type: 'income', description: 'Salary', amount: 3200000, certainty: 'confirmed', date: D.addDays(today, 12), frequency: 'monthly' });
    createSeries(user, {
        ...base, type: 'expense', description: 'Rent', amount: 1200000, certainty: 'confirmed', category_id: systemCategory('Housing'),
        date: D.addDays(today, 10), frequency: 'monthly',
    });
    createEvent(user, { ...base, type: 'income', description: 'Freelance project (client A)', amount: 1500000, certainty: 'expected', date: D.addDays(today, 25) });
    createEvent(user, { ...base, type: 'income', description: 'Possible bonus', amount: 2000000, certainty: 'speculative', date: D.addMonthsNoOverflow(today, 2) });
    createEvent(user, {
        ...base, type: 'expense', description: 'Dentist', amount: 350000, certainty: 'confirmed', category_id: systemCategory('Health'), date: D.addDays(today, 18),
    });
}

function bucket(user: User, attributes: Record<string, unknown>): Bucket {
    return insert<Bucket>(tables.buckets, {
        user_id: user.id, kind: 'savings', currency: 'COP', priority: 100, carry_over: 'carry', cycle_every: 1, is_default: false,
        completes_on_purchase: false, tracking_started_on: D.today(), ...attributes,
    });
}

function seedBuckets(user: User): void {
    const cash = first<{ id: number }>(`SELECT id FROM accounts WHERE user_id = ? AND name = 'Physical Money'`, [user.id]);
    const startedAgo = D.subDays(D.today(), 30);

    const car = bucket(user, { name: 'Car', priority: 10, fill_rule: 'percent', fill_value: '20.0000', cap_amount: Money.of(30000000) });
    const trip = bucket(user, {
        name: 'Trip to the coast', priority: 20, fill_rule: 'fixed', fill_value: '150000.0000', cap_amount: Money.of(4000000),
        allowed_account_ids: cash ? [cash.id] : null,
    });
    bucket(user, { name: 'Groceries', kind: 'spending', priority: 30, category_id: systemCategory('Food'), cap_amount: Money.of(600000), cycle: 'monthly' });
    const fallback = ensureDefaultBucket(user, 'COP');

    credit(car, Money.of(2400000), 'adjustment', null, startedAgo, 'Starting balance');
    credit(trip, Money.of(600000), 'adjustment', null, startedAgo, 'Starting balance');
    credit(fallback, Money.of(310000), 'adjustment', null, startedAgo, 'Starting balance');
}

function seedWishlist(user: User): void {
    const cash = first<{ id: number }>(`SELECT id FROM accounts WHERE user_id = ? AND name = 'Physical Money'`, [user.id]);
    const today = D.today();

    const hobbyFund = bucket(user, { name: 'Hobby fund', priority: 25, fill_rule: 'percent', fill_value: '5.0000', cap_amount: Money.of(3000000) });
    credit(hobbyFund, Money.of(900000), 'adjustment', null, D.subDays(today, 20), 'Starting balance');

    const cycling = insert<Project>(tables.projects, { user_id: user.id, name: 'Cycling', kind: 'hobby', color: '#16a34a', icon: 'flag' });
    const studio = insert<Project>(tables.projects, { user_id: user.id, name: 'Home studio', kind: 'project', color: '#7c3aed', icon: 'flag' });

    const items: [Project | null, string, number, number, Bucket | null, number[] | null, string | null][] = [
        [cycling, 'Road bike', 2500000, 5, hobbyFund, null, D.addMonths(today, 5)],
        [cycling, 'Helmet and lights', 380000, 3, hobbyFund, null, null],
        [studio, 'Studio monitor pair', 1800000, 4, null, null, D.addMonths(today, 3)],
        [studio, 'Standing desk', 1200000, 2, null, cash ? [cash.id] : null, null],
        [null, 'Camera lens', 2200000, 3, null, null, null],
    ];

    for (const [project, name, price, importance, fund, accounts, desiredBy] of items) {
        insert(tables.wishlist_items, {
            user_id: user.id, project_id: project?.id ?? null, bucket_id: fund?.id ?? null, name, price: Money.of(price),
            importance, allowed_account_ids: accounts, desired_by: desiredBy, currency: 'COP', status: 'wanted',
        });
    }
}

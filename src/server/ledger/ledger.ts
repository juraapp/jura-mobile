import { all, first, placeholders, value } from '../db/connection';
import { select, tables } from '../db/model';
import type { Account, Category, User } from '../models';
import { Money } from '../support/money';

/**
 * Ledger read side: BalanceCalculator (balances are always derived, never stored)
 * and EloquentLedgerQuery (the questions other modules ask the ledger).
 */

export function accountBalance(account: Pick<Account, 'id' | 'initial_balance'>): Money {
    const rows = all<{ type: string; total: number }>(
        'SELECT type, COALESCE(SUM(amount), 0) AS total FROM transactions WHERE account_id = ? AND deleted_at IS NULL GROUP BY type',
        [account.id],
    );
    const sums = Object.fromEntries(rows.map((row) => [row.type, Money.fromCents(row.total)]));

    return account.initial_balance
        .add(sums.income ?? Money.zero())
        .subtract(sums.expense ?? Money.zero())
        .add(sums.transfer_in ?? Money.zero())
        .subtract(sums.transfer_out ?? Money.zero());
}

export function activeAccounts(user: User): Account[] {
    return select<Account>(tables.accounts, 'SELECT * FROM accounts WHERE user_id = ? AND deleted_at IS NULL AND is_active = 1', [user.id]);
}

export function netWorth(user: User): Money {
    return Money.sum(activeAccounts(user).map(accountBalance));
}

/** Net worth per currency (sorted by code); never adds different currencies together. */
export function netWorthByCurrency(user: User): Map<string, Money> {
    const byCurrency = new Map<string, Money>();
    for (const account of activeAccounts(user)) {
        byCurrency.set(account.currency, (byCurrency.get(account.currency) ?? Money.zero()).add(accountBalance(account)));
    }

    if (byCurrency.size === 0) return new Map([[user.currency_default, Money.zero()]]);

    return new Map([...byCurrency.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

export interface YieldBearing {
    id: number;
    currency: string;
    rate: string;
    compounding: string;
    balance: Money;
}

export function yieldBearing(user: User): YieldBearing[] {
    return activeAccounts(user)
        .filter((account) => account.yield_rate !== null && Number(account.yield_rate) > 0)
        .map((account) => ({
            id: account.id,
            currency: account.currency,
            rate: account.yield_rate as string,
            compounding: account.yield_compounding,
            balance: accountBalance(account),
        }));
}

/** Sum of expenses in one category, in accounts of one currency, between two dates (inclusive). */
export function expenseTotal(userId: number, categoryId: number, currency: string, from: string, to: string): Money {
    return Money.fromCents(value<number>(
        `SELECT COALESCE(SUM(t.amount), 0) FROM transactions t JOIN accounts a ON a.id = t.account_id
         WHERE t.user_id = ? AND t.deleted_at IS NULL AND t.category_id = ? AND t.type = 'expense' AND a.currency = ?
           AND t.date BETWEEN ? AND ?`,
        [userId, categoryId, currency, from.slice(0, 10), to.slice(0, 10)],
    ));
}

export function activeAccountOptions(user: User): { id: number; name: string }[] {
    return all('SELECT id, name FROM accounts WHERE user_id = ? AND deleted_at IS NULL AND is_active = 1 ORDER BY name COLLATE NOCASE, id', [user.id]);
}

/** Categories the user can see (their own and the system ones). */
export const visibleCategoriesSql = '(user_id = ? OR user_id IS NULL) AND deleted_at IS NULL';

export function categoryOptions(user: User, type: 'income' | 'expense', columns: string[] = ['id', 'name']): Record<string, unknown>[] {
    return all(`SELECT ${columns.join(', ')} FROM categories WHERE ${visibleCategoriesSql} AND type = ? ORDER BY name COLLATE NOCASE, id`, [user.id, type]);
}

export function accountCurrency(user: User, accountId: number): string | null {
    return value<string>('SELECT currency FROM accounts WHERE id = ? AND user_id = ? AND deleted_at IS NULL', [accountId, user.id]);
}

export function categoryName(user: User, categoryId: number): string | null {
    return value<string>(`SELECT name FROM categories WHERE id = ? AND ${visibleCategoriesSql}`, [categoryId, user.id]);
}

export function findVisibleCategory(user: User, categoryId: number | null | undefined): Category | null {
    if (!categoryId) return null;

    return select<Category>(tables.categories, `SELECT * FROM categories WHERE id = ? AND ${visibleCategoriesSql}`, [categoryId, user.id])[0] ?? null;
}

export interface SimilarTransaction {
    id: number;
    amount: number;
    date: string;
    description: string | null;
    account: string;
}

/** Real transactions that look like a planned one: same type and currency, similar amount, nearby date. */
export function findSimilarTransactions(
    user: User,
    type: string,
    currency: string,
    amount: Money,
    from: string,
    to: string,
    excludeIds: number[] = [],
    tolerance = 0.02,
): SimilarTransaction[] {
    const low = amount.multiply(String(1 - tolerance)).toCents();
    const high = amount.multiply(String(1 + tolerance)).toCents();
    const exclusion = excludeIds.length ? `AND t.id NOT IN (${placeholders(excludeIds)})` : '';

    return all<{ id: number; amount: number; date: string; description: string | null; account_name: string }>(
        `SELECT t.id, t.amount, t.date, t.description, a.name AS account_name FROM transactions t JOIN accounts a ON a.id = t.account_id
         WHERE t.user_id = ? AND t.deleted_at IS NULL AND t.type = ? AND a.currency = ? AND t.date BETWEEN ? AND ?
           AND t.amount BETWEEN ? AND ? ${exclusion}
         ORDER BY ABS(t.amount - ?) LIMIT 3`,
        [user.id, type, currency, from, to, low, high, ...excludeIds, amount.toCents()],
    ).map((row) => ({
        id: Number(row.id),
        amount: Money.fromCents(row.amount).toFloat(),
        date: row.date,
        description: row.description,
        account: row.account_name,
    }));
}

export function findAccount(user: User, id: number | string | null | undefined, options: { withTrashed?: boolean } = {}): Account | null {
    if (id === null || id === undefined || id === '') return null;

    return select<Account>(
        tables.accounts,
        `SELECT * FROM accounts WHERE id = ? AND user_id = ? ${options.withTrashed ? '' : 'AND deleted_at IS NULL'}`,
        [id, user.id],
    )[0] ?? null;
}

export function userCurrencies(user: User): string[] {
    const rows = all<{ currency: string }>('SELECT DISTINCT currency FROM accounts WHERE user_id = ? AND deleted_at IS NULL ORDER BY currency', [user.id]);

    return rows.map((row) => row.currency);
}

/** ReportService::currenciesForUser: currencies with accounts, or the default currency. */
export function currenciesOrDefault(user: User): string[] {
    const currencies = userCurrencies(user);

    return currencies.length ? currencies : [user.currency_default];
}

export function hasTransactions(user: User): boolean {
    return first('SELECT 1 FROM transactions WHERE user_id = ? AND deleted_at IS NULL LIMIT 1', [user.id]) !== undefined;
}

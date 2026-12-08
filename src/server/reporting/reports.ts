import { all, placeholders } from '../db/connection';
import { find, select, tables } from '../db/model';
import type { Account, Category, Transaction, User } from '../models';
import * as D from '../support/date';
import { getLocale } from '../support/lang';
import { Money } from '../support/money';
import { accountBalance, activeAccounts, currenciesOrDefault, netWorthByCurrency } from '../ledger/ledger';

/**
 * ReportService: every aggregate the dashboard and reports show, derived on read from the ledger
 * and always grouped by currency (different currencies are never added together).
 */

type Row = Transaction & { account_currency: string };

export interface TopCategory {
    category: Category | null;
    total: Money;
    percentage: number;
}

export interface PeriodTotals {
    income: Money;
    expense: Money;
    savings: Money;
    savingsRate: number;
    biggestExpense: Transaction | null;
    transactionCount: number;
    topCategory: TopCategory | null;
}

export interface MonthlySummary extends PeriodTotals {
    currency: string;
    avgDailyExpense: Money;
    netWorth: Money;
    daysOfAutonomy: number | null;
    changeIncome: number;
    changeExpense: number;
    changeSavings: number;
    changeSavingsRate: number;
    changeTransactionCount: number;
}

function categoryAnyScope(id: number | null): Category | null {
    return id === null ? null : find<Category>(tables.categories, id, { withTrashed: true });
}

function cashFlowRows(user: User, from: string, to: string): Row[] {
    return select<Row>(
        tables.transactions,
        `SELECT t.*, a.currency AS account_currency FROM transactions t JOIN accounts a ON a.id = t.account_id
         WHERE t.user_id = ? AND t.deleted_at IS NULL AND t.date BETWEEN ? AND ? AND t.type IN ('income', 'expense') ORDER BY t.id`,
        [user.id, from, to],
    );
}

function monthBounds(year: number, month: number): [string, string] {
    const start = D.make(year, month, 1);

    return [start, D.endOfMonth(start)];
}

/** Sorts descending by a numeric key, keeping the original order for ties (PHP 8's stable sort). */
function sortByDesc<T>(items: T[], key: (item: T) => number): T[] {
    return items.map((item, index) => ({ item, index }))
        .sort((a, b) => key(b.item) - key(a.item) || a.index - b.index)
        .map(({ item }) => item);
}

function topCategoryOf(expenses: Row[], totalExpense: Money): TopCategory | null {
    const groups = new Map<number | null, Money>();
    for (const row of expenses) groups.set(row.category_id, (groups.get(row.category_id) ?? Money.zero()).add(row.amount));
    if (!groups.size) return null;

    const [categoryId, total] = sortByDesc([...groups.entries()], ([, sum]) => sum.toFloat())[0];

    return { category: categoryAnyScope(categoryId), total, percentage: total.percentageOf(totalExpense) };
}

function summarizeRows(rows: Row[]): PeriodTotals {
    const incomes = rows.filter((row) => row.type === 'income');
    const expenses = rows.filter((row) => row.type === 'expense');
    const income = Money.sum(incomes.map((row) => row.amount));
    const expense = Money.sum(expenses.map((row) => row.amount));
    const savings = income.subtract(expense);

    return {
        income,
        expense,
        savings,
        savingsRate: savings.percentageOf(income),
        biggestExpense: sortByDesc(expenses, (row) => row.amount.toFloat())[0] ?? null,
        transactionCount: rows.length,
        topCategory: topCategoryOf(expenses, expense),
    };
}

function emptyTotals(): PeriodTotals {
    return {
        income: Money.zero(), expense: Money.zero(), savings: Money.zero(), savingsRate: 0,
        biggestExpense: null, transactionCount: 0, topCategory: null,
    };
}

function periodTotals(user: User, year: number, month: number): Map<string, PeriodTotals> {
    const [from, to] = monthBounds(year, month);
    const rows = cashFlowRows(user, from, to);

    return new Map(currenciesOrDefault(user).map((currency) => [currency, summarizeRows(rows.filter((row) => row.account_currency === currency))]));
}

/** Average daily expense over the last 30 days. */
export function trailingDailyExpenseAverage(user: User, currency: string): Money {
    const since = D.subDays(D.today(), 30);
    const total = all<{ total: number }>(
        `SELECT COALESCE(SUM(t.amount), 0) AS total FROM transactions t JOIN accounts a ON a.id = t.account_id
         WHERE t.user_id = ? AND t.deleted_at IS NULL AND t.type = 'expense' AND a.currency = ? AND t.date > ?`,
        [user.id, currency, since],
    )[0].total;

    return Money.fromCents(total).divide(30);
}

function percentChange(previous: Money, current: Money): number {
    if (previous.isZero()) return current.isZero() ? 0 : 100;

    return current.subtract(previous).divide(previous.abs().toDecimalString()).toFloat() * 100;
}

export function monthlySummary(user: User, year: number, month: number): Map<string, MonthlySummary> {
    const current = periodTotals(user, year, month);
    const previousDate = D.subMonthsNoOverflow(D.make(year, month, 1), 1);
    const previous = periodTotals(user, D.year(previousDate), D.month(previousDate));
    const netWorths = netWorthByCurrency(user);

    const daysInMonth = D.daysInMonth(year, month);
    const today = D.today();
    const isCurrentMonth = D.year(today) === year && D.month(today) === month;
    const daysElapsed = Math.min(daysInMonth, isCurrentMonth ? D.day(today) : daysInMonth);

    const result = new Map<string, MonthlySummary>();
    for (const [currency, totals] of current) {
        const prior = previous.get(currency) ?? emptyTotals();
        const netWorth = netWorths.get(currency) ?? Money.zero();
        const avgDailyExpense = daysElapsed > 0 ? totals.expense.divide(daysElapsed) : Money.zero();
        const liquidExpenseAvg = avgDailyExpense.isPositive() ? avgDailyExpense : trailingDailyExpenseAverage(user, currency);

        result.set(currency, {
            currency,
            ...totals,
            avgDailyExpense,
            netWorth,
            daysOfAutonomy: liquidExpenseAvg.isPositive() ? netWorth.divide(liquidExpenseAvg.toDecimalString()).toFloat() : null,
            changeIncome: percentChange(prior.income, totals.income),
            changeExpense: percentChange(prior.expense, totals.expense),
            changeSavings: percentChange(prior.savings, totals.savings),
            changeSavingsRate: totals.savingsRate - prior.savingsRate,
            changeTransactionCount: prior.transactionCount > 0
                ? ((totals.transactionCount - prior.transactionCount) / prior.transactionCount) * 100
                : 0,
        });
    }

    return result;
}

export interface CategoryShare {
    category: Category | null;
    total: Money;
    percentage: number;
}

export function expenseByCategory(user: User, year: number, month: number): Map<string, CategoryShare[]> {
    const [from, to] = monthBounds(year, month);
    const rows = all<{ category_id: number | null; currency: string; total: number }>(
        `SELECT t.category_id AS category_id, a.currency AS currency, SUM(t.amount) AS total FROM transactions t JOIN accounts a ON a.id = t.account_id
         WHERE t.user_id = ? AND t.deleted_at IS NULL AND t.type = 'expense' AND t.date BETWEEN ? AND ?
         GROUP BY t.category_id, a.currency ORDER BY t.category_id, a.currency`,
        [user.id, from, to],
    );

    const result = new Map<string, CategoryShare[]>();
    for (const currency of currenciesOrDefault(user)) {
        const currencyRows = rows.filter((row) => row.currency === currency);
        const totalExpense = Money.sum(currencyRows.map((row) => Money.fromCents(row.total)));
        const mapped = currencyRows.map((row) => {
            const total = Money.fromCents(row.total);

            return { category: categoryAnyScope(row.category_id), total, percentage: total.percentageOf(totalExpense) };
        });
        result.set(currency, sortByDesc(mapped, (row) => row.total.toFloat()));
    }

    return result;
}

export function expenseByAccount(user: User, year: number, month: number): { account: Account; total: Money }[] {
    const [from, to] = monthBounds(year, month);
    const rows = all<{ account_id: number; total: number }>(
        `SELECT account_id, SUM(amount) AS total FROM transactions WHERE user_id = ? AND deleted_at IS NULL AND type = 'expense' AND date BETWEEN ? AND ?
         GROUP BY account_id ORDER BY total DESC, account_id`,
        [user.id, from, to],
    );

    return rows
        .map((row) => ({ account: find<Account>(tables.accounts, row.account_id, { withTrashed: true }) as Account, total: Money.fromCents(row.total) }))
        .filter((row) => row.account !== null);
}

export function moneyDistribution(user: User): { account: Account; balance: Money }[] {
    return activeAccounts(user)
        .map((account) => ({ account, balance: accountBalance(account) }))
        .filter((row) => row.balance.isPositive());
}

export interface EvolutionPoint {
    label: string;
    income: Money;
    expense: Money;
    savings: Money;
}

function evolutionStart(months: number): string {
    return D.subMonths(D.startOfMonth(D.today()), months - 1);
}

function flowsByCurrency(user: User, start: string, types: string[] | null) {
    const typeFilter = types ? `AND t.type IN (${placeholders(types)})` : '';
    const rows = all<{ ym: string; type: string; currency: string; total: number }>(
        `SELECT substr(t.date, 1, 7) AS ym, t.type AS type, a.currency AS currency, SUM(t.amount) AS total
         FROM transactions t JOIN accounts a ON a.id = t.account_id
         WHERE t.user_id = ? AND t.deleted_at IS NULL ${typeFilter} AND t.date >= ? GROUP BY ym, t.type, a.currency`,
        [user.id, ...(types ?? []), start],
    );

    const lookup = (currency: string, ym: string, type: string) => {
        const row = rows.find((candidate) => candidate.currency === currency && candidate.ym === ym && candidate.type === type);

        return Money.fromCents(row?.total ?? 0);
    };

    return lookup;
}

export function monthlyEvolution(user: User, months = 12): Map<string, EvolutionPoint[]> {
    const start = evolutionStart(months);
    const lookup = flowsByCurrency(user, start, ['income', 'expense']);

    return new Map(currenciesOrDefault(user).map((currency) => [currency, Array.from({ length: months }, (_, i) => {
        const date = D.addMonths(start, i);
        const ym = date.slice(0, 7);
        const income = lookup(currency, ym, 'income');
        const expense = lookup(currency, ym, 'expense');

        return { label: D.shortMonthYear(date, getLocale()), income, expense, savings: income.subtract(expense) };
    })]));
}

export interface MonthRow {
    month: number;
    label: string;
    income: Money;
    expense: Money;
    savings: Money;
}

export interface AnnualSummary {
    income: Money;
    expense: Money;
    savings: Money;
    savingsRate: number;
    avgMonthlyIncome: Money;
    avgMonthlyExpense: Money;
    bestIncomeMonth: MonthRow | null;
    worstExpenseMonth: MonthRow | null;
    topCategory: TopCategory | null;
    months: MonthRow[];
}

export function annualSummary(user: User, year: number): Map<string, AnnualSummary> {
    const rows = cashFlowRows(user, D.make(year, 1, 1), D.make(year, 12, 31));
    const result = new Map<string, AnnualSummary>();

    for (const currency of currenciesOrDefault(user)) {
        const currencyRows = rows.filter((row) => row.account_currency === currency);
        const months: MonthRow[] = Array.from({ length: 12 }, (_, index) => {
            const month = index + 1;
            const monthRows = currencyRows.filter((row) => D.month(row.date) === month);
            const income = Money.sum(monthRows.filter((row) => row.type === 'income').map((row) => row.amount));
            const expense = Money.sum(monthRows.filter((row) => row.type === 'expense').map((row) => row.amount));

            return { month, label: D.shortMonth(D.make(year, month, 1), getLocale()), income, expense, savings: income.subtract(expense) };
        });

        const income = Money.sum(months.map((month) => month.income));
        const expense = Money.sum(months.map((month) => month.expense));
        const savings = income.subtract(expense);
        const monthsWithData = months.filter((month) => !month.income.isZero() || !month.expense.isZero()).length || 1;

        result.set(currency, {
            income,
            expense,
            savings,
            savingsRate: savings.percentageOf(income),
            avgMonthlyIncome: income.divide(monthsWithData),
            avgMonthlyExpense: expense.divide(monthsWithData),
            bestIncomeMonth: sortByDesc(months, (month) => month.income.toFloat())[0] ?? null,
            worstExpenseMonth: sortByDesc(months, (month) => month.expense.toFloat())[0] ?? null,
            topCategory: topCategoryOf(currencyRows.filter((row) => row.type === 'expense'), expense),
            months,
        });
    }

    return result;
}

/** Net worth at the end of each of the last N months (accounts' starting balances plus the flows since the first month). */
export function netWorthEvolution(user: User, months = 12): Map<string, { label: string; netWorth: Money }[]> {
    const start = evolutionStart(months);
    const accounts = select<Account>(tables.accounts, 'SELECT * FROM accounts WHERE user_id = ? AND deleted_at IS NULL', [user.id]);
    const lookup = flowsByCurrency(user, start, null);

    return new Map(currenciesOrDefault(user).map((currency) => {
        const currencyAccounts = accounts.filter((account) => account.currency === currency);
        let cumulativeFlow = Money.zero();

        const series = Array.from({ length: months }, (_, i) => {
            const monthEnd = D.endOfMonth(D.addMonths(start, i));
            const ym = monthEnd.slice(0, 7);
            cumulativeFlow = cumulativeFlow.add(lookup(currency, ym, 'income')).subtract(lookup(currency, ym, 'expense'));

            const baseline = Money.sum(currencyAccounts
                .filter((account) => (account.created_at ?? '').slice(0, 10) <= monthEnd)
                .map((account) => account.initial_balance));

            return { label: D.shortMonthYear(monthEnd, getLocale()), netWorth: baseline.add(cumulativeFlow) };
        });

        return [currency, series];
    }));
}

/** Recurring-generated (fixed) expenses of a month per currency. */
export function fixedExpenseByCurrency(user: User, year: number, month: number): Map<string, Money> {
    const [from, to] = monthBounds(year, month);
    const rows = all<{ currency: string; total: number }>(
        `SELECT a.currency AS currency, SUM(t.amount) AS total FROM transactions t JOIN accounts a ON a.id = t.account_id
         WHERE t.user_id = ? AND t.deleted_at IS NULL AND t.type = 'expense' AND t.date BETWEEN ? AND ? AND t.is_recurring_generated = 1
         GROUP BY a.currency`,
        [user.id, from, to],
    );

    return new Map(rows.map((row) => [row.currency, Money.fromCents(row.total)]));
}

export interface CustomRow extends Transaction {
    account_name: string;
    account_currency: string;
    category_name: string | null;
}

/** Every transaction (all types) between two dates, oldest first, with its account and category. */
export function customTransactions(user: User, from: string, to: string): CustomRow[] {
    return select<CustomRow>(
        tables.transactions,
        `SELECT t.*, a.name AS account_name, a.currency AS account_currency, c.name AS category_name
         FROM transactions t JOIN accounts a ON a.id = t.account_id LEFT JOIN categories c ON c.id = t.category_id
         WHERE t.user_id = ? AND t.deleted_at IS NULL AND t.date BETWEEN ? AND ? ORDER BY t.date, t.id`,
        [user.id, from, to],
    );
}

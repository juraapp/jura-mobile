import { all, placeholders } from '../db/connection';
import { find, select, tables } from '../db/model';
import type { Category, Transaction, User } from '../models';
import * as D from '../support/date';
import { __, transChoice } from '../support/lang';
import { Money } from '../support/money';
import type { MonthlySummary } from './reports';

/**
 * InsightService: short sentences filled with real aggregates (never freeform text).
 */

const ANT_EXPENSE_THRESHOLD = 30000;
const UNUSUAL_STDDEV_MULTIPLIER = 1.5;

/** PHP number_format(). */
export function numberFormat(value: number, decimals = 0, decimalPoint = '.', thousands = ','): string {
    const factor = 10 ** decimals;
    const rounded = Math.sign(value) * Math.round(Math.abs(value) * factor + Number.EPSILON) / factor;
    const [whole, fraction] = Math.abs(rounded).toFixed(decimals).split('.');
    const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, thousands);
    const sign = rounded < 0 ? '-' : '';

    return sign + grouped + (fraction ? decimalPoint + fraction : '');
}

/** Money::format($currency) with its default English locale, e.g. "COP 1,234.50" or "$1,234.50". */
export function moneyFormat(amount: Money, currency: string): string {
    return new Intl.NumberFormat('en', { style: 'currency', currency }).format(amount.toFloat());
}

export function monthlyHighlights(summary: MonthlySummary, user: User | null = null, year: number | null = null, month: number | null = null): string[] {
    const lines: string[] = [];
    const currency = summary.currency ?? user?.currency_default ?? 'COP';

    if (!summary.income.isZero() || !summary.expense.isZero()) lines.push(expenseVsPreviousMonth(summary));

    if (summary.topCategory) {
        lines.push(__('insights.top_category', {
            category: summary.topCategory.category?.name ?? __('insights.default_category'),
            percentage: numberFormat(summary.topCategory.percentage, 1),
        }));
    }

    if (summary.savings.isPositive() && !summary.income.isZero()) {
        lines.push(__('insights.savings_positive', {
            amount: moneyFormat(summary.savings, currency),
            percentage: numberFormat(summary.savingsRate, 1),
        }));
    } else if (summary.savings.isNegative()) {
        lines.push(__('insights.savings_negative', { amount: moneyFormat(summary.savings.abs(), currency) }));
    }

    if (summary.daysOfAutonomy !== null) {
        lines.push(__('insights.days_of_autonomy', { days: numberFormat(summary.daysOfAutonomy, 0) }));
    }

    if (user && year && month) {
        const ants = antExpenses(user, year, month, currency, summary.expense);
        if (ants && ants.percentageOfExpense >= 5) {
            lines.push(__('insights.ant_expenses', {
                threshold: numberFormat(ANT_EXPENSE_THRESHOLD, 0, ',', '.'),
                total: moneyFormat(ants.total, currency),
                movement: transChoice('insights.movement', ants.count),
                percentage: numberFormat(ants.percentageOfExpense, 1),
            }));
        }

        const unusual = unusualExpenses(user, year, month, currency);
        if (unusual.length) {
            const top = [...unusual].sort((a, b) => b.amount.toFloat() - a.amount.toFloat())[0];
            const category = top.category_id ? find<Category>(tables.categories, top.category_id) : null;
            lines.push(__('insights.unusual_expense', {
                description: top.description || category?.name || '',
                amount: moneyFormat(top.amount, currency),
                category: category?.name ?? __('insights.that_category'),
            }));
        }
    }

    return lines;
}

/** Small, frequent purchases that together weigh more than people notice. */
export function antExpenses(user: User, year: number, month: number, currency: string, totalExpense: Money) {
    const start = D.make(year, month, 1);
    const rows = select<Transaction>(
        tables.transactions,
        `SELECT t.* FROM transactions t JOIN accounts a ON a.id = t.account_id
         WHERE t.user_id = ? AND t.deleted_at IS NULL AND t.type = 'expense' AND a.currency = ? AND t.date BETWEEN ? AND ? AND t.amount < ?`,
        [user.id, currency, start, D.endOfMonth(start), ANT_EXPENSE_THRESHOLD * 100],
    );
    if (!rows.length) return null;

    const total = Money.sum(rows.map((row) => row.amount));

    return { total, count: rows.length, percentageOfExpense: total.percentageOf(totalExpense) };
}

/** Expenses well above their category's pattern over the previous six months (mean + 1.5 standard deviations). */
export function unusualExpenses(user: User, year: number, month: number, currency: string): Transaction[] {
    const monthStart = D.make(year, month, 1);
    const periodStart = D.subMonths(monthStart, 6);

    const history = all<{ category_id: number; amount: number }>(
        `SELECT t.category_id AS category_id, t.amount AS amount FROM transactions t JOIN accounts a ON a.id = t.account_id
         WHERE t.user_id = ? AND t.deleted_at IS NULL AND t.type = 'expense' AND a.currency = ? AND t.date BETWEEN ? AND ?`,
        [user.id, currency, periodStart, monthStart],
    );

    const stats = new Map<number, { avg: number; stddev: number }>();
    const byCategory = new Map<number, number[]>();
    for (const row of history) byCategory.set(row.category_id, [...(byCategory.get(row.category_id) ?? []), row.amount / 100]);
    for (const [categoryId, amounts] of byCategory) {
        if (amounts.length < 3) continue;
        const avg = amounts.reduce((sum, amount) => sum + amount, 0) / amounts.length;
        const variance = amounts.reduce((sum, amount) => sum + (amount - avg) ** 2, 0) / amounts.length;
        stats.set(categoryId, { avg, stddev: Math.sqrt(variance) });
    }
    if (!stats.size) return [];

    const ids = [...stats.keys()];

    return select<Transaction>(
        tables.transactions,
        `SELECT t.* FROM transactions t JOIN accounts a ON a.id = t.account_id
         WHERE t.user_id = ? AND t.deleted_at IS NULL AND t.type = 'expense' AND a.currency = ? AND t.date BETWEEN ? AND ?
           AND t.category_id IN (${placeholders(ids)}) ORDER BY t.id`,
        [user.id, currency, monthStart, D.endOfMonth(monthStart), ...ids],
    ).filter((transaction) => {
        const stat = stats.get(transaction.category_id as number) as { avg: number; stddev: number };
        const threshold = stat.avg + UNUSUAL_STDDEV_MULTIPLIER * Math.max(stat.stddev, stat.avg * 0.2);

        return transaction.amount.toFloat() > threshold;
    });
}

function expenseVsPreviousMonth(summary: MonthlySummary): string {
    const change = summary.changeExpense;
    if (Math.abs(change) < 1) return __('insights.expense_vs_previous_month_flat');

    return __('insights.expense_vs_previous_month', {
        percentage: numberFormat(Math.abs(change), 1),
        direction: __(change > 0 ? 'insights.more' : 'insights.less'),
    });
}

import { all, rawDatabase } from '../../db/connection';
import { tables, find } from '../../db/model';
import { label, options } from '../../enums';
import type { ForecastView, User } from '../../models';
import { FORECAST_VIEWS } from '../../models';
import { __, getLocale } from '../../support/lang';
import * as D from '../../support/date';
import { Money } from '../../support/money';
import { hasTransactions, netWorthByCurrency } from '../../ledger/ledger';
import { csvLine } from '../../ledger/import';
import * as reports from '../../reporting/reports';
import { monthlyHighlights } from '../../reporting/insights';
import { annualReportPdf, monthlyReportPdf } from '../../reporting/pdf';
import { cashFlowProject, cashFlowWindow } from '../../planning/plannedEvents';
import { allocationHistory, bucketsByCurrency, projectSummaries, projectedBucketBalances } from '../../planning/planner';
import { latestNotifications, markAllAsRead, markAsRead, unreadCount } from '../../notifications/notifications';
import { back, download, inertia, notFound, type Handler, type Request } from '../kernel';
import { integer, user } from '../support';

/** Reporting (dashboard, reports, PDF and CSV exports) and the notification inbox. */

function viewFrom(raw: unknown): ForecastView {
    return FORECAST_VIEWS.includes(raw as ForecastView) ? (raw as ForecastView) : 'expected';
}

function serializeSummary(summary: reports.MonthlySummary) {
    const biggest = summary.biggestExpense;
    const biggestCategory = biggest?.category_id ? find<{ name: string }>(tables.categories, biggest.category_id) : null;

    return {
        income: summary.income.toFloat(),
        expense: summary.expense.toFloat(),
        savings: summary.savings.toFloat(),
        savingsRate: summary.savingsRate,
        avgDailyExpense: summary.avgDailyExpense.toFloat(),
        biggestExpense: biggest ? { amount: biggest.amount.toFloat(), description: biggest.description || biggestCategory?.name || null } : null,
        daysOfAutonomy: summary.daysOfAutonomy,
        topCategory: summary.topCategory ? { name: summary.topCategory.category?.name ?? null, percentage: summary.topCategory.percentage } : null,
        changeIncome: summary.changeIncome,
        changeExpense: summary.changeExpense,
    };
}

/** PlanningReportService::upcoming(): planned money over the next N days per currency (expected view). */
function upcoming(owner: User, days = 30) {
    const today = D.today();

    return [...cashFlowWindow(owner, 'expected', today, D.addDays(today, days)).entries()].map(([currency, totals]) => ({
        currency,
        income: totals.income.toFloat(),
        expense: totals.expense.toFloat(),
        net: totals.income.subtract(totals.expense).toFloat(),
    }));
}

const HISTORY_MONTHS = 6;
const PROJECTION_MONTHS = 6;

/** PlanningReportService::forecast(): recorded net worth beside each view's projection, kept apart. */
function forecastReport(owner: User) {
    const actual = reports.netWorthEvolution(owner, HISTORY_MONTHS);
    const projections = new Map(FORECAST_VIEWS.map((view) => [view, cashFlowProject(owner, view, PROJECTION_MONTHS + 1)]));
    const expected = projections.get('expected') as ReturnType<typeof cashFlowProject>;
    const currencies = [...new Set([...actual.keys(), ...expected.keys()])].sort();

    return currencies.map((currency) => ({
        currency,
        opening: (expected.get(currency)?.opening ?? Money.zero()).toFloat(),
        actual: (actual.get(currency) ?? []).map((row) => ({ label: row.label, netWorth: row.netWorth.toFloat() })),
        projected: Object.fromEntries(FORECAST_VIEWS.map((view) => [view, (projections.get(view)?.get(currency)?.months ?? []).slice(1).map((month) => ({
            month: month.month,
            label: D.shortMonthYear(`${month.month}-01`, getLocale()),
            income: month.income.toFloat(),
            expense: month.expense.toFloat(),
            interest: month.interest.toFloat(),
            net: month.net.toFloat(),
            closing: month.closing.toFloat(),
        }))])),
    }));
}

function customRange(request: Request): [string, string] {
    const today = D.today();
    const from = D.parseDate(request.query.from) ?? D.startOfMonth(today);
    const to = D.parseDate(request.query.to) ?? D.endOfMonth(today);

    return [from, to];
}

export const reportingHandlers: Record<string, Handler> = {
    'App/Modules/Reporting/Http/Controllers/DashboardController@index': (request) => {
        const owner = user(request);
        const evolutionMonths = integer(request.query.evolutionMonths, 6) === 12 ? 12 : 6;
        const hasAnyAccount = all('SELECT 1 FROM accounts WHERE user_id = ? AND deleted_at IS NULL LIMIT 1', [owner.id]).length > 0;
        const hasAnyTransaction = hasTransactions(owner);

        if (!hasAnyAccount || !hasAnyTransaction) {
            return inertia('Dashboard', { evolutionMonths, hasAnyAccount, hasAnyTransaction, currencies: [], upcoming: [] });
        }

        const today = D.today();
        const year = D.year(today);
        const month = D.month(today);
        const summary = reports.monthlySummary(owner, year, month);
        const byCategory = reports.expenseByCategory(owner, year, month);
        const byAccount = reports.expenseByAccount(owner, year, month);
        const distribution = reports.moneyDistribution(owner);
        const evolution = reports.monthlyEvolution(owner, evolutionMonths);
        const netWorthEvolution = reports.netWorthEvolution(owner, evolutionMonths);
        const netWorths = netWorthByCurrency(owner);

        const currencies = [...summary.keys()].map((currency) => ({
            currency,
            netWorth: (netWorths.get(currency) ?? Money.zero()).toFloat(),
            summary: serializeSummary(summary.get(currency) as reports.MonthlySummary),
            highlights: monthlyHighlights(summary.get(currency) as reports.MonthlySummary, owner, year, month),
            expenseByCategory: (byCategory.get(currency) ?? []).map((row) => ({
                name: row.category?.name ?? null,
                color: row.category?.color ?? '#6b7280',
                total: row.total.toFloat(),
                percentage: row.percentage,
            })),
            expenseByAccount: byAccount.filter((row) => row.account.currency === currency).map((row) => ({
                name: row.account.name,
                color: row.account.color,
                total: row.total.toFloat(),
            })),
            moneyDistribution: distribution.filter((row) => row.account.currency === currency).map((row) => ({
                name: row.account.name,
                color: row.account.color,
                balance: row.balance.toFloat(),
            })),
            monthlyEvolution: (evolution.get(currency) ?? []).map((row) => ({
                label: row.label,
                income: row.income.toFloat(),
                expense: row.expense.toFloat(),
                savings: row.savings.toFloat(),
            })),
            netWorthEvolution: (netWorthEvolution.get(currency) ?? []).map((row) => ({ label: row.label, netWorth: row.netWorth.toFloat() })),
        }));

        return inertia('Dashboard', { evolutionMonths, hasAnyAccount: true, hasAnyTransaction: true, currencies, upcoming: upcoming(owner) });
    },

    'App/Modules/Reporting/Http/Controllers/ReportController@monthly': (request) => {
        const owner = user(request);
        const today = D.today();
        const year = integer(request.query.year, D.year(today));
        const month = integer(request.query.month, D.month(today));

        const summary = reports.monthlySummary(owner, year, month);
        const byCategory = reports.expenseByCategory(owner, year, month);
        const fixed = reports.fixedExpenseByCurrency(owner, year, month);

        const currencies = [...summary.entries()].map(([currency, totals]) => {
            const fixedExpense = fixed.get(currency) ?? Money.zero();

            return {
                currency,
                income: totals.income.toFloat(),
                expense: totals.expense.toFloat(),
                savings: totals.savings.toFloat(),
                savingsRate: totals.savingsRate,
                netWorth: totals.netWorth.toFloat(),
                fixedExpense: fixedExpense.toFloat(),
                variableExpense: totals.expense.subtract(fixedExpense).toFloat(),
                highlights: monthlyHighlights(totals, owner, year, month),
                expenseByCategory: (byCategory.get(currency) ?? []).map((row) => ({
                    category: row.category ? { id: row.category.id, name: row.category.name, icon: row.category.icon, color: row.category.color } : null,
                    total: row.total.toFloat(),
                    percentage: row.percentage,
                })),
            };
        });

        return inertia('Reports/Monthly', {
            year,
            month,
            periodLabel: D.longMonthYear(D.make(year, month, 1), getLocale()),
            currencies,
        });
    },

    'App/Modules/Reporting/Http/Controllers/ReportController@annual': (request) => {
        const owner = user(request);
        const year = integer(request.query.year, D.year(D.today()));

        const currencies = [...reports.annualSummary(owner, year).entries()].map(([currency, totals]) => ({
            currency,
            income: totals.income.toFloat(),
            expense: totals.expense.toFloat(),
            savings: totals.savings.toFloat(),
            savingsRate: totals.savingsRate,
            avgMonthlyIncome: totals.avgMonthlyIncome.toFloat(),
            avgMonthlyExpense: totals.avgMonthlyExpense.toFloat(),
            bestIncomeMonth: totals.bestIncomeMonth ? { label: totals.bestIncomeMonth.label, income: totals.bestIncomeMonth.income.toFloat() } : null,
            worstExpenseMonth: totals.worstExpenseMonth ? { label: totals.worstExpenseMonth.label, expense: totals.worstExpenseMonth.expense.toFloat() } : null,
            topCategory: totals.topCategory ? { name: totals.topCategory.category?.name ?? null, percentage: totals.topCategory.percentage } : null,
            months: totals.months.map((row) => ({ label: row.label, income: row.income.toFloat(), expense: row.expense.toFloat(), savings: row.savings.toFloat() })),
        }));

        return inertia('Reports/Annual', { year, currencies });
    },

    'App/Modules/Reporting/Http/Controllers/ReportController@custom': (request) => {
        const owner = user(request);
        const [from, to] = customRange(request);
        const rows = reports.customTransactions(owner, from, to);

        const totals = new Map<string, { income: Money; expense: Money }>();
        for (const row of rows) {
            const entry = totals.get(row.account_currency) ?? { income: Money.zero(), expense: Money.zero() };
            if (row.type === 'income') entry.income = entry.income.add(row.amount);
            if (row.type === 'expense') entry.expense = entry.expense.add(row.amount);
            totals.set(row.account_currency, entry);
        }

        return inertia('Reports/Custom', {
            from,
            to,
            totals: [...totals.entries()].map(([currency, entry]) => ({
                currency,
                income: entry.income.toFloat(),
                expense: entry.expense.toFloat(),
                savings: entry.income.subtract(entry.expense).toFloat(),
            })),
            transactions: rows.map((row) => ({
                id: row.id,
                date: row.date,
                type: row.type,
                description: row.description,
                category: row.category_name,
                account: row.account_name,
                amount: row.amount.toFloat(),
                currency: row.account_currency,
            })),
        });
    },

    'App/Modules/Reporting/Http/Controllers/Reports/CustomReportCsvController@__invoke': (request) => {
        const owner = user(request);
        const [from, to] = customRange(request);
        const lines = [
            [__('messages.csv.date'), __('messages.csv.type'), __('messages.csv.description'), __('messages.csv.category'), __('messages.csv.account'), __('messages.csv.currency'), __('messages.csv.amount')],
            ...reports.customTransactions(owner, from, to).map((row) => [
                row.date, label('transaction_type', row.type), row.description, row.category_name, row.account_name, row.account_currency, row.amount.toDecimalString(),
            ]),
        ];

        return download(`transactions-${from}-to-${to}.csv`, 'text/csv', '﻿' + lines.map(csvLine).join('\n') + '\n');
    },

    'App/Modules/Reporting/Http/Controllers/Reports/MonthlyReportPdfController@__invoke': (request) => {
        const owner = user(request);
        const today = D.today();
        const year = integer(request.query.year, D.year(today));
        const month = integer(request.query.month, D.month(today));
        const summary = reports.monthlySummary(owner, year, month);
        const highlights = new Map([...summary.entries()].map(([currency, totals]) => [currency, monthlyHighlights(totals, owner, year, month)]));

        return download(
            `monthly-report-${year}-${month}.pdf`,
            'application/pdf',
            monthlyReportPdf(owner, D.longMonthYear(D.make(year, month, 1), owner.locale), summary, highlights, reports.expenseByCategory(owner, year, month)),
        );
    },

    'App/Modules/Reporting/Http/Controllers/Reports/AnnualReportPdfController@__invoke': (request) => {
        const owner = user(request);
        const year = integer(request.query.year, D.year(D.today()));

        return download(`annual-report-${year}.pdf`, 'application/pdf', annualReportPdf(owner, year, reports.annualSummary(owner, year)));
    },

    'App/Modules/Reporting/Http/Controllers/Reports/ForecastReportController@__invoke': (request) => inertia('Reports/Forecast', {
        currencies: forecastReport(user(request)),
        views: options('forecast_view'),
    }),

    'App/Modules/Reporting/Http/Controllers/Reports/BucketsReportController@__invoke': (request) => {
        const owner = user(request);
        const view = viewFrom(request.query.view);
        const buckets = bucketsByCurrency(owner);
        const history = allocationHistory(owner, 6);
        const projected = projectedBucketBalances(owner, view, 12);

        return inertia('Reports/Buckets', {
            currencies: [...buckets.keys()].map((currency) => ({
                currency,
                buckets: buckets.get(currency),
                history: history.get(currency) ?? { labels: [], series: [] },
                projected: projected.get(currency) ?? [],
            })),
            view,
            views: options('forecast_view'),
        });
    },

    'App/Modules/Reporting/Http/Controllers/Reports/ProjectsReportController@__invoke': (request) => {
        const view = viewFrom(request.query.view);

        return inertia('Reports/Projects', { projects: projectSummaries(user(request), view, 24), view, views: options('forecast_view') });
    },

    // ---- Notifications -------------------------------------------------------------------------------
    'App/Modules/Notifications/Http/Controllers/NotificationController@markAsRead': (request) => {
        if (!markAsRead(user(request), request.params.notification)) notFound();

        return back();
    },

    'App/Modules/Notifications/Http/Controllers/NotificationController@markAllAsRead': (request) => {
        markAllAsRead(user(request));

        return back();
    },
};

/** The top bar's deferred props (net worth and the bell). */
export function topbarProps(owner: User | null) {
    if (!owner) return { netWorth: [], notifications: { items: [], unreadCount: 0 } };

    return {
        netWorth: Object.fromEntries([...netWorthByCurrency(owner).entries()].map(([currency, amount]) => [currency, amount.toFloat()])),
        notifications: { items: latestNotifications(owner), unreadCount: unreadCount(owner) },
    };
}

export { rawDatabase };

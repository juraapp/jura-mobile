import { jsPDF } from 'jspdf';
import { autoTable } from 'jspdf-autotable';
import { createFormat } from '../../format.js';
import type { User } from '../models';
import { __ } from '../support/lang';
import type { AnnualSummary, CategoryShare, MonthlySummary } from './reports';

/**
 * The monthly and annual PDF reports (resources/views/pdf/*.blade.php on the server), drawn with jsPDF
 * so they can be produced on the phone without a network.
 */

const GRAY = [107, 114, 128] as const;
const TEXT = [31, 41, 55] as const;
const GREEN = [22, 163, 74] as const;
const RED = [220, 38, 38] as const;
const MARGIN = 40;

/** jsPDF's built-in fonts are WinAnsi: swap the spaces Intl uses for plain ones. */
const clean = (text: string) => text.replace(/[   ]/g, ' ');
const ucfirst = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function start(title: string, heading: string, subtitle: string) {
    const doc = new jsPDF({ unit: 'pt', format: 'a4' });
    doc.setProperties({ title: clean(title) });
    doc.setTextColor(...TEXT);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(20);
    doc.text(clean(heading), MARGIN, 56);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(12);
    doc.setTextColor(...GRAY);
    doc.text(clean(subtitle), MARGIN, 76);

    return { doc, y: 100 };
}

function sectionHeading(doc: jsPDF, y: number, text: string): number {
    if (y > 760) {
        doc.addPage();
        y = 56;
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(14);
    doc.setTextColor(...TEXT);
    doc.text(clean(text), MARGIN, y + 14);
    doc.setDrawColor(229, 231, 235);
    doc.line(MARGIN, y + 20, doc.internal.pageSize.getWidth() - MARGIN, y + 20);

    return y + 32;
}

function statGrid(doc: jsPDF, y: number, cells: { label: string; value: string; color?: readonly [number, number, number] }[]): number {
    const width = (doc.internal.pageSize.getWidth() - MARGIN * 2) / cells.length;
    doc.setDrawColor(229, 231, 235);
    cells.forEach((cell, index) => {
        const x = MARGIN + index * width;
        doc.rect(x, y, width, 48);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(8);
        doc.setTextColor(...GRAY);
        doc.text(clean(cell.label.toUpperCase()), x + 8, y + 16, { maxWidth: width - 16 });
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(13);
        doc.setTextColor(...(cell.color ?? TEXT));
        doc.text(clean(cell.value), x + 8, y + 36, { maxWidth: width - 16 });
    });

    return y + 64;
}

function paragraph(doc: jsPDF, y: number, text: string, bullet = false): number {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(11);
    doc.setTextColor(...TEXT);
    const lines = doc.splitTextToSize(clean(text), doc.internal.pageSize.getWidth() - MARGIN * 2 - (bullet ? 14 : 0));
    if (y + lines.length * 14 > 800) {
        doc.addPage();
        y = 56;
    }
    if (bullet) doc.text('•', MARGIN, y);
    doc.text(lines, MARGIN + (bullet ? 14 : 0), y);

    return y + lines.length * 14 + 4;
}

function table(doc: jsPDF, y: number, head: string[], body: string[][]): number {
    autoTable(doc, {
        startY: y,
        head: [head.map(clean)],
        body: body.map((row) => row.map(clean)),
        margin: { left: MARGIN, right: MARGIN },
        theme: 'plain',
        styles: { fontSize: 10, textColor: TEXT as unknown as [number, number, number], cellPadding: 5 },
        headStyles: { fontSize: 9, textColor: GRAY as unknown as [number, number, number], fontStyle: 'bold' },
        columnStyles: Object.fromEntries(head.map((_, index) => [index, { halign: index === 0 ? 'left' : 'right' }])),
        didParseCell: (data) => {
            data.cell.styles.halign = data.column.index === 0 ? 'left' : 'right';
        },
        didDrawCell: (data) => {
            doc.setDrawColor(243, 244, 246);
            doc.line(data.cell.x, data.cell.y + data.cell.height, data.cell.x + data.cell.width, data.cell.y + data.cell.height);
        },
    });

    return ((doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY ?? y) + 16;
}

export function monthlyReportPdf(
    user: User,
    periodLabel: string,
    summary: Map<string, MonthlySummary>,
    highlights: Map<string, string[]>,
    byCategory: Map<string, CategoryShare[]>,
): Uint8Array {
    const locale = user.locale;
    const format: any = createFormat(user, locale);
    const { doc, y: top } = start(
        __('pdf.monthly_title', { period: periodLabel }, locale),
        __('pdf.monthly_heading', {}, locale),
        `${user.name} · ${ucfirst(periodLabel)}`,
    );
    let y = top;

    for (const [currency, totals] of summary) {
        if (summary.size > 1) y = sectionHeading(doc, y, currency);

        y = statGrid(doc, y, [
            { label: __('pdf.income', {}, locale), value: format.money(totals.income.toFloat(), currency), color: GREEN },
            { label: __('pdf.expense', {}, locale), value: format.money(totals.expense.toFloat(), currency), color: RED },
            { label: __('pdf.savings', { rate: format.number(totals.savingsRate, 1) }, locale), value: format.money(totals.savings.toFloat(), currency) },
        ]);

        const lines = highlights.get(currency) ?? [];
        if (lines.length) {
            y = sectionHeading(doc, y, __('pdf.monthly_insights_heading', {}, locale));
            for (const line of lines) y = paragraph(doc, y, line, true);
        }

        y = sectionHeading(doc, y, __('pdf.expenses_by_category_heading', {}, locale));
        const rows = byCategory.get(currency) ?? [];
        if (!rows.length) {
            y = paragraph(doc, y + 4, __('pdf.no_expenses_this_period', {}, locale));
        } else {
            y = table(doc, y, [__('pdf.category', {}, locale), __('pdf.value', {}, locale), '%'], rows.map((row) => [
                row.category?.name ?? __('pdf.no_category', {}, locale),
                format.money(row.total.toFloat(), currency),
                `${format.number(row.percentage, 1)}%`,
            ]));
        }
    }

    return new Uint8Array(doc.output('arraybuffer'));
}

export function annualReportPdf(user: User, year: number, summary: Map<string, AnnualSummary>): Uint8Array {
    const locale = user.locale;
    const format: any = createFormat(user, locale);
    const { doc, y: top } = start(__('pdf.annual_title', { year }, locale), __('pdf.annual_heading', {}, locale), `${user.name} · ${year}`);
    let y = top;

    for (const [currency, totals] of summary) {
        if (summary.size > 1) y = sectionHeading(doc, y, currency);

        y = statGrid(doc, y, [
            { label: __('pdf.income_total', {}, locale), value: format.money(totals.income.toFloat(), currency), color: GREEN },
            { label: __('pdf.expense_total', {}, locale), value: format.money(totals.expense.toFloat(), currency), color: RED },
            { label: __('pdf.annual_savings', { rate: format.number(totals.savingsRate, 1) }, locale), value: format.money(totals.savings.toFloat(), currency) },
            { label: __('pdf.avg_monthly_expense', {}, locale), value: format.money(totals.avgMonthlyExpense.toFloat(), currency) },
        ]);

        if (totals.topCategory) {
            y = paragraph(doc, y, __('pdf.top_category', {
                category: totals.topCategory.category?.name ?? '',
                percentage: format.number(totals.topCategory.percentage, 1),
            }, locale));
        }
        if (totals.bestIncomeMonth) {
            y = paragraph(doc, y, __('pdf.best_income_month', {
                month: ucfirst(totals.bestIncomeMonth.label),
                amount: format.money(totals.bestIncomeMonth.income.toFloat(), currency),
            }, locale));
        }
        if (totals.worstExpenseMonth) {
            y = paragraph(doc, y, __('pdf.worst_expense_month', {
                month: ucfirst(totals.worstExpenseMonth.label),
                amount: format.money(totals.worstExpenseMonth.expense.toFloat(), currency),
            }, locale));
        }

        y = sectionHeading(doc, y + 6, __('pdf.monthly_comparison_heading', {}, locale));
        y = table(doc, y, [__('pdf.month', {}, locale), __('pdf.income', {}, locale), __('pdf.expense', {}, locale), __('pdf.savings_column', {}, locale)],
            totals.months.map((row) => [
                ucfirst(row.label),
                format.money(row.income.toFloat(), currency),
                format.money(row.expense.toFloat(), currency),
                format.money(row.savings.toFloat(), currency),
            ]));
    }

    return new Uint8Array(doc.output('arraybuffer'));
}

import { all, first, transaction as dbTransaction } from '../db/connection';
import { label } from '../enums';
import type { User } from '../models';
import { __, trans } from '../support/lang';
import { Money } from '../support/money';
import * as D from '../support/date';
import { createExpense, createIncome } from './transactions';

/**
 * TransactionImportService: parses, validates and imports a CSV of income/expense rows.
 * Rows are always written through the transaction service, exactly like manual entries.
 */

export const MAX_ROWS = 1000;

const EXTRA_COLUMN_ALIASES: Record<string, string> = { valor: 'amount', value: 'amount', time: 'time', hora: 'time' };
const REQUIRED_COLUMNS = ['date', 'account', 'category', 'type', 'amount'];

export class TransactionImportException extends Error {}

export interface RawRow {
    line: number;
    date: string | null;
    time: string | null;
    description: string | null;
    category: string | null;
    account: string | null;
    type: string | null;
    notes: string | null;
    amount: string | null;
}

export interface ResolvedRow {
    account_id: number;
    category_id: number;
    type: 'income' | 'expense';
    amount: string;
    date: string;
    time: string | null;
    description: string | null;
    notes: string | null;
}

export interface ValidatedRow {
    line: number;
    status: 'valid' | 'duplicate' | 'error';
    errors: string[];
    raw: RawRow;
    resolved: ResolvedRow | null;
}

/** fgetcsv-style parsing of the whole text: quoted fields, doubled quotes, newlines inside quotes. */
export function parseCsvLines(text: string, delimiter: string): string[][] {
    const rows: string[][] = [];
    let row: string[] = [];
    let field = '';
    let quoted = false;
    let i = 0;

    while (i < text.length) {
        const char = text[i];
        if (quoted) {
            if (char === '\\' && text[i + 1] === '"') {
                field += '\\"';
                i += 2;
                continue;
            }
            if (char === '"') {
                if (text[i + 1] === '"') {
                    field += '"';
                    i += 2;
                    continue;
                }
                quoted = false;
                i++;
                continue;
            }
            field += char;
            i++;
            continue;
        }
        if (char === '"' && field.trim() === '') {
            quoted = true;
            field = '';
            i++;
            continue;
        }
        if (char === delimiter) {
            row.push(field);
            field = '';
            i++;
            continue;
        }
        if (char === '\r' || char === '\n') {
            row.push(field);
            rows.push(row);
            row = [];
            field = '';
            if (char === '\r' && text[i + 1] === '\n') i++;
            i++;
            continue;
        }
        field += char;
        i++;
    }

    if (field !== '' || row.length) {
        row.push(field);
        rows.push(row);
    }

    return rows;
}

function stripBom(value: string): string {
    return value.startsWith('﻿') ? value.slice(1) : value;
}

function detectDelimiter(sampleLine: string): string {
    const count = (needle: string) => sampleLine.split(needle).length - 1;

    return count(';') > count(',') ? ';' : ',';
}

/** Str::of(x)->trim()->lower()->ascii(). */
function normalizeHeader(value: string): string {
    return value.trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}

function columnAliases(): Record<string, string> {
    const aliases: Record<string, string> = { ...EXTRA_COLUMN_ALIASES };
    for (const locale of ['en', 'es']) {
        const labels = (trans('messages.csv', locale) ?? {}) as Record<string, string>;
        for (const [field, labelText] of Object.entries(labels)) aliases[normalizeHeader(labelText)] = field;
    }

    return aliases;
}

export function parse(text: string): RawRow[] {
    const content = stripBom(text);
    const firstLine = content.split(/\r?\n/)[0] ?? '';
    if (firstLine.trim() === '') throw new TransactionImportException(__('messages.import.empty_file'));

    const delimiter = detectDelimiter(firstLine);
    const lines = parseCsvLines(content, delimiter);
    const header = lines.shift();
    if (!header) throw new TransactionImportException(__('messages.import.empty_file'));

    const aliases = columnAliases();
    const columnMap: Record<string, number> = {};
    header.forEach((cell, index) => {
        const key = aliases[normalizeHeader(String(cell))];
        if (key !== undefined) columnMap[key] = index;
    });

    const missing = REQUIRED_COLUMNS.filter((field) => columnMap[field] === undefined);
    if (missing.length) {
        throw new TransactionImportException(__('messages.import.missing_columns', {
            columns: missing.map((field) => __(`messages.csv.${field}`)).join(', '),
        }));
    }

    const column = (data: string[], field: string): string | null => {
        const index = columnMap[field];
        if (index === undefined || data[index] === undefined) return null;
        const valueText = String(data[index]).trim();

        return valueText === '' ? null : valueText;
    };

    const rows: RawRow[] = [];
    let line = 1;
    for (const data of lines) {
        line++;
        if (data.length === 1 && String(data[0]).trim() === '') continue;
        if (rows.length >= MAX_ROWS) throw new TransactionImportException(__('messages.import.too_many_rows', { max: MAX_ROWS }));

        rows.push({
            line,
            date: column(data, 'date'),
            time: column(data, 'time'),
            description: column(data, 'description'),
            category: column(data, 'category'),
            account: column(data, 'account'),
            type: column(data, 'type'),
            notes: column(data, 'notes'),
            amount: column(data, 'amount'),
        });
    }

    return rows;
}

function resolveType(raw: string | null): 'income' | 'expense' | null {
    const normalized = String(raw ?? '').trim().toLowerCase();
    if (normalized === 'ingreso' || normalized === 'income') return 'income';
    if (normalized === 'gasto' || normalized === 'expense') return 'expense';

    return null;
}

const isNumeric = (text: string) => /^\s*[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?\s*$/.test(text);

/** Accepts "1234.56", "1234", "1.234,56" (es) and "1,234.56" (en); null if unparseable or not positive. */
export function parseAmount(rawInput: string | null): string | null {
    let raw = String(rawInput ?? '').trim();
    if (raw === '') return null;

    if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(raw) || (raw.includes(',') && !raw.includes('.'))) {
        raw = raw.replaceAll('.', '').replace(',', '.');
    } else if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(raw)) {
        raw = raw.replaceAll(',', '');
    }

    if (!isNumeric(raw)) return null;
    const amount = Money.of(raw.trim());

    return amount.isPositive() ? amount.toDecimalString() : null;
}

/** Accepts "14:30", "14:30:15", "2:05 PM"; returns "H:i" or null. */
export function parseTime(rawInput: string | null): string | null {
    const raw = String(rawInput ?? '').trim();
    if (raw === '') return null;

    const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?$/.exec(raw);
    if (!match) return null;

    let hours = Number(match[1]);
    const minutes = Number(match[2]);
    const meridian = (match[4] ?? '').toLowerCase();

    if (minutes > 59 || (match[3] !== undefined && match[3] !== '' && Number(match[3]) > 59)) return null;

    if (meridian !== '') {
        if (hours < 1 || hours > 12) return null;
        hours = (hours % 12) + (meridian === 'pm' ? 12 : 0);
    } else if (hours > 23) {
        return null;
    }

    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

function parseDateValue(rawInput: string | null): string | null {
    const raw = String(rawInput ?? '').trim();
    if (raw === '') return null;

    let match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(raw);
    if (match) return validDate(Number(match[1]), Number(match[2]), Number(match[3]));

    match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw);
    if (match) return validDate(Number(match[3]), Number(match[2]), Number(match[1]));

    return null;
}

function validDate(year: number, month: number, day: number): string | null {
    if (month < 1 || month > 12 || day < 1 || day > D.daysInMonth(year, month)) return null;

    return D.make(year, month, day);
}

export function validateRows(user: User, rows: RawRow[]): ValidatedRow[] {
    const accounts = new Map<string, number>();
    for (const account of all<{ id: number; name: string }>('SELECT id, name FROM accounts WHERE user_id = ? AND deleted_at IS NULL', [user.id])) {
        accounts.set(account.name.trim().toLowerCase(), account.id);
    }
    const categories = new Map<string, number>();
    for (const category of all<{ id: number; name: string; type: string }>(
        'SELECT id, name, type FROM categories WHERE (user_id = ? OR user_id IS NULL) AND deleted_at IS NULL ORDER BY id',
        [user.id],
    )) {
        categories.set(`${category.type}|${category.name.trim().toLowerCase()}`, category.id);
    }

    return rows.map((row) => validateRow(user, row, accounts, categories));
}

function validateRow(user: User, row: RawRow, accounts: Map<string, number>, categories: Map<string, number>): ValidatedRow {
    const errors: string[] = [];

    const type = resolveType(row.type);
    if (type === null) errors.push(__('messages.import.invalid_type', { value: String(row.type ?? '') }));

    const accountId = accounts.get(String(row.account ?? '').trim().toLowerCase()) ?? null;
    if (accountId === null) errors.push(__('messages.import.account_not_found', { account: String(row.account ?? '') }));

    let categoryId: number | null = null;
    if (type !== null) {
        categoryId = categories.get(`${type}|${String(row.category ?? '').trim().toLowerCase()}`) ?? null;
        if (categoryId === null) {
            errors.push(__('messages.import.category_not_found', { category: String(row.category ?? ''), type: label('category_type', type) }));
        }
    }

    const amount = parseAmount(row.amount);
    if (amount === null) errors.push(__('messages.import.invalid_amount', { value: String(row.amount ?? '') }));

    const date = parseDateValue(row.date);
    if (date === null) errors.push(__('messages.import.invalid_date', { value: String(row.date ?? '') }));

    const time = parseTime(row.time ?? null);
    if ((row.time ?? null) !== null && time === null) errors.push(__('messages.import.invalid_time', { value: String(row.time) }));

    const description = row.description;
    if (description !== null && [...description].length > 255) errors.push(__('messages.import.description_too_long'));

    const notes = row.notes;
    if (notes !== null && [...notes].length > 2000) errors.push(__('messages.import.notes_too_long'));

    if (errors.length) return { line: row.line, status: 'error', errors, raw: row, resolved: null };

    const resolved: ResolvedRow = {
        account_id: accountId as number,
        category_id: categoryId as number,
        type: type as 'income' | 'expense',
        amount: amount as string,
        date: date as string,
        time,
        description,
        notes,
    };

    const duplicate = first(
        `SELECT 1 FROM transactions WHERE user_id = ? AND deleted_at IS NULL AND account_id = ? AND date = ? AND amount = ?
           AND ${description === null ? 'description IS NULL' : 'description = ?'} LIMIT 1`,
        [user.id, resolved.account_id, resolved.date, Money.of(resolved.amount).toCents(), ...(description === null ? [] : [description])],
    );

    return { line: row.line, status: duplicate ? 'duplicate' : 'valid', errors: [], raw: row, resolved };
}

/** Imports the given validated rows all-or-nothing, each through the transaction service. */
export function importRows(user: User, rows: ValidatedRow[]): { imported: number } {
    let imported = 0;
    dbTransaction(() => {
        for (const row of rows) {
            const data = row.resolved as ResolvedRow;
            if (data.type === 'income') createIncome(user, data);
            else createExpense(user, data);
            imported++;
        }
    });

    return { imported };
}

/** The downloadable template, with a BOM so Excel reads UTF-8. */
export function templateCsv(): string {
    const lines = [
        [__('messages.csv.date'), __('messages.csv.description'), __('messages.csv.category'), __('messages.csv.account'), __('messages.csv.type'), __('messages.csv.notes'), __('messages.csv.amount')],
        ['2026-08-01', __('messages.import.template_income_description'), __('messages.import.template_income_category'), __('messages.import.template_account_name'), label('transaction_type', 'income'), '', '3500000'],
        ['2026-08-03', __('messages.import.template_expense_description'), __('messages.import.template_expense_category'), __('messages.import.template_account_name'), label('transaction_type', 'expense'), __('messages.import.template_expense_notes'), '285000'],
    ];

    return '﻿' + lines.map(csvLine).join('\n') + '\n';
}

/** fputcsv(): quotes a field only when it needs it. */
export function csvLine(fields: (string | number | null | undefined)[]): string {
    return fields.map((field) => {
        const text = field === null || field === undefined ? '' : String(field);

        return /[",\n\r\t\\ ]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
    }).join(',');
}

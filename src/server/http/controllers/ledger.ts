import { all, first, placeholders, run, value } from '../../db/connection';
import { find, insert, restore, select, softDelete, tables, update, destroy as destroyRow } from '../../db/model';
import { ENUMS, accountIcon, isTransfer, label, options } from '../../enums';
import type { Account, Category, Transaction, User } from '../../models';
import { __ } from '../../support/lang';
import * as D from '../../support/date';
import { accountBalance } from '../../ledger/ledger';
import * as ledger from '../../ledger/transactions';
import * as importer from '../../ledger/import';
import { back, download, forbidden, inertia, json, notFound, type Handler, type Request } from '../kernel';
import { bool, filled, integer, user, userAccountExists, visibleCategoryExists } from '../support';
import { enumRule, validate } from '../validation';

/** Ledger controllers: transactions (and bulk actions), CSV import, accounts, categories and trash. */

const BULK_LIMIT = 2000;
const MAX_IDS = 500;
const PER_PAGE = 15;

// ---- Transactions -------------------------------------------------------------------------------

interface Filters {
    account?: unknown;
    category?: unknown;
    from?: unknown;
    to?: unknown;
    q?: unknown;
}

function only(input: Record<string, any>, keys: string[]): Record<string, any> {
    return Object.fromEntries(keys.filter((key) => key in input).map((key) => [key, input[key]]));
}

function filteredQuery(owner: User, type: string, filters: Filters): { where: string; params: unknown[] } {
    const clauses = ['t.user_id = ?', 't.deleted_at IS NULL'];
    const params: unknown[] = [owner.id];

    if (type === 'transfer') clauses.push(`t.type = 'transfer_out'`);
    else if (type !== 'all') {
        clauses.push('t.type = ?');
        params.push(type);
    }
    if (filled(filters.account)) {
        clauses.push('t.account_id = ?');
        params.push(Number(filters.account));
    }
    if (filled(filters.category)) {
        clauses.push('t.category_id = ?');
        params.push(Number(filters.category));
    }
    if (filled(filters.from)) {
        clauses.push('t.date >= ?');
        params.push(String(filters.from).slice(0, 10));
    }
    if (filled(filters.to)) {
        clauses.push('t.date <= ?');
        params.push(String(filters.to).slice(0, 10));
    }
    if (filled(filters.q)) {
        clauses.push('t.description LIKE ?');
        params.push(`%${String(filters.q)}%`);
    }

    return { where: clauses.join(' AND '), params };
}

const ORDER = 'ORDER BY t.date DESC, (t.time IS NULL) ASC, t.time DESC, t.id DESC';

function queryString(query: Record<string, any>, page: number): string {
    const params = new URLSearchParams();
    for (const [key, val] of Object.entries(query)) {
        if (key === 'page') continue;
        params.set(key, val === null || val === undefined ? '' : String(val));
    }
    params.set('page', String(page));

    return params.toString();
}

/** A LengthAwarePaginator as Laravel serializes it (links with Laravel's window of pages). */
function paginate<T>(items: T[], total: number, page: number, perPage: number, path: string, query: Record<string, any>) {
    const lastPage = Math.max(1, Math.ceil(total / perPage));
    const url = (n: number) => `${path}?${queryString(query, n)}`;
    const onEachSide = 3;
    const window = onEachSide * 2;

    let slider: (number | '...')[];
    if (lastPage < window + 8) {
        slider = range(1, lastPage);
    } else if (page <= window) {
        slider = [...range(1, window + 2), '...', lastPage - 1, lastPage];
    } else if (page > lastPage - window) {
        slider = [1, 2, '...', ...range(lastPage - (window + 2) + 1, lastPage)];
    } else {
        slider = [1, 2, '...', ...range(page - onEachSide, page + onEachSide), '...', lastPage - 1, lastPage];
    }

    const links = [
        { url: page > 1 ? url(page - 1) : null, label: '&laquo; Previous', page: page > 1 ? page - 1 : null, active: false },
        ...slider.map((entry) => (entry === '...'
            ? { url: null, label: '...', page: null, active: false }
            : { url: url(entry), label: String(entry), page: entry, active: entry === page })),
        { url: page < lastPage ? url(page + 1) : null, label: 'Next &raquo;', page: page < lastPage ? page + 1 : null, active: false },
    ];
    const from = total === 0 ? null : (page - 1) * perPage + 1;

    return {
        current_page: page,
        data: items,
        first_page_url: url(1),
        from,
        last_page: lastPage,
        last_page_url: url(lastPage),
        links,
        next_page_url: page < lastPage ? url(page + 1) : null,
        path,
        per_page: perPage,
        prev_page_url: page > 1 ? url(page - 1) : null,
        to: from === null ? null : from + items.length - 1,
        total,
    };
}

function range(start: number, end: number): number[] {
    return Array.from({ length: Math.max(0, end - start + 1) }, (_, i) => start + i);
}

type ListedRow = Transaction & {
    account_name: string; account_currency: string;
    category_name: string | null; category_icon: string | null; category_color: string | null; category_exists: number | null;
};

function transactionIndex(request: Request): ReturnType<Handler> {
    const owner = user(request);
    const type = request.params.type ?? 'all';
    const filters = only(request.query, ['account', 'category', 'from', 'to', 'q']);
    const { where, params } = filteredQuery(owner, type, filters);

    const total = Number(value(`SELECT COUNT(*) FROM transactions t WHERE ${where}`, params as never[]));
    const page = Math.max(1, integer(request.query.page, 1));
    const rows = select<ListedRow>(
        tables.transactions,
        `SELECT t.*, a.name AS account_name, a.currency AS account_currency,
                c.name AS category_name, c.icon AS category_icon, c.color AS category_color, c.id AS category_exists
         FROM transactions t JOIN accounts a ON a.id = t.account_id
         LEFT JOIN categories c ON c.id = t.category_id AND c.deleted_at IS NULL
         WHERE ${where} ${ORDER} LIMIT ? OFFSET ?`,
        [...params, PER_PAGE, (page - 1) * PER_PAGE] as never[],
    );

    const groups = [...new Set(rows.map((row) => row.transfer_group_id).filter(Boolean))] as string[];
    const counterparts = groups.length
        ? all<{ id: number; transfer_group_id: string; name: string }>(
            `SELECT t.id, t.transfer_group_id, a.name FROM transactions t JOIN accounts a ON a.id = t.account_id
             WHERE t.deleted_at IS NULL AND t.transfer_group_id IN (${placeholders(groups)})`,
            groups,
        )
        : [];

    const data = rows.map((row) => ({
        id: row.id,
        type: row.type,
        date: row.date,
        time: row.time ? row.time.slice(0, 5) : null,
        description: row.description,
        notes: row.notes,
        amount: row.amount.toFloat(),
        paymentMethod: row.payment_method,
        account: { id: row.account_id, name: row.account_name, currency: row.account_currency },
        category: row.category_exists ? { id: row.category_id, name: row.category_name, icon: row.category_icon, color: row.category_color } : null,
        counterpartAccount: counterparts.find((other) => other.transfer_group_id === row.transfer_group_id && other.id !== row.id)?.name ?? null,
    }));

    return inertia('Transactions/Index', {
        typeFilter: type,
        transactions: paginate(data, total, page, PER_PAGE, request.path, request.query),
        accounts: all('SELECT id, name FROM accounts WHERE user_id = ? AND deleted_at IS NULL ORDER BY name COLLATE NOCASE, id', [owner.id]),
        categories: all('SELECT id, name, type FROM categories WHERE (user_id = ? OR user_id IS NULL) AND deleted_at IS NULL ORDER BY name COLLATE NOCASE, id', [owner.id]),
        filters,
    });
}

const bulkRules = {
    ids: ['required_without:all_matching', 'array', `max:${MAX_IDS}`],
    'ids.*': ['integer'],
    all_matching: ['nullable', 'boolean'],
    type: ['nullable', 'in:all,income,expense,transfer'],
    filters: ['nullable', 'array'],
    'filters.account': ['nullable', 'integer'],
    'filters.category': ['nullable', 'integer'],
    'filters.from': ['nullable', 'date'],
    'filters.to': ['nullable', 'date'],
    'filters.q': ['nullable', 'string', 'max:255'],
};

function bulkSelection(owner: User, input: Record<string, any>): Transaction[] {
    if (bool(input.all_matching)) {
        const { where, params } = filteredQuery(owner, input.type ?? 'all', (input.filters ?? {}) as Filters);

        return select<Transaction>(tables.transactions, `SELECT t.* FROM transactions t WHERE ${where} ${ORDER} LIMIT ?`, [...params, BULK_LIMIT] as never[]);
    }

    const ids = ((input.ids ?? []) as unknown[]).map(Number);
    if (!ids.length) return [];

    return select<Transaction>(
        tables.transactions,
        `SELECT * FROM transactions WHERE user_id = ? AND deleted_at IS NULL AND id IN (${placeholders(ids)}) ORDER BY id`,
        [owner.id, ...ids],
    );
}

function simpleRules(owner: User) {
    return {
        account_id: ['required', 'integer', userAccountExists(owner)],
        category_id: ['required', 'integer', visibleCategoryExists(owner)],
        amount: ['required', 'numeric', 'gt:0'],
        date: ['required', 'date'],
        time: ['nullable', 'date_format:H:i'],
        description: ['nullable', 'string', 'max:255'],
        notes: ['nullable', 'string', 'max:2000'],
        payment_method: ['nullable', enumRule(ENUMS.payment_method)],
    };
}

function transferRules(owner: User) {
    return {
        type: ['required', 'in:transfer'],
        from_account_id: ['required', 'integer', 'different:to_account_id', userAccountExists(owner)],
        to_account_id: ['required', 'integer', userAccountExists(owner)],
        amount: ['required', 'numeric', 'gt:0'],
        date: ['required', 'date'],
        time: ['nullable', 'date_format:H:i'],
        description: ['nullable', 'string', 'max:255'],
        notes: ['nullable', 'string', 'max:2000'],
    };
}

function ownTransaction(request: Request, key = 'transaction'): Transaction {
    return ledger.findTransaction(user(request), request.params[key]) ?? notFound();
}

const transactionHandlers: Record<string, Handler> = {
    'App/Modules/Ledger/Http/Controllers/TransactionController@index': transactionIndex,

    'App/Modules/Ledger/Http/Controllers/TransactionController@store': (request) => {
        const owner = user(request);
        if (request.input.type === 'transfer') {
            ledger.createTransfer(owner, validate(request.input, transferRules(owner)) as ledger.TransferData);
        } else {
            const data = validate(request.input, { type: ['required', 'in:income,expense'], ...simpleRules(owner) });
            if (data.type === 'income') ledger.createIncome(owner, data as ledger.SimpleData);
            else ledger.createExpense(owner, data as ledger.SimpleData);
        }

        return back({ success: __('transactions.saved') });
    },

    'App/Modules/Ledger/Http/Controllers/TransactionController@update': (request) => {
        const owner = user(request);
        const transaction = ownTransaction(request);

        if (isTransfer(transaction.type)) {
            const data = validate(request.input, {
                amount: ['required', 'numeric', 'gt:0'],
                date: ['required', 'date'],
                time: ['nullable', 'date_format:H:i'],
                description: ['nullable', 'string', 'max:255'],
                notes: ['nullable', 'string', 'max:2000'],
            });
            ledger.updateTransfer(transaction, data as ledger.TransferData);
        } else {
            ledger.updateSimple(transaction, validate(request.input, simpleRules(owner)) as ledger.SimpleData);
        }

        return back({ success: __('transactions.saved') });
    },

    'App/Modules/Ledger/Http/Controllers/TransactionController@destroy': (request) => {
        ledger.deleteTransaction(ownTransaction(request));

        return back({ success: __('transactions.deleted') });
    },

    'App/Modules/Ledger/Http/Controllers/TransactionController@bulkDestroy': (request) => {
        const owner = user(request);
        const input = validate(request.input, bulkRules);
        const deleted: number[] = [];

        for (const transaction of bulkSelection(owner, input)) {
            const fresh = ledger.findTransaction(owner, transaction.id);
            if (!fresh) continue;
            const legs = ledger.legIds(fresh);
            ledger.deleteTransaction(fresh);
            deleted.push(...legs);
        }

        const unique = [...new Set(deleted)];

        return back({
            success: __('transactions.bulk_deleted', { count: unique.length }),
            undo: unique.length ? { url: '/finances/transactions/bulk-restore', ids: unique } : null,
        });
    },

    'App/Modules/Ledger/Http/Controllers/TransactionController@bulkRestore': (request) => {
        const owner = user(request);
        const { ids } = validate(request.input, { ids: ['required', 'array', `max:${MAX_IDS}`], 'ids.*': ['integer'] });
        let restored = 0;

        const numbers = (ids as unknown[]).map(Number);
        for (const transaction of select<Transaction>(
            tables.transactions,
            `SELECT * FROM transactions WHERE user_id = ? AND deleted_at IS NOT NULL AND id IN (${placeholders(numbers)}) ORDER BY id`,
            [owner.id, ...numbers],
        )) {
            const current = find<Transaction>(tables.transactions, transaction.id, { onlyTrashed: true });
            if (!current) continue;
            ledger.restoreTransaction(current);
            restored++;
        }

        return back({ success: __('transactions.bulk_restored', { count: restored }) });
    },

    'App/Modules/Ledger/Http/Controllers/TransactionController@bulkUpdate': (request) => {
        const owner = user(request);
        const input = validate(request.input, {
            ...bulkRules,
            category_id: ['nullable', 'integer', 'required_without:account_id', visibleCategoryExists(owner)],
            account_id: ['nullable', 'integer', 'required_without:category_id', userAccountExists(owner)],
        });

        const category = filled(input.category_id) ? find<Category>(tables.categories, Number(input.category_id)) : null;
        const accountId = filled(input.account_id) ? Number(input.account_id) : null;
        let changed = 0;

        for (const transaction of bulkSelection(owner, input)) {
            const fresh = find<Transaction>(tables.transactions, transaction.id) as Transaction;
            if (ledger.reassign(fresh, accountId, category)) changed++;
        }

        return back({ success: __('transactions.bulk_updated', { count: changed }) });
    },

    'App/Modules/Ledger/Http/Controllers/TransactionController@formOptions': (request) => {
        const owner = user(request);

        return json({
            accounts: all('SELECT id, name FROM accounts WHERE user_id = ? AND deleted_at IS NULL AND is_active = 1 ORDER BY name COLLATE NOCASE, id', [owner.id]),
            expenseCategories: all(`SELECT id, name FROM categories WHERE (user_id = ? OR user_id IS NULL) AND deleted_at IS NULL AND type = 'expense' ORDER BY name COLLATE NOCASE, id`, [owner.id]),
            incomeCategories: all(`SELECT id, name FROM categories WHERE (user_id = ? OR user_id IS NULL) AND deleted_at IS NULL AND type = 'income' ORDER BY name COLLATE NOCASE, id`, [owner.id]),
        });
    },

    'App/Modules/Ledger/Http/Controllers/TransactionController@editData': (request) => {
        const transaction = ownTransaction(request);

        if (isTransfer(transaction.type)) {
            const other = select<Transaction>(
                tables.transactions,
                'SELECT * FROM transactions WHERE transfer_group_id = ? AND id != ? AND deleted_at IS NULL LIMIT 1',
                [transaction.transfer_group_id, transaction.id],
            )[0] ?? null;
            const out = transaction.type === 'transfer_out' ? transaction : other;
            const into = transaction.type === 'transfer_in' ? transaction : other;

            return json({
                id: transaction.id,
                type: 'transfer',
                from_account_id: out?.account_id ?? null,
                to_account_id: into?.account_id ?? null,
                amount: transaction.amount.toFloat(),
                date: transaction.date,
                time: transaction.time ? transaction.time.slice(0, 5) : null,
                description: transaction.description,
                notes: transaction.notes,
            });
        }

        return json({
            id: transaction.id,
            type: transaction.type,
            account_id: transaction.account_id,
            category_id: transaction.category_id,
            amount: transaction.amount.toFloat(),
            date: transaction.date,
            time: transaction.time ? transaction.time.slice(0, 5) : null,
            description: transaction.description,
            notes: transaction.notes,
            payment_method: transaction.payment_method,
        });
    },

    // ---- CSV import ----------------------------------------------------------------------------
    'App/Modules/Ledger/Http/Controllers/TransactionImportController@create': () => inertia('Transactions/Import'),

    'App/Modules/Ledger/Http/Controllers/TransactionImportController@parse': async (request) => {
        const file = request.files.file;
        if (!file) return json({ message: 'The file field is required.', errors: { file: ['The file field is required.'] } }, 422);
        if (file.size > 2048 * 1024) return json({ message: 'The file field must not be greater than 2048 kilobytes.', errors: { file: ['The file field must not be greater than 2048 kilobytes.'] } }, 422);

        let rows: importer.RawRow[];
        try {
            rows = importer.parse(await file.text());
        } catch (error) {
            if (error instanceof importer.TransactionImportException) return json({ error: error.message }, 422);
            throw error;
        }
        if (!rows.length) return json({ error: __('messages.import.empty_file') }, 422);

        return json({
            rows: importer.validateRows(user(request), rows).map((row) => ({ line: row.line, status: row.status, errors: row.errors, raw: row.raw })),
        });
    },

    'App/Modules/Ledger/Http/Controllers/TransactionImportController@store': (request) => {
        const owner = user(request);
        validate(request.input, { rows: ['required', 'array'], 'rows.*.line': ['required', 'integer'], include_duplicates: ['boolean'] });

        const revalidated = importer.validateRows(owner, request.input.rows as importer.RawRow[]);
        const includeDuplicates = bool(request.input.include_duplicates);
        const toImport = revalidated.filter((row) => row.status === 'valid' || (row.status === 'duplicate' && includeDuplicates));
        const result = importer.importRows(owner, toImport);

        return json({
            imported: result.imported,
            skipped: revalidated.filter((row) => row.status === 'error').length,
            duplicateSkipped: includeDuplicates ? 0 : revalidated.filter((row) => row.status === 'duplicate').length,
        });
    },

    'App/Modules/Ledger/Http/Controllers/TransactionImportTemplateController@__invoke': () => download('transaction-import-template.csv', 'text/csv', importer.templateCsv()),
};

// ---- Accounts --------------------------------------------------------------------------------------

function accountRules() {
    return {
        name: ['required', 'string', 'max:255'],
        type: ['required', enumRule(ENUMS.account_type)],
        institution: ['nullable', 'string', 'max:255'],
        initial_balance: ['required', 'numeric'],
        currency: ['required', 'string', 'size:3'],
        yield_rate: ['nullable', 'numeric', 'min:0', 'max:1000'],
        yield_compounding: ['nullable', enumRule(ENUMS.yield_compounding)],
        color: ['required', 'string', 'max:7'],
        masked_number: ['nullable', 'string', 'max:32'],
        is_active: ['boolean'],
        notes: ['nullable', 'string', 'max:2000'],
    };
}

function accountAttributes(data: Record<string, any>) {
    const attributes: Record<string, any> = { ...data };
    if ('yield_rate' in attributes) attributes.yield_rate = attributes.yield_rate === null ? null : Number(attributes.yield_rate).toFixed(4);
    if ('yield_compounding' in attributes && attributes.yield_compounding === null) delete attributes.yield_compounding;
    if ('is_active' in attributes) attributes.is_active = bool(attributes.is_active);

    return attributes;
}

function ownAccount(request: Request): Account {
    return select<Account>(tables.accounts, 'SELECT * FROM accounts WHERE id = ? AND user_id = ? AND deleted_at IS NULL', [request.params.account, user(request).id])[0] ?? notFound();
}

const accountHandlers: Record<string, Handler> = {
    'App/Modules/Ledger/Http/Controllers/AccountController@index': (request) => {
        const owner = user(request);
        const accounts = select<Account>(
            tables.accounts,
            'SELECT * FROM accounts WHERE user_id = ? AND deleted_at IS NULL ORDER BY is_active DESC, name COLLATE NOCASE, id',
            [owner.id],
        ).map((account) => ({
            id: account.id,
            name: account.name,
            type: account.type,
            typeLabel: label('account_type', account.type),
            icon: accountIcon(account.type),
            institution: account.institution,
            initial_balance: account.initial_balance.toFloat(),
            currency: account.currency,
            yield_rate: account.yield_rate !== null ? Number(account.yield_rate) : null,
            yield_compounding: account.yield_compounding,
            color: account.color,
            masked_number: account.masked_number,
            is_active: account.is_active,
            notes: account.notes,
            balance: accountBalance(account).toFloat(),
        }));

        return inertia('Accounts/Index', {
            accounts,
            yieldCompoundings: options('yield_compounding'),
            accountTypes: options('account_type'),
        });
    },

    'App/Modules/Ledger/Http/Controllers/AccountController@store': (request) => {
        const data = validate(request.input, accountRules());
        insert(tables.accounts, { ...accountAttributes(data), user_id: user(request).id });

        return back({ success: __('accounts.saved') });
    },

    'App/Modules/Ledger/Http/Controllers/AccountController@update': (request) => {
        const account = ownAccount(request);
        update(tables.accounts, account.id, accountAttributes(validate(request.input, accountRules())));

        return back({ success: __('accounts.saved') });
    },

    'App/Modules/Ledger/Http/Controllers/AccountController@destroy': (request) => {
        const account = ownAccount(request);
        const used = first('SELECT 1 FROM transactions WHERE account_id = ? AND deleted_at IS NULL LIMIT 1', [account.id])
            || first('SELECT 1 FROM recurring_transactions WHERE account_id = ? LIMIT 1', [account.id]);

        if (used) {
            update(tables.accounts, account.id, { is_active: false });

            return back({ warning: __('accounts.archived') });
        }

        softDelete(tables.accounts, account.id);

        return back({ success: __('accounts.deleted') });
    },
};

// ---- Categories -------------------------------------------------------------------------------------

const ICON_CHOICES = [
    'tag', 'banknotes', 'wallet', 'home', 'cog', 'flag', 'document-chart-bar',
    'arrow-path', 'arrows-right-left', 'adjustments', 'exclamation-triangle',
    'arrow-down-circle', 'arrow-up-circle', 'arrow-trending-up', 'calendar',
];

function ownEditableCategory(request: Request): Category {
    const category = select<Category>(
        tables.categories,
        'SELECT * FROM categories WHERE id = ? AND (user_id = ? OR user_id IS NULL) AND deleted_at IS NULL',
        [request.params.category, user(request).id],
    )[0] ?? notFound();
    if (category.is_system || category.user_id !== user(request).id) forbidden();

    return category;
}

function categoryUsed(categoryId: number, withTrashed = false): boolean {
    return first(`SELECT 1 FROM transactions WHERE category_id = ? ${withTrashed ? '' : 'AND deleted_at IS NULL'} LIMIT 1`, [categoryId]) !== undefined;
}

const categoryHandlers: Record<string, Handler> = {
    'App/Modules/Ledger/Http/Controllers/CategoryController@index': (request) => {
        const owner = user(request);
        const categories = select<Category>(
            tables.categories,
            'SELECT * FROM categories WHERE (user_id = ? OR user_id IS NULL) AND deleted_at IS NULL ORDER BY name COLLATE NOCASE, id',
            [owner.id],
        ).map((category) => ({
            id: category.id,
            name: category.name,
            type: category.type,
            icon: category.icon,
            color: category.color,
            is_system: category.is_system,
            editable: !category.is_system && category.user_id === owner.id,
        }));

        return inertia('Categories/Index', {
            expenseCategories: categories.filter((category) => category.type === 'expense'),
            incomeCategories: categories.filter((category) => category.type === 'income'),
            iconChoices: ICON_CHOICES,
        });
    },

    'App/Modules/Ledger/Http/Controllers/CategoryController@store': (request) => {
        const data = validate(request.input, {
            name: ['required', 'string', 'max:255'],
            type: ['required', enumRule(ENUMS.category_type)],
            icon: ['required', 'string', 'max:32'],
            color: ['required', 'string', 'max:7'],
        });
        insert(tables.categories, { ...data, user_id: user(request).id, is_system: false });

        return back({ success: __('categories.saved') });
    },

    'App/Modules/Ledger/Http/Controllers/CategoryController@update': (request) => {
        const category = ownEditableCategory(request);
        update(tables.categories, category.id, validate(request.input, {
            name: ['required', 'string', 'max:255'],
            icon: ['required', 'string', 'max:32'],
            color: ['required', 'string', 'max:7'],
        }));

        return back({ success: __('categories.saved') });
    },

    'App/Modules/Ledger/Http/Controllers/CategoryController@destroy': (request) => {
        const category = ownEditableCategory(request);
        if (categoryUsed(category.id)) return back({ error: __('categories.has_transactions') });

        softDelete(tables.categories, category.id);

        return back({ success: __('categories.deleted') });
    },

    'App/Modules/Ledger/Http/Controllers/CategoryController@bulkDestroy': (request) => {
        const owner = user(request);
        const { ids } = validate(request.input, { ids: ['required', 'array', 'min:1', `max:${MAX_IDS}`], 'ids.*': ['integer'] });
        const numbers = (ids as unknown[]).map(Number);
        let deleted = 0;
        let skipped = 0;

        for (const category of select<Category>(
            tables.categories,
            `SELECT * FROM categories WHERE (user_id = ? OR user_id IS NULL) AND deleted_at IS NULL AND id IN (${placeholders(numbers)}) ORDER BY id`,
            [owner.id, ...numbers],
        )) {
            if (category.is_system || category.user_id !== owner.id) forbidden();
            if (categoryUsed(category.id)) {
                skipped++;
                continue;
            }
            softDelete(tables.categories, category.id);
            deleted++;
        }

        if (skipped > 0) {
            return back({ [deleted > 0 ? 'success' : 'error']: __('categories.bulk_deleted', { count: deleted, skipped }) });
        }

        return back({ success: __('messages.bulk.deleted', { count: deleted }) });
    },
};

// ---- Trash ----------------------------------------------------------------------------------------

function trashedTransaction(request: Request): Transaction {
    return ledger.findTransaction(user(request), request.params.id, { onlyTrashed: true }) ?? notFound();
}

function trashedAccount(request: Request): Account {
    return select<Account>(tables.accounts, 'SELECT * FROM accounts WHERE id = ? AND user_id = ? AND deleted_at IS NOT NULL', [request.params.id, user(request).id])[0] ?? notFound();
}

function trashedCategory(request: Request): Category {
    const category = select<Category>(
        tables.categories,
        'SELECT * FROM categories WHERE id = ? AND (user_id = ? OR user_id IS NULL) AND deleted_at IS NOT NULL',
        [request.params.id, user(request).id],
    )[0] ?? notFound();
    if (category.is_system || category.user_id !== user(request).id) forbidden();

    return category;
}

const trashHandlers: Record<string, Handler> = {
    'App/Modules/Ledger/Http/Controllers/TrashController@index': (request) => {
        const owner = user(request);

        return inertia('Trash/Index', {
            transactions: all<any>(
                `SELECT t.id, t.type, t.description, t.amount, t.date, t.deleted_at, a.name AS account, a.currency AS currency, c.name AS category
                 FROM transactions t LEFT JOIN accounts a ON a.id = t.account_id AND a.deleted_at IS NULL
                 LEFT JOIN categories c ON c.id = t.category_id AND c.deleted_at IS NULL
                 WHERE t.user_id = ? AND t.deleted_at IS NOT NULL ORDER BY t.deleted_at DESC, t.id DESC LIMIT 200`,
                [owner.id],
            ).map((row) => ({
                id: row.id,
                type: row.type,
                description: row.description,
                amount: row.amount / 100,
                currency: row.currency ?? null,
                date: row.date,
                account: row.account ?? null,
                category: row.category ?? null,
                deletedAt: D.iso8601(row.deleted_at),
            })),
            accounts: select<Account>(tables.accounts, 'SELECT * FROM accounts WHERE user_id = ? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC, id DESC', [owner.id])
                .map((account) => ({ id: account.id, name: account.name, currency: account.currency, deletedAt: D.iso8601(account.deleted_at) })),
            categories: select<Category>(tables.categories, 'SELECT * FROM categories WHERE user_id = ? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC, id DESC', [owner.id])
                .map((category) => ({ id: category.id, name: category.name, type: category.type, deletedAt: D.iso8601(category.deleted_at) })),
        });
    },

    'App/Modules/Ledger/Http/Controllers/TrashController@restoreTransaction': (request) => {
        ledger.restoreTransaction(trashedTransaction(request));

        return back({ success: __('trash.restored') });
    },

    'App/Modules/Ledger/Http/Controllers/TrashController@purgeTransaction': (request) => {
        ledger.forceDeleteTransaction(trashedTransaction(request));

        return back({ success: __('trash.purged') });
    },

    'App/Modules/Ledger/Http/Controllers/TrashController@restoreAccount': (request) => {
        restore(tables.accounts, trashedAccount(request).id);

        return back({ success: __('trash.restored') });
    },

    'App/Modules/Ledger/Http/Controllers/TrashController@purgeAccount': (request) => {
        const account = trashedAccount(request);
        if (first('SELECT 1 FROM transactions WHERE account_id = ? LIMIT 1', [account.id]) || first('SELECT 1 FROM recurring_transactions WHERE account_id = ? LIMIT 1', [account.id])) {
            return back({ error: __('trash.still_used') });
        }
        destroyRow(tables.accounts, account.id);

        return back({ success: __('trash.purged') });
    },

    'App/Modules/Ledger/Http/Controllers/TrashController@restoreCategory': (request) => {
        restore(tables.categories, trashedCategory(request).id);

        return back({ success: __('trash.restored') });
    },

    'App/Modules/Ledger/Http/Controllers/TrashController@purgeCategory': (request) => {
        const category = trashedCategory(request);
        if (categoryUsed(category.id, true) || first('SELECT 1 FROM recurring_transactions WHERE category_id = ? LIMIT 1', [category.id])) {
            return back({ error: __('trash.still_used') });
        }
        destroyRow(tables.categories, category.id);

        return back({ success: __('trash.purged') });
    },
};

export const ledgerHandlers: Record<string, Handler> = {
    ...transactionHandlers,
    ...accountHandlers,
    ...categoryHandlers,
    ...trashHandlers,
};

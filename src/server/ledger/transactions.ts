import { all, transaction as dbTransaction } from '../db/connection';
import { destroy, find, insert, restore as restoreRow, select, softDelete, tables, update } from '../db/model';
import { dispatch } from '../events';
import { isTransfer } from '../enums';
import type { Account, Category, Transaction, User } from '../models';
import { Money } from '../support/money';
import { findAccount } from './ledger';

/**
 * TransactionService: owns every write to the ledger, keeps both legs of a transfer in
 * step, and announces changes (TransactionsMutated, IncomeRecorded, IncomeRemoved).
 */

export interface SimpleData {
    account_id: number | string;
    category_id: number | string | null;
    amount: string | number | Money;
    date: string;
    time?: string | null;
    description?: string | null;
    notes?: string | null;
    payment_method?: string | null;
}

export interface TransferData {
    from_account_id: number | string;
    to_account_id: number | string;
    amount: string | number;
    date: string;
    time?: string | null;
    description?: string | null;
    notes?: string | null;
}

function userOf(transaction: Transaction): User {
    return find<User>(tables.users, transaction.user_id) as User;
}

function accountOf(transaction: Transaction): Account {
    return find<Account>(tables.accounts, transaction.account_id, { withTrashed: true }) as Account;
}

export function findTransaction(user: User, id: number | string, options: { withTrashed?: boolean; onlyTrashed?: boolean } = {}): Transaction | null {
    const transaction = find<Transaction>(tables.transactions, id, options);

    return transaction && transaction.user_id === user.id ? transaction : null;
}

function announce(user: User, accounts: Account[]): void {
    const unique = new Map<number, Account>();
    for (const account of accounts) if (account) unique.set(account.id, account);
    dispatch('TransactionsMutated', { user, accounts: [...unique.values()] });
}

function announceIncome(transaction: Transaction): void {
    if (transaction.type !== 'income') return;
    const account = accountOf(transaction);
    dispatch('IncomeRecorded', {
        user: userOf(transaction),
        transactionId: transaction.id,
        accountId: transaction.account_id,
        amount: transaction.amount,
        currency: account.currency,
        date: transaction.date,
    });
}

function createSimple(user: User, type: 'income' | 'expense', data: SimpleData): Transaction {
    const transaction = insert<Transaction>(tables.transactions, {
        user_id: user.id,
        account_id: Number(data.account_id),
        type,
        category_id: data.category_id === null ? null : Number(data.category_id),
        amount: Money.of(data.amount as string),
        date: String(data.date).slice(0, 10),
        time: data.time ?? null,
        description: data.description ?? null,
        notes: data.notes ?? null,
        payment_method: data.payment_method ?? null,
        is_recurring_generated: false,
    });

    announce(user, [accountOf(transaction)]);
    announceIncome(transaction);

    return transaction;
}

export function createIncome(user: User, data: SimpleData): Transaction {
    return createSimple(user, 'income', data);
}

export function createExpense(user: User, data: SimpleData): Transaction {
    return createSimple(user, 'expense', data);
}

/** RecordsTransactions::record(): the only way other modules create a transaction. */
export function record(user: User, type: string, data: SimpleData): number {
    if (type === 'income') return createIncome(user, data).id;
    if (type === 'expense') return createExpense(user, data).id;

    throw new Error('Only income and expense can be recorded this way.');
}

export function recordRecurring(user: User, type: string, data: SimpleData, recurringTransactionId: number): void {
    const transaction = type === 'income' ? createIncome(user, data) : createExpense(user, data);
    update(tables.transactions, transaction.id, { is_recurring_generated: true, recurring_transaction_id: recurringTransactionId });
}

export function forget(user: User, transactionId: number): void {
    const transaction = findTransaction(user, transactionId);
    if (transaction) deleteTransaction(transaction);
}

export function createTransfer(user: User, data: TransferData): [Transaction, Transaction] {
    return dbTransaction(() => {
        const groupId = crypto.randomUUID();
        const amount = Money.of(data.amount);
        const common = {
            user_id: user.id,
            category_id: null,
            amount,
            date: String(data.date).slice(0, 10),
            time: data.time ?? null,
            description: data.description ?? null,
            notes: data.notes ?? null,
            transfer_group_id: groupId,
            is_recurring_generated: false,
        };
        const out = insert<Transaction>(tables.transactions, { ...common, account_id: Number(data.from_account_id), type: 'transfer_out' });
        const into = insert<Transaction>(tables.transactions, { ...common, account_id: Number(data.to_account_id), type: 'transfer_in' });

        announce(user, [accountOf(out), accountOf(into)]);

        return [out, into];
    });
}

export function updateSimple(transaction: Transaction, data: SimpleData): Transaction {
    const user = userOf(transaction);
    const affected = [accountOf(transaction)];
    const isIncome = transaction.type === 'income';

    if (isIncome) dispatch('IncomeRemoved', { user, transactionId: transaction.id });

    update(tables.transactions, transaction.id, {
        account_id: Number(data.account_id),
        category_id: data.category_id === null ? null : Number(data.category_id),
        amount: Money.of(data.amount as string),
        date: String(data.date).slice(0, 10),
        time: data.time ?? null,
        description: data.description ?? null,
        notes: data.notes ?? null,
        payment_method: data.payment_method ?? null,
    });

    const fresh = find<Transaction>(tables.transactions, transaction.id, { withTrashed: true }) as Transaction;
    if (fresh.account_id !== transaction.account_id) affected.push(accountOf(fresh));

    announce(user, affected);
    if (isIncome) announceIncome(fresh);

    return fresh;
}

function sibling(transaction: Transaction, options: { trashed?: boolean } = {}): Transaction | null {
    if (!transaction.transfer_group_id) return null;

    return select<Transaction>(
        tables.transactions,
        `SELECT * FROM transactions WHERE transfer_group_id = ? AND id != ? AND deleted_at IS ${options.trashed ? 'NOT NULL' : 'NULL'} LIMIT 1`,
        [transaction.transfer_group_id, transaction.id],
    )[0] ?? null;
}

/** Transfers only change amount, date, time and text: moving accounts means deleting and re-creating. */
export function updateTransfer(transaction: Transaction, data: Omit<TransferData, 'from_account_id' | 'to_account_id'>): void {
    dbTransaction(() => {
        const other = sibling(transaction);
        if (!other) throw new Error('Transfer counterpart not found.');

        const attributes = {
            amount: Money.of(data.amount),
            date: String(data.date).slice(0, 10),
            time: data.time ?? null,
            description: data.description ?? null,
            notes: data.notes ?? null,
        };
        update(tables.transactions, transaction.id, attributes);
        update(tables.transactions, other.id, attributes);

        announce(userOf(transaction), [accountOf(transaction), accountOf(other)]);
    });
}

export function deleteTransaction(transaction: Transaction): void {
    dbTransaction(() => {
        const affected = [accountOf(transaction)];

        if (isTransfer(transaction.type) && transaction.transfer_group_id) {
            const other = sibling(transaction);
            if (other) {
                affected.push(accountOf(other));
                softDelete(tables.transactions, other.id);
            }
        }

        softDelete(tables.transactions, transaction.id);

        const user = userOf(transaction);
        if (transaction.type === 'income') dispatch('IncomeRemoved', { user, transactionId: transaction.id });

        announce(user, affected);
    });
}

/**
 * Moves a simple transaction to another account and/or category; transfers and a category of the
 * wrong kind are left alone. Returns whether anything changed.
 */
export function reassign(transaction: Transaction, accountId: number | null, category: Category | null): boolean {
    if (isTransfer(transaction.type)) return false;

    if (category !== null && category.type !== transaction.type) category = null;

    const newAccountId = accountId ?? transaction.account_id;
    const newCategoryId = category?.id ?? transaction.category_id;

    if (newAccountId === transaction.account_id && newCategoryId === transaction.category_id) return false;

    updateSimple(transaction, {
        account_id: newAccountId,
        category_id: newCategoryId,
        amount: transaction.amount.toDecimalString(),
        date: transaction.date,
        time: transaction.time,
        description: transaction.description,
        notes: transaction.notes,
        payment_method: transaction.payment_method,
    });

    return true;
}

function trashedLegs(transaction: Transaction): Transaction[] {
    if (isTransfer(transaction.type) && transaction.transfer_group_id) {
        return select<Transaction>(
            tables.transactions,
            'SELECT * FROM transactions WHERE transfer_group_id = ? AND deleted_at IS NOT NULL',
            [transaction.transfer_group_id],
        );
    }

    return [transaction];
}

/** Brings a deleted transaction (and the other leg of a transfer) back. */
export function restoreTransaction(transaction: Transaction): void {
    dbTransaction(() => {
        const legs = trashedLegs(transaction);
        for (const leg of legs) restoreRow(tables.transactions, leg.id);

        announce(userOf(transaction), legs.map(accountOf));

        for (const leg of legs) {
            if (leg.type === 'income') announceIncome(find<Transaction>(tables.transactions, leg.id) as Transaction);
        }
    });
}

/** Removes a deleted transaction (and the other leg of a transfer) for good. */
export function forceDeleteTransaction(transaction: Transaction): void {
    dbTransaction(() => {
        for (const leg of trashedLegs(transaction)) destroy(tables.transactions, leg.id);
    });
}

/** Ids of both legs (or just the one) for undo after a bulk delete. */
export function legIds(transaction: Transaction): number[] {
    if (isTransfer(transaction.type) && transaction.transfer_group_id) {
        return all<{ id: number }>('SELECT id FROM transactions WHERE transfer_group_id = ? AND deleted_at IS NULL', [transaction.transfer_group_id]).map((row) => row.id);
    }

    return [transaction.id];
}

export { findAccount };

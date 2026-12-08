import { run, transaction as dbTransaction } from '../db/connection';
import { find, select, selectOne, tables, update } from '../db/model';
import type { Bucket, RecurringTransaction, User, WishlistItem } from '../models';
import { frequencyAddTo } from '../enums';
import * as D from '../support/date';
import { Money } from '../support/money';
import { forget, record, recordRecurring } from '../ledger/transactions';
import { available, complete, credit, isCompletedOn, reopen } from './buckets';

/**
 * WishlistService: buying an item records the real expense and spends from its bucket in one
 * step, undone together. RecurringTransactionService: materializes due recurring templates.
 */

export function findWishlistItem(user: User, id: number | string): WishlistItem | null {
    return selectOne<WishlistItem>(tables.wishlist_items, 'SELECT * FROM wishlist_items WHERE id = ? AND user_id = ?', [id, user.id]);
}

export function itemAcceptsAccount(item: WishlistItem, accountId: number): boolean {
    return !item.allowed_account_ids?.length || item.allowed_account_ids.includes(accountId);
}

export function purchase(user: User, item: WishlistItem, data: Record<string, any>): number {
    return dbTransaction(() => {
        const amount = Money.of(data.amount ?? item.price.toDecimalString());
        const date = data.date ? String(data.date).slice(0, 10) : D.today();

        const transactionId = record(user, 'expense', {
            account_id: data.account_id,
            category_id: data.category_id,
            amount: amount.toDecimalString(),
            date,
            description: item.name,
            notes: item.notes,
        });

        const bucket = item.bucket_id ? find<Bucket>(tables.buckets, item.bucket_id) : null;
        let allocationId: number | null = null;
        if (bucket !== null) {
            const covered = Money.min(amount, available(bucket));
            if (covered.isPositive()) allocationId = credit(bucket, covered.negate(), 'spend', transactionId, date, item.name).id;
        }

        if (bucket !== null && bucket.completes_on_purchase && !isCompletedOn(bucket, date)) {
            complete(find<Bucket>(tables.buckets, bucket.id) as Bucket, date);
        }

        update(tables.wishlist_items, item.id, {
            status: 'purchased',
            purchased_on: date,
            purchased_transaction_id: transactionId,
            purchase_allocation_id: allocationId,
        });

        return transactionId;
    });
}

export function undoPurchase(user: User, item: WishlistItem): void {
    dbTransaction(() => {
        const bucket = item.bucket_id ? find<Bucket>(tables.buckets, item.bucket_id) : null;
        if (bucket !== null && bucket.completes_on_purchase && bucket.completed_on === item.purchased_on) reopen(bucket);

        if (item.purchase_allocation_id !== null) run('DELETE FROM allocations WHERE id = ? AND user_id = ?', [item.purchase_allocation_id, item.user_id]);
        if (item.purchased_transaction_id !== null) forget(user, item.purchased_transaction_id);

        update(tables.wishlist_items, item.id, {
            status: 'wanted',
            purchased_on: null,
            purchased_transaction_id: null,
            purchase_allocation_id: null,
        });
    });
}

/** Catching up after the app was closed for a while: at most this many occurrences per template in one run. */
const MAX_CATCH_UP = 400;

/**
 * Creates the real transaction of every due recurring template. The server does one occurrence per
 * template per daily run; a phone may have been off for weeks, so this catches up every missed one.
 */
export function generateDueRecurring(): number {
    let generated = 0;
    const today = D.today();

    for (let pass = 0; pass < MAX_CATCH_UP; pass++) {
        const due = select<RecurringTransaction>(
            tables.recurring_transactions,
            'SELECT * FROM recurring_transactions WHERE is_active = 1 AND next_due_date <= ? ORDER BY id',
            [today],
        );
        if (!due.length) break;

        for (const recurring of due) {
            generateOne(recurring);
            generated++;
        }
    }

    return generated;
}

function generateOne(recurring: RecurringTransaction): void {
    dbTransaction(() => {
        const user = find<User>(tables.users, recurring.user_id) as User;
        recordRecurring(user, recurring.type, {
            account_id: recurring.account_id,
            category_id: recurring.category_id,
            amount: recurring.amount,
            date: recurring.next_due_date,
            description: recurring.description,
        }, recurring.id);

        const nextDue = frequencyAddTo(recurring.frequency, recurring.next_due_date);
        update(tables.recurring_transactions, recurring.id, {
            next_due_date: nextDue,
            is_active: recurring.end_date === null || nextDue <= recurring.end_date,
        });
    });
}

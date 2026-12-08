import type { Account, User } from './models';
import type { Money } from './support/money';

/** Ledger's cross-module events, dispatched synchronously to listeners in registration order. */

export interface IncomeRecorded {
    user: User;
    transactionId: number;
    accountId: number;
    amount: Money;
    currency: string;
    date: string;
}

export interface IncomeRemoved {
    user: User;
    transactionId: number;
}

export interface TransactionsMutated {
    user: User;
    accounts: Account[];
}

interface EventMap {
    IncomeRecorded: IncomeRecorded;
    IncomeRemoved: IncomeRemoved;
    TransactionsMutated: TransactionsMutated;
}

type Listener<K extends keyof EventMap> = (event: EventMap[K]) => void;

const listeners: { [K in keyof EventMap]: Listener<K>[] } = {
    IncomeRecorded: [],
    IncomeRemoved: [],
    TransactionsMutated: [],
};

export function listen<K extends keyof EventMap>(name: K, listener: Listener<K>): void {
    listeners[name].push(listener);
}

export function dispatch<K extends keyof EventMap>(name: K, event: EventMap[K]): void {
    for (const listener of listeners[name]) listener(event);
}

export function clearListeners(): void {
    for (const key of Object.keys(listeners) as (keyof EventMap)[]) listeners[key] = [];
}

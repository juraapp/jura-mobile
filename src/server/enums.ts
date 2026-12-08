import { __ } from './support/lang';
import * as D from './support/date';
import type { RecurringFrequency } from './models';

/** The PHP enums' cases and translated labels. */

export const ENUMS = {
    account_type: ['bank', 'wallet', 'cash', 'credit_card', 'savings'],
    category_type: ['income', 'expense'],
    payment_method: ['cash', 'debit_card', 'credit_card', 'bank_transfer', 'other'],
    yield_compounding: ['daily', 'monthly', 'yearly'],
    allocation_source: ['income', 'planned', 'transfer', 'carry', 'spend', 'adjustment', 'opening'],
    bucket_kind: ['spending', 'savings'],
    budget_period_type: ['daily', 'weekly', 'monthly', 'yearly'],
    carry_over: ['carry', 'release', 'overflow'],
    certainty: ['confirmed', 'expected', 'speculative'],
    fill_rule: ['fixed', 'percent', 'of_remaining', 'fill_to_target'],
    forecast_view: ['conservative', 'expected', 'optimistic'],
    planned_event_status: ['planned', 'realized', 'skipped'],
    project_kind: ['project', 'hobby', 'category', 'other'],
    recurring_frequency: ['weekly', 'biweekly', 'monthly', 'yearly'],
    savings_goal_status: ['active', 'completed', 'archived'],
    wishlist_status: ['wanted', 'purchased', 'dropped'],
} as const;

export type EnumName = keyof typeof ENUMS;

export function label(enumName: EnumName | 'transaction_type', value: string): string {
    if (enumName === 'transaction_type') {
        return __(`enums.transaction_type.${value === 'transfer_out' || value === 'transfer_in' ? 'transfer' : value}`);
    }

    return __(`enums.${enumName}.${value}`);
}

export function options(enumName: EnumName): { value: string; label: string }[] {
    return ENUMS[enumName].map((value) => ({ value, label: label(enumName, value) }));
}

export function isTransfer(type: string): boolean {
    return type === 'transfer_out' || type === 'transfer_in';
}

/** AccountType::icon(). */
export function accountIcon(type: string): string {
    return type === 'bank' || type === 'savings' ? 'banknotes' : 'wallet';
}

/** RecurringFrequency::addTo(). */
export function frequencyAddTo(frequency: RecurringFrequency, date: string): string {
    switch (frequency) {
        case 'weekly':
            return D.addWeeks(date, 1);
        case 'biweekly':
            return D.addWeeks(date, 2);
        case 'monthly':
            return D.addMonthsNoOverflow(date, 1);
        default:
            return D.addYearsNoOverflow(date, 1);
    }
}

/** RecurringFrequency::occurrence(): the Nth date counted from the start, so month ends do not drift. */
export function frequencyOccurrence(frequency: RecurringFrequency, start: string, steps: number): string {
    switch (frequency) {
        case 'weekly':
            return D.addWeeks(start, steps);
        case 'biweekly':
            return D.addWeeks(start, 2 * steps);
        case 'monthly':
            return D.addMonthsNoOverflow(start, steps);
        default:
            return D.addYearsNoOverflow(start, steps);
    }
}

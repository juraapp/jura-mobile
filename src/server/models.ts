import type { Money } from './support/money';

/** Row shapes of the on-device tables, as hydrated by db/model.ts (see the Eloquent models in Jura). */

export interface User {
    id: number;
    name: string;
    email: string;
    email_verified_at: string | null;
    password: string;
    currency_default: string;
    locale: string;
    timezone: string;
    date_format: string;
    time_format: string;
    decimal_separator: string | null;
    thousands_separator: string | null;
    fraction_digits: number | null;
    currency_display: string;
    currency_position: string;
    created_at: string;
    updated_at: string;
}

export interface Account {
    id: number;
    user_id: number;
    name: string;
    type: 'bank' | 'wallet' | 'cash' | 'credit_card' | 'savings';
    institution: string | null;
    initial_balance: Money;
    yield_rate: string | null;
    yield_compounding: 'daily' | 'monthly' | 'yearly';
    currency: string;
    color: string;
    icon: string;
    masked_number: string | null;
    is_active: boolean;
    notes: string | null;
    created_at: string;
    updated_at: string;
    deleted_at: string | null;
}

export interface Category {
    id: number;
    user_id: number | null;
    parent_id: number | null;
    name: string;
    type: 'income' | 'expense';
    icon: string;
    color: string;
    is_system: boolean;
    created_at: string;
    updated_at: string;
    deleted_at: string | null;
}

export type TransactionType = 'income' | 'expense' | 'transfer_out' | 'transfer_in';

export interface Transaction {
    id: number;
    user_id: number;
    account_id: number;
    type: TransactionType;
    category_id: number | null;
    amount: Money;
    date: string;
    time: string | null;
    description: string | null;
    notes: string | null;
    payment_method: string | null;
    is_recurring_generated: boolean;
    recurring_transaction_id: number | null;
    transfer_group_id: string | null;
    created_at: string;
    updated_at: string;
    deleted_at: string | null;
}

export interface RecurringTransaction {
    id: number;
    user_id: number;
    account_id: number;
    category_id: number;
    type: 'income' | 'expense';
    amount: Money;
    description: string | null;
    frequency: RecurringFrequency;
    next_due_date: string;
    day_of_month: number | null;
    is_active: boolean;
    end_date: string | null;
    created_at: string;
    updated_at: string;
}

export type RecurringFrequency = 'weekly' | 'biweekly' | 'monthly' | 'yearly';

export interface SavingsGoal {
    id: number;
    user_id: number;
    name: string;
    target_amount: Money;
    currency: string;
    target_date: string | null;
    icon: string;
    color: string;
    status: 'active' | 'completed' | 'archived';
    created_at: string;
    updated_at: string;
    deleted_at: string | null;
}

export interface SavingsGoalContribution {
    id: number;
    savings_goal_id: number;
    amount: Money;
    date: string;
    linked_transaction_id: number | null;
    notes: string | null;
}

export type Certainty = 'confirmed' | 'expected' | 'speculative';
export type ForecastView = 'conservative' | 'expected' | 'optimistic';

export interface AllocationOverride {
    bucket_id: number;
    amount: string;
}

export interface PlannedEventSeries {
    id: number;
    user_id: number;
    type: 'income' | 'expense';
    description: string;
    amount: Money;
    currency: string;
    account_id: number | null;
    category_id: number | null;
    certainty: Certainty;
    frequency: RecurringFrequency;
    starts_on: string;
    ends_on: string | null;
    excluded_dates: string[] | null;
}

export interface PlannedEvent {
    id: number;
    user_id: number;
    series_id: number | null;
    type: 'income' | 'expense';
    description: string;
    amount: Money;
    currency: string;
    date: string;
    account_id: number | null;
    category_id: number | null;
    certainty: Certainty;
    status: 'planned' | 'realized' | 'skipped';
    realized_transaction_id: number | null;
    allocation_overrides: AllocationOverride[] | null;
    notes: string | null;
}

export type BucketKind = 'spending' | 'savings';
export type CyclePeriodType = 'daily' | 'weekly' | 'monthly' | 'yearly';
export type FillRule = 'fixed' | 'percent' | 'of_remaining' | 'fill_to_target';
export type CarryOverPolicy = 'carry' | 'release' | 'overflow';
export type AllocationSource = 'income' | 'planned' | 'transfer' | 'carry' | 'spend' | 'adjustment' | 'opening';

export interface Bucket {
    id: number;
    user_id: number;
    name: string;
    kind: BucketKind;
    currency: string;
    priority: number;
    category_id: number | null;
    cycle: CyclePeriodType | null;
    cycle_every: number;
    cycle_anchor: string | null;
    cycle_goal: Money | null;
    cap_amount: Money | null;
    fill_rule: FillRule | null;
    fill_value: string | null;
    step_up_value: string | null;
    step_up_after_bucket_id: number | null;
    carry_over: CarryOverPolicy;
    overflow_bucket_id: number | null;
    allowed_account_ids: number[] | null;
    is_default: boolean;
    tracking_started_on: string;
    cycle_closed_through: string | null;
    completed_on: string | null;
    completes_on_purchase: boolean;
    created_at: string;
    updated_at: string;
}

export interface Allocation {
    id: number;
    user_id: number;
    bucket_id: number;
    amount: Money;
    currency: string;
    date: string;
    source: AllocationSource;
    source_id: number | null;
    description: string | null;
}

export interface BucketCycle {
    id: number;
    user_id: number;
    bucket_id: number;
    starts_on: string;
    ends_on: string;
    status: 'open' | 'closed';
    opening: Money;
    filled: Money;
    moved_in: Money;
    moved_out: Money;
    spent: Money;
    released: Money;
    closing: Money;
    cap: Money | null;
    cap_override: Money | null;
    closed_at: string | null;
}

export interface Project {
    id: number;
    user_id: number;
    name: string;
    kind: 'project' | 'hobby' | 'category' | 'other';
    color: string;
    icon: string;
    notes: string | null;
}

export interface WishlistItem {
    id: number;
    user_id: number;
    project_id: number | null;
    bucket_id: number | null;
    name: string;
    price: Money;
    currency: string;
    importance: number;
    desired_by: string | null;
    allowed_account_ids: number[] | null;
    status: 'wanted' | 'purchased' | 'dropped';
    purchased_on: string | null;
    purchased_transaction_id: number | null;
    purchase_allocation_id: number | null;
    url: string | null;
    notes: string | null;
}

export interface Scenario {
    id: number;
    user_id: number;
    name: string;
    currency: string;
    forecast_view: ForecastView;
    horizon_months: number;
}

export interface ScenarioLine {
    id: number;
    scenario_id: number;
    wishlist_item_id: number;
    position: number;
    not_before: string | null;
}

export const FORECAST_VIEWS: ForecastView[] = ['conservative', 'expected', 'optimistic'];

/** ForecastView::includesIncome. */
export function viewIncludesIncome(view: ForecastView, certainty: Certainty): boolean {
    if (view === 'conservative') return certainty === 'confirmed';
    if (view === 'expected') return certainty !== 'speculative';

    return true;
}

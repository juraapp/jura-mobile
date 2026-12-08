/**
 * The on-device SQLite schema: Jura's MariaDB schema after all of its migrations.
 *
 * Money columns (decimal(15,2) on the server) are INTEGER cents here so sums and
 * comparisons stay exact in SQLite; the table definitions in tables.ts convert them
 * to and from Money. Rates and fill values (decimal(15,4)) are stored as TEXT.
 *
 * Each entry of MIGRATIONS runs once, in order; add new ones at the end.
 */
export const MIGRATIONS: string[] = [
    `
    CREATE TABLE users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE,
        email_verified_at TEXT,
        password TEXT NOT NULL,
        currency_default TEXT NOT NULL DEFAULT 'COP',
        locale TEXT NOT NULL DEFAULT 'en',
        timezone TEXT NOT NULL DEFAULT 'America/Bogota',
        date_format TEXT NOT NULL DEFAULT 'auto',
        time_format TEXT NOT NULL DEFAULT 'auto',
        decimal_separator TEXT,
        thousands_separator TEXT,
        fraction_digits INTEGER,
        currency_display TEXT NOT NULL DEFAULT 'auto',
        currency_position TEXT NOT NULL DEFAULT 'auto',
        remember_token TEXT,
        created_at TEXT,
        updated_at TEXT
    );

    CREATE TABLE accounts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        type TEXT NOT NULL,
        institution TEXT,
        initial_balance INTEGER NOT NULL DEFAULT 0,
        yield_rate TEXT,
        yield_compounding TEXT NOT NULL DEFAULT 'daily',
        currency TEXT NOT NULL DEFAULT 'COP',
        color TEXT NOT NULL DEFAULT '#2563eb',
        icon TEXT NOT NULL DEFAULT 'wallet',
        masked_number TEXT,
        is_active INTEGER NOT NULL DEFAULT 1,
        notes TEXT,
        created_at TEXT,
        updated_at TEXT,
        deleted_at TEXT
    );
    CREATE INDEX accounts_user_active ON accounts(user_id, is_active);

    CREATE TABLE categories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        parent_id INTEGER REFERENCES categories(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        type TEXT NOT NULL,
        icon TEXT NOT NULL DEFAULT 'tag',
        color TEXT NOT NULL DEFAULT '#6b7280',
        is_system INTEGER NOT NULL DEFAULT 0,
        created_at TEXT,
        updated_at TEXT,
        deleted_at TEXT
    );
    CREATE INDEX categories_user_type ON categories(user_id, type);

    CREATE TABLE recurring_transactions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE RESTRICT,
        type TEXT NOT NULL,
        amount INTEGER NOT NULL,
        description TEXT,
        frequency TEXT NOT NULL,
        next_due_date TEXT NOT NULL,
        day_of_month INTEGER,
        is_active INTEGER NOT NULL DEFAULT 1,
        end_date TEXT,
        created_at TEXT,
        updated_at TEXT
    );
    CREATE INDEX recurring_user_due ON recurring_transactions(user_id, next_due_date);

    CREATE TABLE transactions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        type TEXT NOT NULL,
        category_id INTEGER REFERENCES categories(id) ON DELETE RESTRICT,
        amount INTEGER NOT NULL,
        date TEXT NOT NULL,
        time TEXT,
        description TEXT,
        notes TEXT,
        payment_method TEXT,
        is_recurring_generated INTEGER NOT NULL DEFAULT 0,
        recurring_transaction_id INTEGER REFERENCES recurring_transactions(id) ON DELETE SET NULL,
        transfer_group_id TEXT,
        created_at TEXT,
        updated_at TEXT,
        deleted_at TEXT
    );
    CREATE INDEX transactions_user_date ON transactions(user_id, date);
    CREATE INDEX transactions_user_account_date ON transactions(user_id, account_id, date);
    CREATE INDEX transactions_user_category_date ON transactions(user_id, category_id, date);
    CREATE INDEX transactions_user_type ON transactions(user_id, type);
    CREATE INDEX transactions_transfer_group ON transactions(transfer_group_id);

    CREATE TABLE savings_goals (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        target_amount INTEGER NOT NULL,
        currency TEXT NOT NULL DEFAULT 'COP',
        target_date TEXT,
        icon TEXT NOT NULL DEFAULT 'flag',
        color TEXT NOT NULL DEFAULT '#2563eb',
        status TEXT NOT NULL DEFAULT 'active',
        created_at TEXT,
        updated_at TEXT,
        deleted_at TEXT
    );
    CREATE INDEX savings_goals_user_status ON savings_goals(user_id, status);

    CREATE TABLE savings_goal_contributions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        savings_goal_id INTEGER NOT NULL REFERENCES savings_goals(id) ON DELETE CASCADE,
        amount INTEGER NOT NULL,
        date TEXT NOT NULL,
        linked_transaction_id INTEGER REFERENCES transactions(id) ON DELETE SET NULL,
        notes TEXT,
        created_at TEXT,
        updated_at TEXT
    );

    CREATE TABLE notifications (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        notifiable_type TEXT NOT NULL,
        notifiable_id INTEGER NOT NULL,
        data TEXT NOT NULL,
        read_at TEXT,
        created_at TEXT,
        updated_at TEXT
    );
    CREATE INDEX notifications_notifiable ON notifications(notifiable_type, notifiable_id);

    CREATE TABLE planned_event_series (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        type TEXT NOT NULL,
        description TEXT NOT NULL,
        amount INTEGER NOT NULL,
        currency TEXT NOT NULL,
        account_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
        category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
        certainty TEXT NOT NULL DEFAULT 'expected',
        frequency TEXT NOT NULL,
        starts_on TEXT NOT NULL,
        ends_on TEXT,
        excluded_dates TEXT,
        created_at TEXT,
        updated_at TEXT
    );

    CREATE TABLE planned_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        series_id INTEGER REFERENCES planned_event_series(id) ON DELETE SET NULL,
        type TEXT NOT NULL,
        description TEXT NOT NULL,
        amount INTEGER NOT NULL,
        currency TEXT NOT NULL,
        date TEXT NOT NULL,
        account_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
        category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
        certainty TEXT NOT NULL DEFAULT 'expected',
        status TEXT NOT NULL DEFAULT 'planned',
        realized_transaction_id INTEGER REFERENCES transactions(id) ON DELETE SET NULL,
        allocation_overrides TEXT,
        notes TEXT,
        created_at TEXT,
        updated_at TEXT
    );
    CREATE INDEX planned_events_user_date ON planned_events(user_id, date);
    CREATE INDEX planned_events_user_status ON planned_events(user_id, status);

    CREATE TABLE buckets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        currency TEXT NOT NULL,
        priority INTEGER NOT NULL DEFAULT 100,
        category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
        cycle TEXT,
        cycle_every INTEGER NOT NULL DEFAULT 1,
        cycle_anchor TEXT,
        cycle_goal INTEGER,
        cap_amount INTEGER,
        fill_rule TEXT,
        fill_value TEXT,
        step_up_value TEXT,
        step_up_after_bucket_id INTEGER REFERENCES buckets(id) ON DELETE SET NULL,
        carry_over TEXT NOT NULL DEFAULT 'carry',
        overflow_bucket_id INTEGER REFERENCES buckets(id) ON DELETE SET NULL,
        allowed_account_ids TEXT,
        is_default INTEGER NOT NULL DEFAULT 0,
        tracking_started_on TEXT NOT NULL,
        cycle_closed_through TEXT,
        completed_on TEXT,
        completes_on_purchase INTEGER NOT NULL DEFAULT 0,
        created_at TEXT,
        updated_at TEXT,
        UNIQUE (user_id, category_id, currency, cycle)
    );
    CREATE INDEX buckets_user_currency_priority ON buckets(user_id, currency, priority);

    CREATE TABLE allocations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        bucket_id INTEGER NOT NULL REFERENCES buckets(id) ON DELETE CASCADE,
        amount INTEGER NOT NULL,
        currency TEXT NOT NULL,
        date TEXT NOT NULL,
        source TEXT NOT NULL,
        source_id INTEGER,
        description TEXT,
        created_at TEXT,
        updated_at TEXT
    );
    CREATE INDEX allocations_bucket_date ON allocations(bucket_id, date);
    CREATE INDEX allocations_source ON allocations(source, source_id);

    CREATE TABLE bucket_cycles (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        bucket_id INTEGER NOT NULL REFERENCES buckets(id) ON DELETE CASCADE,
        starts_on TEXT NOT NULL,
        ends_on TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        opening INTEGER NOT NULL DEFAULT 0,
        filled INTEGER NOT NULL DEFAULT 0,
        moved_in INTEGER NOT NULL DEFAULT 0,
        moved_out INTEGER NOT NULL DEFAULT 0,
        spent INTEGER NOT NULL DEFAULT 0,
        released INTEGER NOT NULL DEFAULT 0,
        closing INTEGER NOT NULL DEFAULT 0,
        cap INTEGER,
        cap_override INTEGER,
        closed_at TEXT,
        created_at TEXT,
        updated_at TEXT,
        UNIQUE (bucket_id, starts_on)
    );
    CREATE INDEX bucket_cycles_user_status ON bucket_cycles(user_id, status);

    CREATE TABLE projects (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'project',
        color TEXT NOT NULL DEFAULT '#2563eb',
        icon TEXT NOT NULL DEFAULT 'flag',
        notes TEXT,
        created_at TEXT,
        updated_at TEXT
    );

    CREATE TABLE wishlist_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
        bucket_id INTEGER REFERENCES buckets(id) ON DELETE SET NULL,
        name TEXT NOT NULL,
        price INTEGER NOT NULL,
        currency TEXT NOT NULL,
        importance INTEGER NOT NULL DEFAULT 3,
        desired_by TEXT,
        allowed_account_ids TEXT,
        status TEXT NOT NULL DEFAULT 'wanted',
        purchased_on TEXT,
        purchased_transaction_id INTEGER REFERENCES transactions(id) ON DELETE SET NULL,
        purchase_allocation_id INTEGER REFERENCES allocations(id) ON DELETE SET NULL,
        url TEXT,
        notes TEXT,
        created_at TEXT,
        updated_at TEXT
    );
    CREATE INDEX wishlist_items_user_status ON wishlist_items(user_id, status);

    CREATE TABLE scenarios (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        currency TEXT NOT NULL,
        forecast_view TEXT NOT NULL DEFAULT 'conservative',
        horizon_months INTEGER NOT NULL DEFAULT 12,
        created_at TEXT,
        updated_at TEXT
    );

    CREATE TABLE scenario_lines (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        scenario_id INTEGER NOT NULL REFERENCES scenarios(id) ON DELETE CASCADE,
        wishlist_item_id INTEGER NOT NULL REFERENCES wishlist_items(id) ON DELETE CASCADE,
        position INTEGER NOT NULL,
        not_before TEXT,
        created_at TEXT,
        updated_at TEXT
    );
    CREATE INDEX scenario_lines_scenario_position ON scenario_lines(scenario_id, position);

    CREATE TABLE app_meta (
        key TEXT PRIMARY KEY,
        value TEXT
    );
    `,
];

/** System categories (user_id null, visible to every user), seeded by the categories migration on the server. */
export const SYSTEM_CATEGORIES = {
    expense: [
        { name: 'Food', icon: 'banknotes', color: '#f59e0b' },
        { name: 'Transportation', icon: 'arrow-path', color: '#3b82f6' },
        { name: 'Housing', icon: 'home', color: '#8b5cf6' },
        { name: 'Utilities', icon: 'cog', color: '#64748b' },
        { name: 'Entertainment', icon: 'flag', color: '#ec4899' },
        { name: 'Education', icon: 'document-chart-bar', color: '#06b6d4' },
        { name: 'Health', icon: 'exclamation-triangle', color: '#ef4444' },
        { name: 'Shopping', icon: 'tag', color: '#f97316' },
        { name: 'Technology', icon: 'adjustments', color: '#0ea5e9' },
        { name: 'Subscriptions', icon: 'arrow-path', color: '#a855f7' },
        { name: 'Travel', icon: 'arrows-right-left', color: '#14b8a6' },
        { name: 'Pets', icon: 'flag', color: '#84cc16' },
        { name: 'Debt', icon: 'arrow-down-circle', color: '#dc2626' },
        { name: 'Taxes', icon: 'document-chart-bar', color: '#78716c' },
        { name: 'Other', icon: 'tag', color: '#6b7280' },
    ],
    income: [
        { name: 'Salary', icon: 'banknotes', color: '#22c55e' },
        { name: 'Freelance', icon: 'wallet', color: '#10b981' },
        { name: 'Bonus', icon: 'arrow-up-circle', color: '#059669' },
        { name: 'Gift', icon: 'flag', color: '#84cc16' },
        { name: 'Investment Returns', icon: 'arrow-trending-up', color: '#16a34a' },
        { name: 'Sale', icon: 'tag', color: '#0d9488' },
        { name: 'Refund', icon: 'arrow-path', color: '#0891b2' },
        { name: 'Other', icon: 'tag', color: '#6b7280' },
    ],
};

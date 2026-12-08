import { all, first, placeholders, run, transaction as dbTransaction, value } from '../../db/connection';
import { find, insert, restore, select, selectOne, softDelete, tables, update, destroy as destroyRow } from '../../db/model';
import { ENUMS, label, options } from '../../enums';
import type {
    Allocation, Bucket, BucketCycle, Category, ForecastView, PlannedEvent, Project, RecurringTransaction, SavingsGoal, Scenario, ScenarioLine, User, WishlistItem,
} from '../../models';
import { FORECAST_VIEWS } from '../../models';
import { __ } from '../../support/lang';
import * as D from '../../support/date';
import { Money } from '../../support/money';
import { activeAccountOptions, accountCurrency, categoryOptions, findAccount, userCurrencies } from '../../ledger/ledger';
import * as B from '../../planning/buckets';
import * as cycles from '../../planning/cycles';
import * as planned from '../../planning/plannedEvents';
import * as planner from '../../planning/planner';
import * as wishlist from '../../planning/wishlist';
import { goalSchedule, savedFor } from '../../notifications/notifications';
import { abortIf, back, inertia, json, notFound, type Handler, type Request } from '../kernel';
import { bool, filled, integer, user, userAccountExists, userBucketExists, userRowExists, visibleCategoryExists } from '../support';
import { ValidationError, enumRule, exists, notIn, requiredIf, unique, validate, type Rules } from '../validation';

/** Planning controllers: buckets, cash flow, planner, wish list and projects, savings goals and recurring items. */

const MAX_IDS = 500;
const bulkIds = { ids: ['required', 'array', 'min:1', `max:${MAX_IDS}`], 'ids.*': ['integer'] };

function idsFrom(input: Record<string, any>): number[] {
    return ((validate(input, bulkIds).ids ?? []) as unknown[]).map(Number);
}

function viewFrom(raw: unknown, fallback: ForecastView): ForecastView {
    return FORECAST_VIEWS.includes(raw as ForecastView) ? (raw as ForecastView) : fallback;
}

function currenciesOrDefault(owner: User): string[] {
    const currencies = userCurrencies(owner);

    return currencies.length ? currencies : [owner.currency_default];
}

// ---- Buckets ------------------------------------------------------------------------------------

function ownBucket(request: Request, key = 'bucket'): Bucket {
    return B.findBucket(user(request).id, request.params[key]) ?? notFound();
}

function bucketRules(request: Request, editing: Bucket | null): Rules {
    const owner = user(request);
    const input = request.input;
    const spending = input.kind === 'spending';
    const currency = String(input.currency ?? '').toUpperCase();
    const percentRules = ['percent', 'of_remaining'];

    const categoryUnique = unique((categoryId) => first(
        'SELECT 1 FROM buckets WHERE category_id = ? AND user_id = ? AND currency = ? AND cycle IS ? AND id IS NOT ?',
        [Number(categoryId), owner.id, currency, input.cycle ?? null, editing?.id ?? null],
    ) === undefined);

    return {
        kind: ['required', enumRule(ENUMS.bucket_kind)],
        name: [requiredIf(!spending), 'nullable', 'string', 'max:100'],
        currency: ['required', 'string', 'size:3'],
        priority: ['nullable', 'integer', 'min:0', 'max:9999'],
        category_id: [requiredIf(spending), 'nullable', 'integer', visibleCategoryExists(owner), ...(spending && editing !== null ? [categoryUnique] : [])],
        cycle: [requiredIf(spending), 'nullable', enumRule(ENUMS.budget_period_type)],
        cycle_every: ['nullable', 'integer', 'between:1,366'],
        cycle_anchor: ['nullable', 'date'],
        cycle_goal: ['nullable', 'numeric', 'gt:0'],
        cap_amount: [requiredIf(spending || input.fill_rule === 'fill_to_target'), 'nullable', 'numeric', 'gt:0'],
        fill_rule: ['nullable', enumRule(ENUMS.fill_rule)],
        fill_value: [
            requiredIf(['fixed', 'percent', 'of_remaining'].includes(input.fill_rule)),
            'nullable',
            'numeric',
            'gt:0',
            (_attribute, val, fail) => (percentRules.includes(input.fill_rule) && Number(val) > 100 ? fail('The percentage cannot be more than 100.') : null),
        ],
        step_up_value: ['nullable', 'numeric', 'gt:0', 'required_with:step_up_after_bucket_id'],
        step_up_after_bucket_id: [
            'nullable', 'integer', 'required_with:step_up_value',
            userBucketExists(owner, { currency, withCap: true }),
            ...(editing !== null ? [notIn([editing.id])] : []),
        ],
        completes_on_purchase: ['nullable', 'boolean'],
        carry_over: ['nullable', enumRule(ENUMS.carry_over)],
        overflow_bucket_id: [
            requiredIf(input.carry_over === 'overflow'), 'nullable', 'integer',
            userBucketExists(owner, { currency }),
            ...(editing !== null ? [notIn([editing.id])] : []),
        ],
        allowed_account_ids: ['nullable', 'array'],
        'allowed_account_ids.*': ['integer', userAccountExists(owner)],
        opening_balance: ['nullable', 'numeric', 'min:0'],
        is_default: ['nullable', 'boolean'],
    };
}

function presentAllocation(allocation: Allocation) {
    return {
        id: allocation.id,
        amount: allocation.amount.toFloat(),
        date: allocation.date,
        source: allocation.source,
        sourceLabel: label('allocation_source', allocation.source),
        description: allocation.description,
    };
}

function receivedSoFar(bucket: Bucket, start: string): number {
    const figures = cycles.figures(bucket, start, D.today());

    return figures.filled.add(figures.moved_in).toFloat();
}

function cycleView(bucket: Bucket, row: cycles.CycleProjection | undefined) {
    if (!row) return null;

    return {
        start: row.start,
        end: row.end,
        provisional: row.provisional.toFloat(),
        projectedRelease: row.projectedRelease.toFloat(),
        projectedIn: row.projectedIn.toFloat(),
        projectedClose: row.projectedClose.toFloat(),
        receivedSoFar: receivedSoFar(bucket, row.start),
        capOverride: B.cyclePeriod(bucket) !== null ? cycles.cycleRow(bucket, row.start)?.cap_override?.toFloat() ?? null : null,
    };
}

function presentCycle(start: string, end: string, figures: Record<string, Money>, cap: Money | null, isOpen: boolean) {
    return {
        start,
        end,
        isOpen,
        cap: cap?.toFloat() ?? null,
        opening: figures.opening.toFloat(),
        filled: figures.filled.toFloat(),
        movedIn: figures.moved_in.toFloat(),
        movedOut: figures.moved_out.toFloat(),
        spent: figures.spent.toFloat(),
        released: figures.released.toFloat(),
        closing: figures.closing.toFloat(),
    };
}

const bucketHandlers: Record<string, Handler> = {
    'App/Modules/Planning/Http/Controllers/BucketController@index': (request) => {
        const owner = user(request);
        const accounts = activeAccountOptions(owner);
        const accountNames = new Map(accounts.map((account) => [account.id, account.name]));
        const buckets = B.bucketsInPriorityOrder(owner.id);

        const recent = new Map<number, ReturnType<typeof presentAllocation>[]>();
        for (const allocation of B.allocationsFor(buckets.map((bucket) => bucket.id))) {
            const rows = recent.get(allocation.bucket_id) ?? [];
            if (rows.length < 5) rows.push(presentAllocation(allocation));
            recent.set(allocation.bucket_id, rows);
        }

        const projections = new Map<string, Map<number, cycles.CycleProjection>>();
        for (const currency of new Set(buckets.map((bucket) => bucket.currency))) projections.set(currency, cycles.project(owner, currency));

        const cards = buckets.map((bucket) => {
            const category = bucket.category_id ? find<Category>(tables.categories, bucket.category_id) : null;
            const card = {
                id: bucket.id,
                name: bucket.name,
                kind: bucket.kind,
                kindLabel: label('bucket_kind', bucket.kind),
                currency: bucket.currency,
                priority: bucket.priority,
                category: category ? { id: category.id, name: category.name, icon: category.icon, color: category.color } : null,
                cycle: bucket.cycle,
                cycleLabel: bucket.cycle ? label('budget_period_type', bucket.cycle) : null,
                cycleEvery: bucket.cycle_every,
                cycleAnchor: bucket.cycle_anchor,
                cycleDescription: B.cyclePeriod(bucket)?.describe() ?? null,
                cycleGoal: bucket.cycle_goal?.toFloat() ?? null,
                cap: bucket.cap_amount?.toFloat() ?? null,
                fillRule: bucket.fill_rule,
                fillRuleLabel: bucket.fill_rule ? label('fill_rule', bucket.fill_rule) : null,
                fillValue: bucket.fill_value !== null ? Number(bucket.fill_value) : null,
                stepUpValue: bucket.step_up_value !== null ? Number(bucket.step_up_value) : null,
                stepUpAfterBucketId: bucket.step_up_after_bucket_id,
                completedOn: bucket.completed_on,
                completesOnPurchase: bucket.completes_on_purchase,
                carryOver: bucket.carry_over,
                carryOverLabel: label('carry_over', bucket.carry_over),
                overflowBucketId: bucket.overflow_bucket_id,
                allowedAccountIds: bucket.allowed_account_ids ?? [],
                allowedAccounts: (bucket.allowed_account_ids ?? []).map((id) => ({ id, name: accountNames.get(id) ?? '?' })),
                isDefault: bucket.is_default,
                balance: B.balance(bucket).toFloat(),
                openingBalance: B.openingBalance(bucket).toFloat(),
                available: B.available(bucket).toFloat(),
                hasFunding: B.hasFunding(bucket),
                tracksLimit: B.tracksLimit(bucket),
                recentAllocations: recent.get(bucket.id) ?? [],
                cycleView: cycleView(bucket, projections.get(bucket.currency)?.get(bucket.id)),
            };

            if (!B.tracksLimit(bucket)) {
                return { ...card, spent: 0, remaining: 0, percentage: 0, status: 'on_track', projected: 0, effectiveRemaining: 0 };
            }

            const limit = B.progress(bucket);
            const [start, end] = B.periodBounds(bucket);
            const projected = planned.plannedExpenseTotal(owner.id, bucket.category_id as number, bucket.currency, start, end);

            return {
                ...card,
                spent: limit.spent.toFloat(),
                remaining: limit.remaining.toFloat(),
                percentage: limit.percentage,
                status: limit.status,
                projected: projected.toFloat(),
                effectiveRemaining: limit.remaining.subtract(projected).toFloat(),
            };
        });

        return inertia('Buckets/Index', {
            buckets: cards,
            categories: categoryOptions(owner, 'expense'),
            accounts,
            currencies: currenciesOrDefault(owner),
            kinds: options('bucket_kind'),
            cycles: options('budget_period_type'),
            fillRules: options('fill_rule'),
            carryOvers: options('carry_over'),
        });
    },

    'App/Modules/Planning/Http/Controllers/BucketController@store': (request) => {
        B.saveBucket(user(request), validate(request.input, bucketRules(request, null)));

        return back({ success: __('buckets.saved') });
    },

    'App/Modules/Planning/Http/Controllers/BucketController@update': (request) => {
        const bucket = ownBucket(request);
        B.saveBucket(user(request), validate(request.input, bucketRules(request, bucket)), bucket);

        return back({ success: __('buckets.saved') });
    },

    'App/Modules/Planning/Http/Controllers/BucketController@destroy': (request) => {
        B.deleteBucket(ownBucket(request));

        return back({ success: __('buckets.deleted') });
    },

    'App/Modules/Planning/Http/Controllers/BucketController@bulkDestroy': (request) => {
        const owner = user(request);
        const ids = idsFrom(request.input);
        let count = 0;
        for (const bucket of select<Bucket>(tables.buckets, `SELECT * FROM buckets WHERE user_id = ? AND id IN (${placeholders(ids)}) ORDER BY id`, [owner.id, ...ids])) {
            const fresh = B.findBucket(owner.id, bucket.id);
            if (!fresh) continue;
            B.deleteBucket(fresh);
            count++;
        }

        return back({ success: __('messages.bulk.deleted', { count }) });
    },

    'App/Modules/Planning/Http/Controllers/BucketController@move': (request) => {
        const owner = user(request);
        const bucket = ownBucket(request);
        const data = validate(request.input, {
            to_bucket_id: ['required', 'integer', userBucketExists(owner, { currency: bucket.currency }), notIn([bucket.id])],
            amount: ['required', 'numeric', 'gt:0'],
            description: ['nullable', 'string', 'max:255'],
        });

        const amount = Money.of(data.amount);
        if (B.available(bucket).lessThan(amount)) throw new ValidationError({ amount: [__('buckets.not_enough_funds')] });

        B.move(bucket, B.findBucket(owner.id, data.to_bucket_id) as Bucket, amount, data.description ?? null);

        return back({ success: __('buckets.moved') });
    },

    'App/Modules/Planning/Http/Controllers/BucketController@adjust': (request) => {
        const bucket = ownBucket(request);
        const data = validate(request.input, {
            amount: ['required', 'numeric', 'not_in:0'],
            description: ['nullable', 'string', 'max:255'],
        });

        const amount = Money.of(data.amount);
        if (amount.isNegative() && B.balance(bucket).lessThan(amount.abs())) throw new ValidationError({ amount: [__('buckets.not_enough_funds')] });

        B.credit(bucket, amount, 'adjustment', null, null, data.description ?? null);

        return back({ success: __('buckets.adjusted') });
    },

    'App/Modules/Planning/Http/Controllers/BucketController@history': (request) => {
        const owner = user(request);
        const bucket = ownBucket(request);

        const closed = select<BucketCycle>(
            tables.bucket_cycles,
            `SELECT * FROM bucket_cycles WHERE bucket_id = ? AND status = 'closed' ORDER BY starts_on DESC`,
            [bucket.id],
        ).map((cycle) => presentCycle(cycle.starts_on, cycle.ends_on, {
            opening: cycle.opening, filled: cycle.filled, moved_in: cycle.moved_in, moved_out: cycle.moved_out,
            spent: cycle.spent, released: cycle.released, closing: cycle.closing,
        }, cycle.cap, false));

        const period = B.cyclePeriod(bucket);
        let current: Record<string, unknown> | null = null;
        if (period !== null) {
            const now = D.today();
            const start = period.startOf(now);
            const end = period.endOf(now);
            const row = cycles.project(owner, bucket.currency).get(bucket.id);
            const figures = cycles.figures(bucket, start, now);
            current = {
                ...presentCycle(start, end, {
                    ...figures,
                    released: row?.projectedRelease ?? Money.zero(),
                    closing: row?.projectedClose ?? Money.zero(),
                }, B.effectiveCap(bucket, now), true),
                provisional: (row?.provisional ?? Money.zero()).toFloat(),
                capOverride: cycles.cycleRow(bucket, start)?.cap_override?.toFloat() ?? null,
            };
        }

        const overflow = bucket.overflow_bucket_id ? find<Bucket>(tables.buckets, bucket.overflow_bucket_id) : null;

        return inertia('Buckets/History', {
            bucket: {
                id: bucket.id,
                name: bucket.name,
                currency: bucket.currency,
                kind: bucket.kind,
                cap: bucket.cap_amount?.toFloat() ?? null,
                cycleGoal: bucket.cycle_goal?.toFloat() ?? null,
                cycleDescription: period?.describe() ?? null,
                carryOverLabel: label('carry_over', bucket.carry_over),
                overflowBucket: overflow?.name ?? null,
                balance: B.balance(bucket).toFloat(),
            },
            current,
            cycles: closed,
        });
    },

    'App/Modules/Planning/Http/Controllers/BucketController@cycleLimit': (request) => {
        const bucket = ownBucket(request);
        const data = validate(request.input, { cap_amount: ['nullable', 'numeric', 'gt:0'] });
        const period = B.cyclePeriod(bucket);
        abortIf(period === null || bucket.kind !== 'spending');

        const today = D.today();
        const start = (period as NonNullable<typeof period>).startOf(today);
        const end = (period as NonNullable<typeof period>).endOf(today);
        const capOverride = filled(data.cap_amount) ? Money.of(data.cap_amount) : null;

        const existing = cycles.cycleRow(bucket, start);
        if (existing) update(tables.bucket_cycles, existing.id, { cap_override: capOverride });
        else insert(tables.bucket_cycles, { user_id: bucket.user_id, bucket_id: bucket.id, starts_on: start, ends_on: end, status: 'open', cap_override: capOverride });

        return back({ success: __('buckets.cycle_limit_saved') });
    },

    'App/Modules/Planning/Http/Controllers/BucketController@complete': (request) => {
        B.complete(ownBucket(request), D.today());

        return back({ success: __('buckets.completed') });
    },

    'App/Modules/Planning/Http/Controllers/BucketController@reopen': (request) => {
        B.reopen(ownBucket(request));

        return back({ success: __('buckets.reopened') });
    },

    'App/Modules/Planning/Http/Controllers/BucketController@reset': (request) => {
        const bucket = ownBucket(request);
        const funds = B.balance(bucket);
        if (!funds.isZero()) B.credit(bucket, funds.negate(), 'adjustment', null, null, __('buckets.reset_note'));

        return back({ success: __('buckets.reset') });
    },

    'App/Modules/Planning/Http/Controllers/BucketController@allocations': (request) => {
        const bucket = ownBucket(request);

        return json({
            allocations: B.allocationsFor([bucket.id]).map((allocation) => ({
                ...presentAllocation(allocation),
                deletable: B.isRemovable(allocation),
            })),
        });
    },

    'App/Modules/Planning/Http/Controllers/BucketController@destroyAllocation': (request) => {
        const bucket = ownBucket(request);
        const allocation = selectOne<Allocation>(tables.allocations, 'SELECT * FROM allocations WHERE id = ? AND user_id = ?', [request.params.allocation, bucket.user_id]) ?? notFound();
        abortIf(allocation.bucket_id !== bucket.id);

        if (!B.isRemovable(allocation)) return back({ error: __('buckets.allocation_locked') });

        B.removeAllocation(allocation);

        return back({ success: __('buckets.allocation_removed') });
    },
};

// ---- Cash flow (planned events) ---------------------------------------------------------------------

function plannedEventRules(owner: User, extra: Rules = {}): Rules {
    return {
        type: ['required', 'in:income,expense'],
        description: ['required', 'string', 'max:255'],
        amount: ['required', 'numeric', 'gt:0'],
        date: ['required', 'date'],
        currency: ['nullable', 'string', 'size:3'],
        account_id: ['nullable', 'integer', userAccountExists(owner)],
        category_id: ['nullable', 'integer', visibleCategoryExists(owner)],
        certainty: ['required', 'in:confirmed,expected,speculative'],
        notes: ['nullable', 'string', 'max:2000'],
        allocation_overrides: ['nullable', 'array'],
        'allocation_overrides.*.bucket_id': ['required', 'integer', userBucketExists(owner)],
        'allocation_overrides.*.amount': ['required', 'numeric', 'gt:0'],
        ...extra,
    };
}

function ownPlannedEvent(request: Request): PlannedEvent {
    return planned.findPlannedEvent(user(request), request.params.plannedEvent) ?? notFound();
}

function presentPlannedEvent(owner: User, event: PlannedEvent, match: unknown) {
    const account = event.account_id ? findAccount(owner, event.account_id) : null;
    const category = event.category_id ? find<Category>(tables.categories, event.category_id) : null;

    return {
        id: event.id,
        type: event.type,
        description: event.description,
        amount: event.amount.toFloat(),
        currency: event.currency,
        date: event.date,
        status: event.status,
        statusLabel: label('planned_event_status', event.status),
        certainty: event.certainty,
        certaintyLabel: label('certainty', event.certainty),
        seriesId: event.series_id,
        notes: event.notes,
        allocationOverrides: event.allocation_overrides ?? [],
        account: account ? { id: account.id, name: account.name } : null,
        category: category ? { id: category.id, name: category.name, icon: category.icon, color: category.color } : null,
        suggestedMatch: match ?? null,
    };
}

const alreadyClosed = () => back({ error: __('planned-events.already_closed') });

const plannedEventHandlers: Record<string, Handler> = {
    'App/Modules/Planning/Http/Controllers/PlannedEventController@index': (request) => {
        const owner = user(request);
        const view = viewFrom(request.query.view, 'expected');
        const months = Math.max(3, Math.min(12, integer(request.query.months, 6)));
        const monthStart = D.startOfMonth(D.today());
        const horizonEnd = D.subDays(D.addMonthsNoOverflow(monthStart, months), 1);

        const events = select<PlannedEvent>(
            tables.planned_events,
            `SELECT * FROM planned_events WHERE user_id = ? AND (date >= ? OR status = 'planned') AND date <= ? ORDER BY date, id`,
            [owner.id, monthStart, horizonEnd],
        );
        const matches = planned.suggestedMatches(owner, events);

        const projection = [...planned.cashFlowProject(owner, view, months).values()].map((currency) => ({
            currency: currency.currency,
            opening: currency.opening.toFloat(),
            months: currency.months.map((month) => ({
                month: month.month,
                income: month.income.toFloat(),
                expense: month.expense.toFloat(),
                interest: month.interest.toFloat(),
                net: month.net.toFloat(),
                closing: month.closing.toFloat(),
            })),
        }));

        return inertia('CashFlow/Index', {
            events: events.map((event) => presentPlannedEvent(owner, event, matches.get(event.id))),
            projection,
            view,
            views: options('forecast_view'),
            months,
            accounts: activeAccountOptions(owner),
            expenseCategories: categoryOptions(owner, 'expense', ['id', 'name', 'icon', 'color']),
            incomeCategories: categoryOptions(owner, 'income', ['id', 'name', 'icon', 'color']),
            frequencies: options('recurring_frequency'),
            buckets: all('SELECT id, name, currency FROM buckets WHERE user_id = ? ORDER BY priority, id', [owner.id]),
            certainties: options('certainty'),
        });
    },

    'App/Modules/Planning/Http/Controllers/PlannedEventController@store': (request) => {
        const owner = user(request);
        const data = validate(request.input, plannedEventRules(owner, {
            frequency: ['nullable', 'in:weekly,biweekly,monthly,yearly'],
            ends_on: ['nullable', 'date', 'after:date'],
        }));

        if (filled(data.frequency)) {
            planned.createSeries(owner, data);

            return back({ success: __('planned-events.series_saved') });
        }

        planned.createEvent(owner, data);

        return back({ success: __('planned-events.saved') });
    },

    'App/Modules/Planning/Http/Controllers/PlannedEventController@update': (request) => {
        const owner = user(request);
        const event = ownPlannedEvent(request);
        const data = validate(request.input, plannedEventRules(owner, { scope: ['nullable', 'in:this,future'] }));
        if (event.status !== 'planned') return alreadyClosed();

        planned.updateEvent(owner, event, data, request.input.scope === 'future' ? 'future' : 'this');

        return back({ success: __('planned-events.updated') });
    },

    'App/Modules/Planning/Http/Controllers/PlannedEventController@destroy': (request) => {
        const event = ownPlannedEvent(request);
        const { scope } = validate(request.input, { scope: ['nullable', 'in:this,future'] });
        planned.deleteEvent(event, scope === 'future' ? 'future' : 'this');

        return back({ success: __('planned-events.deleted') });
    },

    'App/Modules/Planning/Http/Controllers/PlannedEventController@bulkDestroy': (request) => {
        const owner = user(request);
        const ids = idsFrom(request.input);
        let count = 0;
        for (const event of select<PlannedEvent>(tables.planned_events, `SELECT * FROM planned_events WHERE user_id = ? AND id IN (${placeholders(ids)}) ORDER BY id`, [owner.id, ...ids])) {
            planned.deleteEvent(event, 'this');
            count++;
        }

        return back({ success: __('messages.bulk.deleted', { count }) });
    },

    'App/Modules/Planning/Http/Controllers/PlannedEventController@realize': (request) => {
        const owner = user(request);
        const event = ownPlannedEvent(request);
        const data = validate(request.input, {
            account_id: ['required', 'integer', userAccountExists(owner)],
            category_id: ['required', 'integer', visibleCategoryExists(owner)],
            amount: ['nullable', 'numeric', 'gt:0'],
            date: ['nullable', 'date'],
            description: ['nullable', 'string', 'max:255'],
        });
        if (event.status !== 'planned') return alreadyClosed();

        planned.realize(owner, event, data);

        return back({ success: __('planned-events.realized') });
    },

    'App/Modules/Planning/Http/Controllers/PlannedEventController@skip': (request) => {
        const event = ownPlannedEvent(request);
        if (event.status !== 'planned') return alreadyClosed();
        planned.skipEvent(event);

        return back({ success: __('planned-events.skipped') });
    },

    'App/Modules/Planning/Http/Controllers/PlannedEventController@reopen': (request) => {
        const event = ownPlannedEvent(request);
        if (event.status !== 'skipped') return back({ error: __('planned-events.not_skipped') });
        planned.reopenEvent(event);

        return back({ success: __('planned-events.reopened') });
    },

    'App/Modules/Planning/Http/Controllers/PlannedEventController@link': (request) => {
        const owner = user(request);
        const event = ownPlannedEvent(request);
        const data = validate(request.input, {
            transaction_id: [
                'required', 'integer',
                exists((id) => first(`SELECT 1 FROM transactions WHERE id = ? AND user_id = ? AND type = ? AND deleted_at IS NULL`, [Number(id), owner.id, event.type]) !== undefined),
                unique((id) => first('SELECT 1 FROM planned_events WHERE realized_transaction_id = ?', [Number(id)]) === undefined),
            ],
        });
        if (event.status !== 'planned') return alreadyClosed();

        planned.link(event, Number(data.transaction_id));

        return back({ success: __('planned-events.linked') });
    },
};

// ---- Planner ------------------------------------------------------------------------------------------

function plannerRunRules(owner: User, currency: string): { run: Rules; item: Rules[string] } {
    return {
        run: {
            currency: ['required', 'string', 'size:3'],
            view: ['required', enumRule(ENUMS.forecast_view)],
            horizon_months: ['required', 'integer', 'in:12,24,36'],
        },
        item: ['required', 'integer', userRowExists(owner, 'wishlist_items', `AND status = 'wanted' AND currency = ?`, [currency])],
    };
}

const plannerHandlers: Record<string, Handler> = {
    'App/Modules/Planning/Http/Controllers/PlannerController@index': (request) => {
        const owner = user(request);
        const items = select<WishlistItem>(tables.wishlist_items, `SELECT * FROM wishlist_items WHERE user_id = ? AND status = 'wanted' ORDER BY id`, [owner.id]);

        return inertia('Planner/Index', {
            items: items.map((item) => {
                const bucket = item.bucket_id ? find<Bucket>(tables.buckets, item.bucket_id) : null;

                return {
                    id: item.id,
                    name: item.name,
                    price: item.price.toFloat(),
                    currency: item.currency,
                    importance: item.importance,
                    desiredBy: item.desired_by,
                    bucket: bucket ? { id: bucket.id, name: bucket.name } : null,
                };
            }),
            currencies: [...new Set(items.map((item) => item.currency))].sort(),
            scenarios: select<Scenario>(tables.scenarios, 'SELECT * FROM scenarios WHERE user_id = ? ORDER BY id DESC', [owner.id]).map((scenario) => ({
                id: scenario.id,
                name: scenario.name,
                currency: scenario.currency,
                view: scenario.forecast_view,
                horizonMonths: scenario.horizon_months,
                lines: select<ScenarioLine>(tables.scenario_lines, 'SELECT * FROM scenario_lines WHERE scenario_id = ? ORDER BY position', [scenario.id])
                    .map((line) => ({ itemId: line.wishlist_item_id, notBefore: line.not_before })),
            })),
            views: options('forecast_view'),
            horizons: [12, 24, 36],
            hasFillRules: B.anyFillRule(owner.id),
        });
    },

    'App/Modules/Planning/Http/Controllers/PlannerController@suggest': (request) => {
        const owner = user(request);
        const currency = String(request.input.currency ?? '').toUpperCase();
        const rules = plannerRunRules(owner, currency);
        const data = validate(request.input, { ...rules.run, item_ids: ['required', 'array', 'min:1', 'max:12'], 'item_ids.*': rules.item });

        const context = planner.plannerContext(owner, currency, data.view, Number(data.horizon_months));
        const lines = planner.plannerLines(owner, currency, context, (data.item_ids as unknown[]).map((id) => ({ item_id: Number(id) })));

        return json({ suggestions: planner.suggest(context, lines) });
    },

    'App/Modules/Planning/Http/Controllers/PlannerController@simulate': (request) => {
        const owner = user(request);
        const currency = String(request.input.currency ?? '').toUpperCase();
        const rules = plannerRunRules(owner, currency);
        const data = validate(request.input, {
            ...rules.run,
            lines: ['required', 'array', 'min:1', 'max:20'],
            'lines.*.item_id': rules.item,
            'lines.*.not_before': ['nullable', 'date'],
        });

        const context = planner.plannerContext(owner, currency, data.view, Number(data.horizon_months));

        return json(planner.simulate(context, planner.plannerLines(owner, currency, context, data.lines)));
    },

    'App/Modules/Planning/Http/Controllers/PlannerController@store': (request) => {
        const owner = user(request);
        const currency = String(request.input.currency ?? '').toUpperCase();
        const rules = plannerRunRules(owner, currency);
        const data = validate(request.input, {
            ...rules.run,
            name: ['required', 'string', 'max:100'],
            lines: ['required', 'array', 'min:1', 'max:20'],
            'lines.*.item_id': rules.item,
            'lines.*.not_before': ['nullable', 'date'],
        });

        dbTransaction(() => {
            const scenario = insert<Scenario>(tables.scenarios, {
                user_id: owner.id,
                name: data.name,
                currency: data.currency,
                forecast_view: data.view,
                horizon_months: Number(data.horizon_months),
            });
            (Object.values(data.lines) as { item_id: unknown; not_before?: string | null }[]).forEach((line, index) => {
                insert(tables.scenario_lines, {
                    scenario_id: scenario.id,
                    wishlist_item_id: Number(line.item_id),
                    position: index + 1,
                    not_before: line.not_before ? String(line.not_before).slice(0, 10) : null,
                });
            });
        });

        return back({ success: __('planner.saved') });
    },

    'App/Modules/Planning/Http/Controllers/PlannerController@destroy': (request) => {
        const scenario = selectOne<Scenario>(tables.scenarios, 'SELECT * FROM scenarios WHERE id = ? AND user_id = ?', [request.params.scenario, user(request).id]) ?? notFound();
        run('DELETE FROM scenario_lines WHERE scenario_id = ?', [scenario.id]);
        destroyRow(tables.scenarios, scenario.id);

        return back({ success: __('planner.deleted') });
    },
};

// ---- Wish list & projects ----------------------------------------------------------------------------

function projectRules(): Rules {
    return {
        name: ['required', 'string', 'max:100'],
        kind: ['required', enumRule(ENUMS.project_kind)],
        color: ['nullable', 'regex:/^#[0-9a-fA-F]{6}$/'],
        icon: ['nullable', 'string', 'max:40'],
        notes: ['nullable', 'string', 'max:2000'],
    };
}

function ownProject(request: Request): Project {
    return selectOne<Project>(tables.projects, 'SELECT * FROM projects WHERE id = ? AND user_id = ?', [request.params.project, user(request).id]) ?? notFound();
}

function itemRules(request: Request): Rules {
    const owner = user(request);
    const currency = String(request.input.currency ?? owner.currency_default).toUpperCase();

    return {
        name: ['required', 'string', 'max:150'],
        price: ['required', 'numeric', 'gt:0'],
        currency: ['nullable', 'string', 'size:3'],
        importance: ['nullable', 'integer', 'between:1,5'],
        project_id: ['nullable', 'integer', userRowExists(owner, 'projects')],
        bucket_id: ['nullable', 'integer', userBucketExists(owner, { kind: 'savings', currency })],
        desired_by: ['nullable', 'date'],
        allowed_account_ids: ['nullable', 'array'],
        'allowed_account_ids.*': ['integer', userAccountExists(owner)],
        url: ['nullable', 'url', 'max:2048'],
        notes: ['nullable', 'string', 'max:2000'],
    };
}

function itemAttributes(data: Record<string, any>, fallbackCurrency: string) {
    return {
        project_id: data.project_id ?? null,
        bucket_id: data.bucket_id ?? null,
        name: data.name,
        price: Money.of(data.price),
        currency: data.currency ?? fallbackCurrency,
        importance: data.importance ?? 3,
        desired_by: data.desired_by ? String(data.desired_by).slice(0, 10) : null,
        allowed_account_ids: data.allowed_account_ids?.length ? (data.allowed_account_ids as unknown[]).map(Number) : null,
        url: data.url ?? null,
        notes: data.notes ?? null,
    };
}

function ownItem(request: Request): WishlistItem {
    return wishlist.findWishlistItem(user(request), request.params.wishlistItem) ?? notFound();
}

const wishlistHandlers: Record<string, Handler> = {
    'App/Modules/Planning/Http/Controllers/WishlistItemController@index': (request) => {
        const owner = user(request);
        const items = select<WishlistItem>(tables.wishlist_items, 'SELECT * FROM wishlist_items WHERE user_id = ? ORDER BY id', [owner.id]);
        const availableByBucket = new Map<number, Money>();
        const bucketsById = new Map<number, Bucket>();
        for (const item of items) {
            if (item.bucket_id === null || bucketsById.has(item.bucket_id)) continue;
            const bucket = find<Bucket>(tables.buckets, item.bucket_id);
            if (bucket) {
                bucketsById.set(bucket.id, bucket);
                availableByBucket.set(bucket.id, B.available(bucket));
            }
        }

        return inertia('Wishlist/Index', {
            projects: select<Project>(tables.projects, 'SELECT * FROM projects WHERE user_id = ? ORDER BY name COLLATE NOCASE, id', [owner.id]).map((project) => ({
                id: project.id,
                name: project.name,
                kind: project.kind,
                kindLabel: label('project_kind', project.kind),
                color: project.color,
                icon: project.icon,
                notes: project.notes,
            })),
            items: items.map((item) => {
                const bucket = item.bucket_id ? bucketsById.get(item.bucket_id) ?? null : null;
                let funded: number | null = null;
                if (bucket !== null && item.price.isPositive()) {
                    funded = Math.max(0, Math.min(100, (availableByBucket.get(bucket.id) ?? Money.zero()).percentageOf(item.price)));
                }

                return {
                    id: item.id,
                    name: item.name,
                    price: item.price.toFloat(),
                    currency: item.currency,
                    importance: item.importance,
                    desiredBy: item.desired_by,
                    status: item.status,
                    statusLabel: label('wishlist_status', item.status),
                    purchasedOn: item.purchased_on,
                    projectId: item.project_id,
                    bucket: bucket ? { id: bucket.id, name: bucket.name } : null,
                    allowedAccountIds: item.allowed_account_ids ?? [],
                    fundedPercent: funded,
                    url: item.url,
                    notes: item.notes,
                };
            }),
            buckets: select<Bucket>(tables.buckets, `SELECT * FROM buckets WHERE user_id = ? AND kind = 'savings' ORDER BY priority, id`, [owner.id])
                .map((bucket) => ({ id: bucket.id, name: bucket.name, currency: bucket.currency, allowed_account_ids: bucket.allowed_account_ids })),
            accounts: activeAccountOptions(owner),
            categories: categoryOptions(owner, 'expense', ['id', 'name', 'icon', 'color']),
            currencies: currenciesOrDefault(owner),
            projectKinds: options('project_kind'),
        });
    },

    'App/Modules/Planning/Http/Controllers/WishlistItemController@store': (request) => {
        const owner = user(request);
        const data = validate(request.input, itemRules(request));
        insert(tables.wishlist_items, { ...itemAttributes(data, owner.currency_default), user_id: owner.id, status: 'wanted' });

        return back({ success: __('wishlist.saved') });
    },

    'App/Modules/Planning/Http/Controllers/WishlistItemController@update': (request) => {
        const item = ownItem(request);
        const data = validate(request.input, { ...itemRules(request), status: ['nullable', 'in:wanted,dropped'] });
        const attributes: Record<string, unknown> = itemAttributes(data, item.currency);
        if (item.status !== 'purchased' && filled(data.status)) attributes.status = data.status;
        update(tables.wishlist_items, item.id, attributes);

        return back({ success: __('wishlist.saved') });
    },

    'App/Modules/Planning/Http/Controllers/WishlistItemController@destroy': (request) => {
        const item = ownItem(request);
        run('DELETE FROM scenario_lines WHERE wishlist_item_id = ?', [item.id]);
        destroyRow(tables.wishlist_items, item.id);

        return back({ success: __('wishlist.deleted') });
    },

    'App/Modules/Planning/Http/Controllers/WishlistItemController@bulkDestroy': (request) => {
        const owner = user(request);
        const ids = idsFrom(request.input);
        let count = 0;
        for (const item of select<WishlistItem>(tables.wishlist_items, `SELECT * FROM wishlist_items WHERE user_id = ? AND id IN (${placeholders(ids)}) ORDER BY id`, [owner.id, ...ids])) {
            run('DELETE FROM scenario_lines WHERE wishlist_item_id = ?', [item.id]);
            destroyRow(tables.wishlist_items, item.id);
            count++;
        }

        return back({ success: __('messages.bulk.deleted', { count }) });
    },

    'App/Modules/Planning/Http/Controllers/WishlistItemController@purchase': (request) => {
        const owner = user(request);
        const item = ownItem(request);
        const data = validate(request.input, {
            account_id: ['required', 'integer', userAccountExists(owner)],
            category_id: ['required', 'integer', visibleCategoryExists(owner, 'expense')],
            amount: ['nullable', 'numeric', 'gt:0'],
            date: ['nullable', 'date'],
        });

        const accountId = Number(data.account_id);
        if (String(accountCurrency(owner, accountId) ?? '').toUpperCase() !== item.currency) {
            throw new ValidationError({ account_id: [__('wishlist.currency_mismatch')] });
        }
        const bucket = item.bucket_id ? find<Bucket>(tables.buckets, item.bucket_id) : null;
        if (!wishlist.itemAcceptsAccount(item, accountId) || (bucket !== null && !B.acceptsAccount(bucket, accountId))) {
            throw new ValidationError({ account_id: [__('wishlist.account_not_allowed')] });
        }

        if (item.status === 'purchased') return back({ error: __('wishlist.already_purchased') });

        wishlist.purchase(owner, item, data);

        return back({ success: __('wishlist.purchased') });
    },

    'App/Modules/Planning/Http/Controllers/WishlistItemController@unpurchase': (request) => {
        const item = ownItem(request);
        if (item.status !== 'purchased') return back({ error: __('wishlist.not_purchased') });

        wishlist.undoPurchase(user(request), item);

        return back({ success: __('wishlist.unpurchased') });
    },

    'App/Modules/Planning/Http/Controllers/ProjectController@store': (request) => {
        insert(tables.projects, { ...validate(request.input, projectRules()), user_id: user(request).id });

        return back({ success: __('wishlist.project_saved') });
    },

    'App/Modules/Planning/Http/Controllers/ProjectController@update': (request) => {
        const project = ownProject(request);
        update(tables.projects, project.id, validate(request.input, projectRules()));

        return back({ success: __('wishlist.project_saved') });
    },

    'App/Modules/Planning/Http/Controllers/ProjectController@destroy': (request) => {
        const project = ownProject(request);
        destroyRow(tables.projects, project.id);

        return back({ success: __('wishlist.project_deleted') });
    },
};

// ---- Savings goals -----------------------------------------------------------------------------------

const GOAL_ICONS = ['flag', 'banknotes', 'wallet', 'home', 'calendar', 'chart-pie', 'arrow-trending-up', 'tag', 'sun', 'check-circle', 'cog', 'document-chart-bar'];

function goalRules(): Rules {
    return {
        name: ['required', 'string', 'max:255'],
        target_amount: ['required', 'numeric', 'gt:0'],
        currency: ['required', 'string', 'size:3'],
        target_date: ['nullable', 'date', 'after:today'],
        icon: ['required', 'string', 'max:32'],
        color: ['required', 'string', 'max:7'],
    };
}

function ownGoal(request: Request, key = 'savingsGoal', trashed = false): SavingsGoal {
    return selectOne<SavingsGoal>(
        tables.savings_goals,
        `SELECT * FROM savings_goals WHERE id = ? AND user_id = ? AND deleted_at IS ${trashed ? 'NOT NULL' : 'NULL'}`,
        [request.params[key], user(request).id],
    ) ?? notFound();
}

const goalHandlers: Record<string, Handler> = {
    'App/Modules/Planning/Http/Controllers/SavingsGoalController@index': (request) => {
        const owner = user(request);
        const today = D.today();
        const goals = select<SavingsGoal>(
            tables.savings_goals,
            `SELECT * FROM savings_goals WHERE user_id = ? AND deleted_at IS NULL AND status IN ('active', 'completed')
             ORDER BY status, target_date IS NOT NULL, target_date, id`,
            [owner.id],
        ).map((goal) => {
            const saved = savedFor(goal.id);
            const percentage = saved.percentageOf(goal.target_amount);
            let suggestedMonthly: Money | null = null;
            let schedule: string | null = null;

            if (goal.target_date && goal.status === 'active') {
                const monthsRemaining = Math.max(1, Math.ceil(D.floatDiffInMonths(today, goal.target_date, false)));
                const remaining = goal.target_amount.subtract(saved);
                suggestedMonthly = remaining.isPositive() ? remaining.divide(monthsRemaining) : Money.zero();
                schedule = goalSchedule(goal, saved, today);
            }

            return {
                id: goal.id,
                name: goal.name,
                targetAmount: goal.target_amount.toFloat(),
                currency: goal.currency,
                targetDate: goal.target_date,
                icon: goal.icon,
                color: goal.color,
                status: goal.status,
                saved: saved.toFloat(),
                percentage: Math.min(percentage, 100),
                suggestedMonthly: suggestedMonthly?.toFloat() ?? null,
                schedule,
            };
        });

        return inertia('SavingsGoals/Index', {
            goals,
            currencies: currenciesOrDefault(owner),
            iconChoices: GOAL_ICONS,
            trashedGoals: select<SavingsGoal>(tables.savings_goals, 'SELECT * FROM savings_goals WHERE user_id = ? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC, id DESC', [owner.id])
                .map((goal) => ({ id: goal.id, name: goal.name, targetAmount: goal.target_amount.toFloat(), currency: goal.currency })),
        });
    },

    'App/Modules/Planning/Http/Controllers/SavingsGoalController@store': (request) => {
        const data = validate(request.input, goalRules());
        insert(tables.savings_goals, { ...data, target_amount: Money.of(data.target_amount), user_id: user(request).id, status: 'active' });

        return back({ success: __('savings-goals.saved') });
    },

    'App/Modules/Planning/Http/Controllers/SavingsGoalController@update': (request) => {
        const goal = ownGoal(request);
        const data = validate(request.input, goalRules());
        update(tables.savings_goals, goal.id, { ...data, target_amount: Money.of(data.target_amount) });

        return back({ success: __('savings-goals.saved') });
    },

    'App/Modules/Planning/Http/Controllers/SavingsGoalController@destroy': (request) => {
        softDelete(tables.savings_goals, ownGoal(request).id);

        return back({ success: __('savings-goals.deleted') });
    },

    'App/Modules/Planning/Http/Controllers/SavingsGoalController@bulkDestroy': (request) => {
        const owner = user(request);
        const ids = idsFrom(request.input);
        let count = 0;
        for (const goal of select<SavingsGoal>(tables.savings_goals, `SELECT * FROM savings_goals WHERE user_id = ? AND deleted_at IS NULL AND id IN (${placeholders(ids)}) ORDER BY id`, [owner.id, ...ids])) {
            softDelete(tables.savings_goals, goal.id);
            count++;
        }

        return back({ success: __('messages.bulk.deleted', { count }) });
    },

    'App/Modules/Planning/Http/Controllers/SavingsGoalController@restore': (request) => {
        restore(tables.savings_goals, ownGoal(request, 'id', true).id);

        return back({ success: __('savings-goals.restored') });
    },

    'App/Modules/Planning/Http/Controllers/SavingsGoalController@forceDestroy': (request) => {
        const goal = ownGoal(request, 'id', true);
        run('DELETE FROM savings_goal_contributions WHERE savings_goal_id = ?', [goal.id]);
        destroyRow(tables.savings_goals, goal.id);

        return back({ success: __('savings-goals.purged') });
    },

    'App/Modules/Planning/Http/Controllers/SavingsGoalController@contribute': (request) => {
        const goal = ownGoal(request);
        const data = validate(request.input, { amount: ['required', 'numeric', 'gt:0'], date: ['required', 'date'] });

        insert(tables.savings_goal_contributions, { savings_goal_id: goal.id, amount: Money.of(data.amount), date: String(data.date).slice(0, 10) });

        const saved = savedFor(goal.id);
        if (!saved.lessThan(goal.target_amount) && goal.status === 'active') update(tables.savings_goals, goal.id, { status: 'completed' });

        return back({ success: __('savings-goals.contribution_recorded') });
    },
};

// ---- Recurring transactions ----------------------------------------------------------------------------

function recurringRules(owner: User): Rules {
    return {
        type: ['required', 'in:income,expense'],
        account_id: ['required', 'integer', userAccountExists(owner)],
        category_id: ['required', 'integer', visibleCategoryExists(owner)],
        amount: ['required', 'numeric', 'gt:0'],
        description: ['nullable', 'string', 'max:255'],
        frequency: ['required', 'in:weekly,biweekly,monthly,yearly'],
        next_due_date: ['required', 'date'],
        end_date: ['nullable', 'date', 'after:next_due_date'],
    };
}

function recurringAttributes(data: Record<string, any>) {
    return {
        ...data,
        amount: Money.of(data.amount),
        next_due_date: String(data.next_due_date).slice(0, 10),
        end_date: data.end_date ? String(data.end_date).slice(0, 10) : null,
    };
}

function ownRecurring(request: Request): RecurringTransaction {
    return selectOne<RecurringTransaction>(
        tables.recurring_transactions,
        'SELECT * FROM recurring_transactions WHERE id = ? AND user_id = ?',
        [request.params.recurringTransaction, user(request).id],
    ) ?? notFound();
}

const recurringHandlers: Record<string, Handler> = {
    'App/Modules/Planning/Http/Controllers/RecurringTransactionController@index': (request) => {
        const owner = user(request);
        const recurrences = select<RecurringTransaction>(
            tables.recurring_transactions,
            'SELECT * FROM recurring_transactions WHERE user_id = ? ORDER BY next_due_date, id',
            [owner.id],
        ).map((recurring) => {
            const account = findAccount(owner, recurring.account_id, { withTrashed: true });
            const category = find<Category>(tables.categories, recurring.category_id, { withTrashed: true });

            return {
                id: recurring.id,
                type: recurring.type,
                description: recurring.description,
                amount: recurring.amount.toFloat(),
                account: { id: account?.id ?? recurring.account_id, name: account?.name ?? '?', currency: account?.currency ?? owner.currency_default },
                category: { id: category?.id ?? recurring.category_id, name: category?.name ?? '?', icon: category?.icon ?? 'tag', color: category?.color ?? '#6b7280' },
                frequency: recurring.frequency,
                frequencyLabel: label('recurring_frequency', recurring.frequency),
                nextDueDate: recurring.next_due_date,
                endDate: recurring.end_date,
                isActive: recurring.is_active,
            };
        });

        return inertia('RecurringTransactions/Index', {
            recurrences,
            accounts: activeAccountOptions(owner),
            expenseCategories: categoryOptions(owner, 'expense'),
            incomeCategories: categoryOptions(owner, 'income'),
            frequencies: options('recurring_frequency'),
        });
    },

    'App/Modules/Planning/Http/Controllers/RecurringTransactionController@store': (request) => {
        const owner = user(request);
        insert(tables.recurring_transactions, { ...recurringAttributes(validate(request.input, recurringRules(owner))), user_id: owner.id, is_active: true });

        return back({ success: __('recurring-transactions.saved') });
    },

    'App/Modules/Planning/Http/Controllers/RecurringTransactionController@update': (request) => {
        const recurring = ownRecurring(request);
        update(tables.recurring_transactions, recurring.id, recurringAttributes(validate(request.input, recurringRules(user(request)))));

        return back({ success: __('recurring-transactions.saved') });
    },

    'App/Modules/Planning/Http/Controllers/RecurringTransactionController@toggleActive': (request) => {
        const recurring = ownRecurring(request);
        update(tables.recurring_transactions, recurring.id, { is_active: !recurring.is_active });

        return back();
    },

    'App/Modules/Planning/Http/Controllers/RecurringTransactionController@bulkDestroy': (request) => {
        const owner = user(request);
        const ids = idsFrom(request.input);
        let count = 0;
        for (const recurring of select<RecurringTransaction>(tables.recurring_transactions, `SELECT * FROM recurring_transactions WHERE user_id = ? AND id IN (${placeholders(ids)}) ORDER BY id`, [owner.id, ...ids])) {
            destroyRow(tables.recurring_transactions, recurring.id);
            count++;
        }

        return back({ success: __('messages.bulk.deleted', { count }) });
    },

    'App/Modules/Planning/Http/Controllers/RecurringTransactionController@destroy': (request) => {
        destroyRow(tables.recurring_transactions, ownRecurring(request).id);

        return back({ success: __('recurring-transactions.deleted') });
    },
};

export const planningHandlers: Record<string, Handler> = {
    ...bucketHandlers,
    ...plannedEventHandlers,
    ...plannerHandlers,
    ...wishlistHandlers,
    ...goalHandlers,
    ...recurringHandlers,
};


import { clearListeners, listen } from './events';
import type { User } from './models';
import { catalog, getLocale } from './support/lang';
import { allocateIncome, releaseIncome } from './planning/buckets';
import { checkBudgetThreshold, checkLowAccountBalance } from './notifications/notifications';
import { registerHandlers, shareProps } from './http/kernel';
import { identityHandlers } from './http/controllers/identity';
import { ledgerHandlers } from './http/controllers/ledger';
import { planningHandlers } from './http/controllers/planning';
import { reportingHandlers, topbarProps } from './http/controllers/reporting';
import { mobileHandlers } from './http/controllers/mobile';
import { modelTimestamp } from './http/support';

/**
 * Wires the server together like Jura's service providers: event listeners (Ledger -> Planning,
 * Notifications), controllers and the props Inertia shares with every page.
 */

/** UiMessages::for(): the ui/* groups and messages.php, with English filling any gap. */
function uiMessages(locale: string): Record<string, unknown> {
    const merge = (base: any, override: any): any => {
        if (Array.isArray(base) || Array.isArray(override) || typeof base !== 'object' || typeof override !== 'object' || !base || !override) return override ?? base;
        const result: Record<string, unknown> = { ...base };
        for (const [key, value] of Object.entries(override)) result[key] = key in base ? merge(base[key], value) : value;

        return result;
    };
    const pick = (lang: string) => {
        const messages = catalog(lang) as Record<string, unknown>;

        return { ui: messages.ui, messages: messages.messages };
    };

    return locale === 'en' ? pick('en') : merge(pick('en'), pick(locale));
}

const messageCache = new Map<string, Record<string, unknown>>();

function cachedMessages(locale: string) {
    if (!messageCache.has(locale)) messageCache.set(locale, uiMessages(locale));

    return messageCache.get(locale);
}

/** The user as Laravel serializes it (no password or remember token). */
export function serializeUser(user: User | null) {
    if (!user) return null;
    const { password: _password, remember_token: _token, ...visible } = user as User & { remember_token?: string };

    return {
        ...visible,
        email_verified_at: modelTimestamp(visible.email_verified_at),
        created_at: modelTimestamp(visible.created_at),
        updated_at: modelTimestamp(visible.updated_at),
    };
}

export function bootServer(): void {
    clearListeners();
    listen('IncomeRecorded', (event) => allocateIncome(event.user, event.transactionId, event.accountId, event.amount, event.currency, event.date));
    listen('IncomeRemoved', (event) => releaseIncome(event.user, event.transactionId));
    listen('TransactionsMutated', checkBudgetThreshold);
    listen('TransactionsMutated', checkLowAccountBalance);

    registerHandlers({
        ...identityHandlers,
        ...ledgerHandlers,
        ...planningHandlers,
        ...reportingHandlers,
        ...mobileHandlers,
    });

    shareProps((request) => {
        const locale = getLocale();

        return {
            appName: 'Jura',
            i18n: { locale, messages: cachedMessages(locale) },
            auth: { user: serializeUser(request.user) },
            ...topbarProps(request.user),
        };
    });
}

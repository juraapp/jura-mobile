import bcrypt from 'bcryptjs';
import { all, first, run, transaction as dbTransaction } from '../../db/connection';
import { find, insert, tables, update } from '../../db/model';
import type { User } from '../../models';
import { __ } from '../../support/lang';
import * as D from '../../support/date';
import { back, inertia, redirect, session, type Handler, type Request } from '../kernel';
import { user } from '../support';
import { ValidationError, unique, validate } from '../validation';

/** Identity: local sign-in (register, log in/out, password), profile and preferences. */

const DATE_FORMATS = ['auto', 'iso', 'mdy', 'dmy', 'medium'];
const TIME_FORMATS = ['auto', '12h', '24h'];
const DECIMAL_SEPARATORS = ['.', ','];
const THOUSANDS_SEPARATORS = [',', '.', ' ', 'none'];
const CURRENCY_DISPLAYS = ['auto', 'symbol', 'code', 'none'];
const CURRENCY_POSITIONS = ['auto', 'before', 'before_space', 'after', 'after_space'];

const TIMEZONES = ['America/Bogota', 'America/Mexico_City', 'America/Lima', 'America/Santiago', 'America/Argentina/Buenos_Aires', 'UTC'];
const CURRENCIES = [
    { value: 'COP', label: 'COP — Colombian peso' },
    { value: 'USD', label: 'USD — US dollar' },
    { value: 'EUR', label: 'EUR — Euro' },
    { value: 'MXN', label: 'MXN — Mexican peso' },
];

const authFailed = () => ({
    en: 'These credentials do not match our records.',
    es: 'Estas credenciales no coinciden con nuestros registros.',
}[(find<User>(tables.users, session.userId ?? 0)?.locale ?? deviceLanguage())] ?? 'These credentials do not match our records.');

function deviceLanguage(): 'en' | 'es' {
    const language = typeof navigator !== 'undefined' ? navigator.language ?? 'en' : 'en';

    return language.toLowerCase().startsWith('es') ? 'es' : 'en';
}

function deviceTimezone(): string {
    try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Bogota';
    } catch {
        return 'America/Bogota';
    }
}

function isTimezone(value: unknown): boolean {
    try {
        new Intl.DateTimeFormat('en', { timeZone: String(value) });

        return true;
    } catch {
        return false;
    }
}

const PASSWORD_MIN = 8;

function emailTaken(email: unknown, ignoreId: number | null = null): boolean {
    return first('SELECT 1 FROM users WHERE lower(email) = lower(?) AND id IS NOT ?', [String(email), ignoreId]) !== undefined;
}

const passwordRules = ['required', 'string', `min:${PASSWORD_MIN}`, 'confirmed'];

function checkCurrentPassword(owner: User, field: string, value: unknown): void {
    if (typeof value !== 'string' || !bcrypt.compareSync(value, owner.password)) {
        throw new ValidationError({ [field]: [owner.locale === 'es' ? 'La contraseña es incorrecta.' : 'The password is incorrect.'] });
    }
}

/** Removes a user and everything they own. */
export function deleteUserData(userId: number): void {
    dbTransaction(() => {
        run('DELETE FROM allocations WHERE user_id = ?', [userId]);
        run('DELETE FROM bucket_cycles WHERE user_id = ?', [userId]);
        run('DELETE FROM scenario_lines WHERE scenario_id IN (SELECT id FROM scenarios WHERE user_id = ?)', [userId]);
        run('DELETE FROM scenarios WHERE user_id = ?', [userId]);
        run('DELETE FROM wishlist_items WHERE user_id = ?', [userId]);
        run('DELETE FROM projects WHERE user_id = ?', [userId]);
        run('DELETE FROM planned_events WHERE user_id = ?', [userId]);
        run('DELETE FROM planned_event_series WHERE user_id = ?', [userId]);
        run('UPDATE buckets SET overflow_bucket_id = NULL, step_up_after_bucket_id = NULL WHERE user_id = ?', [userId]);
        run('DELETE FROM buckets WHERE user_id = ?', [userId]);
        run('DELETE FROM savings_goal_contributions WHERE savings_goal_id IN (SELECT id FROM savings_goals WHERE user_id = ?)', [userId]);
        run('DELETE FROM savings_goals WHERE user_id = ?', [userId]);
        run('DELETE FROM transactions WHERE user_id = ?', [userId]);
        run('DELETE FROM recurring_transactions WHERE user_id = ?', [userId]);
        run('DELETE FROM categories WHERE user_id = ?', [userId]);
        run('DELETE FROM accounts WHERE user_id = ?', [userId]);
        run(`DELETE FROM notifications WHERE notifiable_id = ? AND notifiable_type LIKE '%User'`, [userId]);
        run('DELETE FROM users WHERE id = ?', [userId]);
    });
}

export function hasAnyUser(): boolean {
    return first('SELECT 1 FROM users LIMIT 1') !== undefined;
}

export const identityHandlers: Record<string, Handler> = {
    'closure:/': (request) => redirect(request.user ? '/dashboard' : (hasAnyUser() ? '/login' : '/register')),

    // ---- Registration & sign-in -----------------------------------------------------------
    'App/Modules/Identity/Http/Controllers/Auth/RegisteredUserController@create': () => inertia('Auth/Register'),

    'App/Modules/Identity/Http/Controllers/Auth/RegisteredUserController@store': (request) => {
        const data = validate(request.input, {
            name: ['required', 'string', 'max:255'],
            email: ['required', 'string', 'lowercase', 'email', 'max:255', unique((value) => !emailTaken(value))],
            password: passwordRules,
        });

        const now = D.timestamp();
        const created = insert<User>(tables.users, {
            name: data.name,
            email: data.email,
            password: bcrypt.hashSync(String(data.password), 10),
            email_verified_at: now,
            currency_default: 'COP',
            locale: deviceLanguage(),
            timezone: deviceTimezone(),
        });
        session.login(created, true);

        return redirect('/dashboard');
    },

    // On a fresh install there is nobody to log in yet: start with registration.
    'App/Modules/Identity/Http/Controllers/Auth/AuthenticatedSessionController@create': () => (!hasAnyUser() ? redirect('/register') : inertia('Auth/Login', {
        canResetPassword: true,
        status: null,
        canRegister: true,
    })),

    'App/Modules/Identity/Http/Controllers/Auth/AuthenticatedSessionController@store': (request) => {
        const data = validate(request.input, { email: ['required', 'string', 'email'], password: ['required', 'string'] });
        const found = all<User>('SELECT * FROM users WHERE lower(email) = lower(?) LIMIT 1', [data.email])[0];

        if (!found || !bcrypt.compareSync(String(data.password), found.password)) {
            throw new ValidationError({ email: [authFailed()] });
        }

        session.login(found, Boolean(request.input.remember));

        return redirect('/dashboard');
    },

    'App/Modules/Identity/Http/Controllers/Auth/AuthenticatedSessionController@destroy': () => {
        session.logout();

        return redirect('/');
    },

    // Jura on a phone has no mail server: "forgot password" erases this device's account instead.
    'App/Modules/Identity/Http/Controllers/Auth/PasswordResetLinkController@create': () => inertia('Auth/ForgotPassword', { status: null, offline: true }),

    'App/Modules/Identity/Http/Controllers/Auth/PasswordResetLinkController@store': (request) => {
        const data = validate(request.input, { email: ['required', 'email'], confirm: ['required', 'accepted' as never] });
        const found = all<User>('SELECT * FROM users WHERE lower(email) = lower(?) LIMIT 1', [data.email])[0];
        if (!found) throw new ValidationError({ email: [authFailed()] });

        deleteUserData(found.id);

        return redirect('/register');
    },

    'App/Modules/Identity/Http/Controllers/Auth/NewPasswordController@create': () => redirect('/forgot-password'),
    'App/Modules/Identity/Http/Controllers/Auth/NewPasswordController@store': () => redirect('/forgot-password'),

    // Accounts on the device are verified from the start.
    'App/Modules/Identity/Http/Controllers/Auth/EmailVerificationPromptController@__invoke': () => redirect('/dashboard'),
    'App/Modules/Identity/Http/Controllers/Auth/VerifyEmailController@__invoke': () => redirect('/dashboard'),
    'App/Modules/Identity/Http/Controllers/Auth/EmailVerificationNotificationController@store': () => back(),

    'App/Modules/Identity/Http/Controllers/Auth/ConfirmablePasswordController@show': () => inertia('Auth/ConfirmPassword'),
    'App/Modules/Identity/Http/Controllers/Auth/ConfirmablePasswordController@store': (request) => {
        checkCurrentPassword(user(request), 'password', request.input.password);

        return redirect('/dashboard');
    },

    'App/Modules/Identity/Http/Controllers/Auth/PasswordController@update': (request) => {
        const owner = user(request);
        const data = validate(request.input, { current_password: ['required'], password: passwordRules });
        checkCurrentPassword(owner, 'current_password', data.current_password);
        update(tables.users, owner.id, { password: bcrypt.hashSync(String(data.password), 10) });

        return back();
    },

    // ---- Profile ----------------------------------------------------------------------------
    'App/Modules/Identity/Http/Controllers/ProfileController@edit': () => inertia('Profile/Edit', { mustVerifyEmail: false, status: null }),

    'App/Modules/Identity/Http/Controllers/ProfileController@update': (request) => {
        const owner = user(request);
        const data = validate(request.input, {
            name: ['required', 'string', 'max:255'],
            email: ['required', 'string', 'lowercase', 'email', 'max:255', unique((value) => !emailTaken(value, owner.id))],
        });
        update(tables.users, owner.id, data);

        return redirect('/profile');
    },

    'App/Modules/Identity/Http/Controllers/ProfileController@destroy': (request) => {
        const owner = user(request);
        validate(request.input, { password: ['required'] });
        checkCurrentPassword(owner, 'password', request.input.password);

        session.logout();
        deleteUserData(owner.id);

        return redirect('/');
    },

    // ---- Preferences ------------------------------------------------------------------------
    'App/Modules/Identity/Http/Controllers/PreferenceController@edit': () => inertia('Preferences/Edit', {
        currencies: CURRENCIES,
        timezones: [...new Set([deviceTimezone(), ...TIMEZONES])],
    }),

    'App/Modules/Identity/Http/Controllers/PreferenceController@update': (request: Request) => {
        const data = validate(request.input, {
            currency_default: ['required', 'string', 'size:3'],
            locale: ['required', 'in:es,en'],
            timezone: ['required', (attribute, value, fail) => (isTimezone(value) ? null : fail(`The ${attribute} field must be a valid timezone.`))],
            date_format: ['required', `in:${DATE_FORMATS.join(',')}`],
            time_format: ['required', `in:${TIME_FORMATS.join(',')}`],
            decimal_separator: ['nullable', `in:${DECIMAL_SEPARATORS.join(',')}`, 'different:thousands_separator'],
            thousands_separator: ['nullable', (attribute, value, fail) => (THOUSANDS_SEPARATORS.includes(String(value)) ? null : fail(`The selected ${attribute.replaceAll('_', ' ')} is invalid.`))],
            fraction_digits: ['nullable', 'integer', 'between:0,2'],
            currency_display: ['required', `in:${CURRENCY_DISPLAYS.join(',')}`],
            currency_position: ['required', `in:${CURRENCY_POSITIONS.join(',')}`],
        });

        update(tables.users, user(request).id, data);
        const saved = find<User>(tables.users, user(request).id) as User;

        return back({ success: __('preferences.saved', {}, saved.locale) });
    },
};

export { CURRENCIES, TIMEZONES };

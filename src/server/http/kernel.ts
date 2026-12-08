import { find, tables } from '../db/model';
import type { User } from '../models';
import { setLocale } from '../support/lang';
import { setTimezone } from '../support/date';
import { ValidationError, sanitize } from './validation';
import manifest from './routeManifest.json';
import mobileManifest from './mobileRoutes.json';

/**
 * The on-device "server": matches a request against Jura's route table, runs the middleware
 * (guest/auth/verified, user locale) and the controller, and returns an Inertia page, a redirect,
 * JSON or a file. The Inertia client adapter (src/bridge) turns these into HTTP-like responses.
 */

export interface RouteDefinition {
    method: string;
    uri: string;
    name?: string;
    action: string;
    defaults?: Record<string, string>;
    middleware: string[];
}

/** Jura's routes (extracted from routes/web.php and routes/auth.php) plus the phone-only ones (backups). */
export const routes = [...(mobileManifest as RouteDefinition[]), ...(manifest as RouteDefinition[])];

export interface Request {
    method: string;
    path: string;
    url: string;
    query: Record<string, any>;
    body: Record<string, any>;
    input: Record<string, any>;
    files: Record<string, File | Blob>;
    headers: Record<string, string>;
    params: Record<string, string>;
    route: RouteDefinition;
    user: User | null;
    isInertia: boolean;
    expectsJson: boolean;
}

export type Response =
    | { kind: 'inertia'; component: string; props: Record<string, unknown> }
    | { kind: 'redirect'; to: string; flash?: Record<string, unknown>; errors?: Record<string, string[]> }
    | { kind: 'json'; status: number; body: unknown }
    | { kind: 'file'; filename: string; mime: string; data: Uint8Array | string };

export type Handler = (request: Request) => Response | Promise<Response>;

export class HttpError extends Error {
    constructor(readonly status: number, message = '') {
        super(message || (status === 404 ? 'Not Found' : status === 403 ? 'This action is unauthorized.' : 'Error'));
    }
}

export const notFound = (): never => {
    throw new HttpError(404);
};

export const forbidden = (): never => {
    throw new HttpError(403);
};

export function abortIf(condition: boolean, status = 404): void {
    if (condition) throw new HttpError(status);
}

export function inertia(component: string, props: Record<string, unknown> = {}): Response {
    return { kind: 'inertia', component, props };
}

export function back(flash: Record<string, unknown> = {}, errors?: Record<string, string[]>): Response {
    return { kind: 'redirect', to: 'back', flash, errors };
}

export function redirect(to: string, flash: Record<string, unknown> = {}): Response {
    return { kind: 'redirect', to, flash };
}

export function json(body: unknown, status = 200): Response {
    return { kind: 'json', status, body };
}

export function download(filename: string, mime: string, data: Uint8Array | string): Response {
    return { kind: 'file', filename, mime, data };
}

// ---- Session & auth -------------------------------------------------------------------------

export interface KeyValueStore {
    get(key: string): string | null;
    set(key: string, value: string): void;
    remove(key: string): void;
}

const memoryStore = (): KeyValueStore => {
    const values = new Map<string, string>();

    return {
        get: (key) => values.get(key) ?? null,
        set: (key, value) => void values.set(key, value),
        remove: (key) => void values.delete(key),
    };
};

/** Where "remember me" sign-ins survive restarts (localStorage in the app, memory in tests). */
let persistentStore: KeyValueStore = memoryStore();

export function usePersistentStore(store: KeyValueStore): void {
    persistentStore = store;
}

const SESSION_KEY = 'jura.session.user';

export const session = {
    userId: null as number | null,
    flash: {} as Record<string, unknown>,
    errors: {} as Record<string, string[]>,

    restore(): void {
        const stored = persistentStore.get(SESSION_KEY);
        this.userId = stored ? Number(stored) : null;
    },

    login(user: User, remember: boolean): void {
        this.userId = user.id;
        if (remember) persistentStore.set(SESSION_KEY, String(user.id));
        else persistentStore.remove(SESSION_KEY);
    },

    logout(): void {
        this.userId = null;
        this.flash = {};
        this.errors = {};
        persistentStore.remove(SESSION_KEY);
    },
};

export function currentUser(): User | null {
    if (session.userId === null) return null;
    const user = find<User>(tables.users, session.userId);
    if (!user) session.logout();

    return user;
}

// ---- Routing ----------------------------------------------------------------------------------

let handlers: Record<string, Handler> = {};
let sharedProps: (request: Request) => Record<string, unknown> = () => ({});

export function registerHandlers(map: Record<string, Handler>): void {
    handlers = { ...handlers, ...map };
}

export function shareProps(resolver: (request: Request) => Record<string, unknown>): void {
    sharedProps = resolver;
}

function compile(uri: string): { regex: RegExp; names: string[] } {
    const names: string[] = [];
    const pattern = uri.replace(/\{(\w+)\??\}/g, (_, name) => {
        names.push(name);

        return '([^/]+)';
    });

    return { regex: new RegExp(`^${pattern}/?$`), names };
}

const compiled = new Map<RouteDefinition, { regex: RegExp; names: string[] }>();

export function match(method: string, path: string): { route: RouteDefinition; params: Record<string, string> } | null {
    const verb = method.toLowerCase() === 'head' ? 'get' : method.toLowerCase();
    for (const route of routes) {
        if (route.method !== verb) continue;
        let entry = compiled.get(route);
        if (!entry) {
            entry = compile(route.uri);
            compiled.set(route, entry);
        }
        const result = entry.regex.exec(path === '' ? '/' : path);
        if (result) {
            const params: Record<string, string> = {};
            entry.names.forEach((name, index) => (params[name] = decodeURIComponent(result[index + 1])));

            return { route, params };
        }
    }

    return null;
}

export function isAppPath(method: string, path: string): boolean {
    return match(method, path) !== null;
}

/** Parses a query string the way PHP does, including "a[]=1&a[]=2" and "filters[account]=3". */
export function parseQuery(search: string): Record<string, any> {
    const result: Record<string, any> = {};
    const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
    for (const [rawKey, value] of params) {
        const segments = rawKey.replace(/\]/g, '').split('[');
        let node = result;
        segments.forEach((segment, index) => {
            const last = index === segments.length - 1;
            if (segment === '') {
                if (!Array.isArray(node)) return;
                if (last) node.push(value);

                return;
            }
            if (last) {
                node[segment] = value;

                return;
            }
            node[segment] ??= segments[index + 1] === '' ? [] : {};
            node = node[segment];
        });
    }

    return result;
}

export interface IncomingRequest {
    method: string;
    url: string;
    body?: unknown;
    headers?: Record<string, string>;
}

async function readBody(body: unknown): Promise<{ data: Record<string, any>; files: Record<string, File | Blob> }> {
    if (body === undefined || body === null || body === '') return { data: {}, files: {} };
    if (typeof FormData !== 'undefined' && body instanceof FormData) {
        const data: Record<string, any> = {};
        const files: Record<string, File | Blob> = {};
        for (const [key, value] of body.entries()) {
            if (typeof value === 'string') data[key] = value;
            else files[key] = value;
        }

        return { data, files };
    }
    if (typeof body === 'string') {
        try {
            return { data: JSON.parse(body), files: {} };
        } catch {
            return { data: parseQuery(body), files: {} };
        }
    }

    return { data: body as Record<string, any>, files: {} };
}

export async function handle(incoming: IncomingRequest): Promise<Response> {
    const url = new URL(incoming.url, 'https://localhost');
    const headers = Object.fromEntries(Object.entries(incoming.headers ?? {}).map(([key, value]) => [key.toLowerCase(), String(value)]));
    const isInertia = 'x-inertia' in headers;
    const expectsJson = !isInertia && ((headers.accept ?? '').includes('json') || 'x-requested-with' in headers);

    let method = incoming.method.toLowerCase();
    const { data: bodyData, files } = await readBody(incoming.body);
    if (method === 'post' && typeof bodyData._method === 'string') method = bodyData._method.toLowerCase();

    const matched = match(method, url.pathname);
    if (!matched) {
        return expectsJson ? json({ message: 'Not Found' }, 404) : redirect('/');
    }

    const query = parseQuery(url.search);
    const body = sanitize(bodyData) as Record<string, any>;
    const request: Request = {
        method,
        path: url.pathname,
        url: url.pathname + url.search,
        query: sanitize(query) as Record<string, any>,
        body,
        input: { ...(sanitize(query) as Record<string, any>), ...body },
        files,
        headers,
        params: { ...(matched.route.defaults ?? {}), ...matched.params },
        route: matched.route,
        user: currentUser(),
        isInertia,
        expectsJson,
    };

    applyUserSettings(request.user);

    try {
        const guard = runMiddleware(request);
        if (guard) return guard;

        const { action } = matched.route;
        if (action.startsWith('redirect:')) return redirect(action.slice('redirect:'.length));
        const handler = handlers[action === 'closure' ? `closure:${matched.route.uri}` : action];
        if (!handler) throw new HttpError(404, `No handler for ${action}`);

        const response = await handler(request);
        if (response.kind === 'inertia') return renderPage(request, response);

        return response;
    } catch (error) {
        return handleError(request, error);
    }
}

function applyUserSettings(user: User | null): void {
    setLocale(user && ['en', 'es'].includes(user.locale) ? user.locale : 'en');
    if (user?.timezone) setTimezone(user.timezone);
}

function runMiddleware(request: Request): Response | null {
    const middleware = request.route.middleware;
    if (middleware.includes('guest') && request.user) return redirect('/dashboard');
    if (middleware.includes('auth') && !request.user) {
        return request.expectsJson ? json({ message: 'Unauthenticated.' }, 401) : redirect('/login');
    }

    return null;
}

function handleError(request: Request, error: unknown): Response {
    if (error instanceof ValidationError) {
        if (request.expectsJson) return json({ message: error.message, errors: error.errors }, 422);

        return back({}, error.errors);
    }

    if (error instanceof HttpError) {
        if (request.expectsJson) return json({ message: error.message }, error.status);
        const flash = { error: error.message };

        return request.method === 'get' ? redirect('/dashboard', flash) : back(flash);
    }

    console.error(error);
    const text = error instanceof Error ? error.message : String(error);
    if (request.expectsJson) return json({ message: text }, 500);

    return back({ error: text });
}

/** Builds the Inertia page: shared props, consumed flash and errors, then the controller's props. */
function renderPage(request: Request, response: Extract<Response, { kind: 'inertia' }>): Response {
    const errors = Object.fromEntries(Object.entries(session.errors).map(([field, messages]) => [field, messages[0]]));
    const flash = session.flash;
    session.errors = {};
    session.flash = {};

    return {
        kind: 'inertia',
        component: response.component,
        props: {
            ...sharedProps(request),
            flash: {
                success: flash.success ?? null,
                error: flash.error ?? null,
                warning: flash.warning ?? null,
                undo: flash.undo ?? null,
            },
            errors,
            ...response.props,
        },
    };
}

/** Called by the client adapter when it follows a redirect: the flash and errors live for one page. */
export function flashForNextPage(response: Extract<Response, { kind: 'redirect' }>): void {
    session.flash = { ...session.flash, ...(response.flash ?? {}) };
    if (response.errors) session.errors = { ...session.errors, ...response.errors };
}

export const INERTIA_VERSION = 'jura-mobile-1';

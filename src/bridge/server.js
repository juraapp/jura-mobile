// Connects the Vue app to the on-device server: an Inertia HTTP client, a fetch() for the few
// JSON calls the pages make, and file downloads from plain links.
import { flashForNextPage, handle, INERTIA_VERSION, isAppPath } from '@/server/http/kernel';
import { deliverFile } from '@/bridge/files';

const MAX_REDIRECTS = 5;

function currentUrl() {
    return window.location.pathname + window.location.search;
}

function withParams(url, params) {
    if (!params || !Object.keys(params).length) return url;
    const target = new URL(url, window.location.origin);
    Object.entries(params).forEach(([key, value]) => target.searchParams.set(key, value));

    return target.pathname + target.search;
}

function relative(url) {
    const target = new URL(url, window.location.origin);

    return target.pathname + target.search;
}

function pageObject(response, url) {
    return {
        component: response.component,
        props: response.props,
        url,
        version: INERTIA_VERSION,
        clearHistory: false,
        encryptHistory: false,
    };
}

/** Runs a request and follows redirects the way the browser follows them for an Inertia XHR. */
async function dispatch({ method, url, body, headers }) {
    const referer = currentUrl();
    let response = await handle({ method, url, body, headers });
    let finalUrl = relative(url);

    for (let hop = 0; response.kind === 'redirect' && hop < MAX_REDIRECTS; hop++) {
        flashForNextPage(response);
        finalUrl = response.to === 'back' ? referer : response.to;
        response = await handle({ method: 'GET', url: finalUrl, headers });
    }

    return { response, url: finalUrl };
}

/** The Inertia HTTP client: every visit, form submit and partial reload ends up here. */
export const inertiaHttpClient = {
    async request(config) {
        const url = withParams(config.url, config.params);
        const { response, url: finalUrl } = await dispatch({
            method: (config.method ?? 'get').toUpperCase(),
            url,
            body: config.data,
            headers: { ...(config.headers ?? {}), 'X-Inertia': 'true' },
        });

        if (response.kind === 'inertia') {
            return {
                status: 200,
                data: JSON.stringify(pageObject(response, finalUrl)),
                headers: { 'x-inertia': 'true', 'content-type': 'application/json' },
            };
        }

        if (response.kind === 'file') {
            await deliverFile(response);

            return { status: 409, data: '', headers: { 'x-inertia-redirect': currentUrl() } };
        }

        return {
            status: response.status ?? 200,
            data: JSON.stringify(response.body ?? {}),
            headers: { 'content-type': 'application/json' },
        };
    },
};

/** The first page, rendered before Vue mounts. */
export async function initialPage() {
    const { response, url } = await dispatch({
        method: 'GET',
        url: currentUrl() === '/index.html' ? '/' : currentUrl(),
        headers: { 'X-Inertia': 'true' },
    });

    if (url !== currentUrl()) window.history.replaceState(window.history.state, '', url);

    return pageObject(response, url);
}

/** fetch() for app URLs (the transaction modal, CSV import, planner and bucket history) is answered on the device. */
export function installFetch() {
    const nativeFetch = window.fetch.bind(window);

    window.fetch = async (input, init = {}) => {
        const request = input instanceof Request ? input : null;
        const url = new URL(request ? request.url : String(input), window.location.origin);
        const method = (init.method ?? request?.method ?? 'GET').toUpperCase();

        if (url.origin !== window.location.origin || !isAppPath(method, url.pathname)) return nativeFetch(input, init);

        const headers = Object.fromEntries(new Headers(init.headers ?? request?.headers ?? {}).entries());
        if (!headers.accept) headers.accept = 'application/json';
        const { response } = await dispatch({ method, url: url.pathname + url.search, body: init.body ?? null, headers });

        if (response.kind === 'json') {
            return new Response(JSON.stringify(response.body), { status: response.status, headers: { 'Content-Type': 'application/json' } });
        }
        if (response.kind === 'file') {
            return new Response(response.data, { status: 200, headers: { 'Content-Type': response.mime } });
        }

        return new Response(JSON.stringify({ message: 'Unexpected response' }), { status: 500, headers: { 'Content-Type': 'application/json' } });
    };
}

/** Links to exports (PDF, CSV, template, backup) produce a file instead of navigating away. */
export function installDownloadLinks(onError) {
    document.addEventListener('click', async (event) => {
        if (event.defaultPrevented || event.button !== 0) return;
        const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
        if (!link) return;

        const url = new URL(link.getAttribute('href'), window.location.origin);
        if (url.origin !== window.location.origin || !isAppPath('GET', url.pathname)) return;
        if (!/\/(pdf|csv|template|backup|transactions)$/.test(url.pathname) || url.pathname === '/finances/transactions') return;

        event.preventDefault();
        try {
            const { response } = await dispatch({ method: 'GET', url: url.pathname + url.search, headers: {} });
            if (response.kind === 'file') await deliverFile(response);
        } catch (error) {
            onError?.(error);
        }
    }, true);
}

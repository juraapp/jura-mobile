import { beforeEach, describe, expect, it } from 'vitest';
import { all, first } from '../../src/server/db/connection';
import { routes } from '../../src/server/http/kernel';
import type { User } from '../../src/server/models';
import { seedDemoData } from '../../src/server/demo';
import { runScheduledJobs } from '../../src/server/scheduler';
import { actingAs, fetchJson, makeUser, visit } from '../helpers';

// Every page and JSON endpoint renders against realistic data (the DemoDataSeeder set).
let user: User;

beforeEach(() => {
    user = actingAs(makeUser({ locale: 'es' }));
    seedDemoData(user);
    runScheduledJobs(true);
});

describe('every screen renders', () => {
    const pages = routes.filter((route) => route.method === 'get' && route.middleware.includes('verified') && !/\{/.test(route.uri)
        && !/(pdf|csv|template|backup|transactions$|form-options)/.test(route.uri.split('/').pop() ?? '') && route.action !== 'redirect:/planning/buckets');

    it.each(pages.map((route) => [route.uri, route]))('GET %s', async (uri) => {
        const result = await visit('GET', uri);
        expect(result.response.kind, JSON.stringify(result.response).slice(0, 300)).toBe('inertia');
        expect(result.page?.props.flash).toMatchObject({ error: null });
    });

    it('bucket history, edit data and allocations', async () => {
        const bucket = first<{ id: number }>('SELECT id FROM buckets WHERE user_id = ? AND kind = ?', [user.id, 'spending'])!;
        expect((await visit('GET', `/planning/buckets/${bucket.id}/history`)).page?.component).toBe('Buckets/History');
        expect((await fetchJson('GET', `/planning/buckets/${bucket.id}/allocations`)).status).toBe(200);

        const transaction = first<{ id: number }>('SELECT id FROM transactions WHERE user_id = ?', [user.id])!;
        expect((await fetchJson('GET', `/finances/transactions/${transaction.id}/edit-data`)).status).toBe(200);
        expect((await fetchJson('GET', '/finances/transactions/form-options')).status).toBe(200);
    });

    it('the planner suggests and simulates', async () => {
        const items = all<{ id: number }>(`SELECT id FROM wishlist_items WHERE user_id = ? AND status = 'wanted'`, [user.id]).map((row) => row.id);
        const suggest = await fetchJson('POST', '/planning/planner/suggest', { currency: 'COP', view: 'conservative', horizon_months: 24, item_ids: items });
        expect(suggest.status).toBe(200);
        expect((suggest.body as any).suggestions.length).toBeGreaterThan(0);

        const simulate = await fetchJson('POST', '/planning/planner/simulate', { currency: 'COP', view: 'expected', horizon_months: 12, lines: items.map((id) => ({ item_id: id })) });
        expect(simulate.status).toBe(200);
    });

    it('exports PDFs and CSVs', async () => {
        const { handle } = await import('../../src/server/http/kernel');
        for (const url of ['/reports/monthly/pdf', '/reports/annual/pdf', '/reports/custom/csv', '/finances/transactions/import/template', '/settings/export/transactions', '/settings/export/backup']) {
            const response = await handle({ method: 'GET', url });
            expect(response.kind, url).toBe('file');
        }
    });

    it('pages switch filters and views', async () => {
        for (const url of ['/dashboard?evolutionMonths=12', '/planning/cash-flow?view=optimistic&months=12', '/reports/buckets?view=conservative',
            '/reports/projects?view=optimistic', '/reports/monthly?year=2026&month=2', '/reports/annual?year=2025', '/reports/custom?from=2026-01-01&to=2026-03-31',
            '/finances/transactions?page=1&q=rent', '/finances/expenses']) {
            expect((await visit('GET', url)).response.kind, url).toBe('inertia');
        }
    });
});

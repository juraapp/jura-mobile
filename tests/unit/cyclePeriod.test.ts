import { describe, expect, it } from 'vitest';
import { CyclePeriod } from '../../src/server/planning/support/cyclePeriod';

// Port of tests/Unit/CyclePeriodTest.php
const bounds = (cycle: CyclePeriod, date: string) => `${cycle.startOf(date)}..${cycle.endOf(date)}`;

describe('CyclePeriod', () => {
    it('a default monthly cycle is the calendar month', () => {
        const cycle = new CyclePeriod('monthly');
        expect(bounds(cycle, '2026-10-12')).toBe('2026-10-01..2026-10-31');
        expect(bounds(cycle, '2026-02-28')).toBe('2026-02-01..2026-02-28');
        expect(bounds(cycle, '2024-02-10')).toBe('2024-02-01..2024-02-29');
    });

    it('a monthly cycle can start on another day', () => {
        const cycle = new CyclePeriod('monthly', 1, '2026-01-15');
        expect(bounds(cycle, '2026-10-15')).toBe('2026-10-15..2026-11-14');
        expect(bounds(cycle, '2026-10-14')).toBe('2026-09-15..2026-10-14');
        expect(bounds(cycle, '2027-01-01')).toBe('2026-12-15..2027-01-14');
    });

    it('a start day past the end of a short month falls on its last day', () => {
        const cycle = new CyclePeriod('monthly', 1, '2026-01-31');
        expect(bounds(cycle, '2026-03-01')).toBe('2026-02-28..2026-03-30');
        expect(bounds(cycle, '2026-04-10')).toBe('2026-03-31..2026-04-29');
    });

    it('a multi-month cycle', () => {
        expect(bounds(new CyclePeriod('monthly', 3, '2026-01-01'), '2026-08-20')).toBe('2026-07-01..2026-09-30');
    });

    it('weekly and biweekly cycles', () => {
        const weekly = new CyclePeriod('weekly');
        const biweekly = new CyclePeriod('weekly', 2, '2026-10-05');
        expect(bounds(weekly, '2026-10-14')).toBe('2026-10-12..2026-10-18');
        expect(bounds(biweekly, '2026-10-14')).toBe('2026-10-05..2026-10-18');
        expect(bounds(biweekly, '2026-10-19')).toBe('2026-10-19..2026-11-01');
        expect(bounds(biweekly, '2026-10-01')).toBe('2026-09-21..2026-10-04');
    });

    it('a custom number of days', () => {
        const cycle = new CyclePeriod('daily', 10, '2026-10-01');
        expect(bounds(cycle, '2026-10-15')).toBe('2026-10-11..2026-10-20');
        expect(bounds(cycle, '2026-09-30')).toBe('2026-09-21..2026-09-30');
    });

    it('a yearly cycle can start mid year', () => {
        const cycle = new CyclePeriod('yearly', 1, '2020-08-01');
        expect(bounds(cycle, '2026-10-12')).toBe('2026-08-01..2027-07-31');
        expect(bounds(cycle, '2026-03-01')).toBe('2025-08-01..2026-07-31');
    });

    it('completed cycles between two dates', () => {
        const cycle = new CyclePeriod('monthly');
        expect(cycle.completedBetween('2026-07-20', '2026-10-12').map(([a, b]) => `${a}..${b}`))
            .toEqual(['2026-07-01..2026-07-31', '2026-08-01..2026-08-31', '2026-09-01..2026-09-30']);
        expect(cycle.completedBetween('2026-10-01', '2026-10-31')).toEqual([]);
        expect(cycle.completedBetween('2026-10-01', '2026-11-01')).toHaveLength(1);
    });

    it('describes itself in plain language', () => {
        expect(new CyclePeriod('monthly', 1, '2026-01-15').describe()).toBe('Every month from the 15th');
        expect(new CyclePeriod('weekly', 2).describe()).toBe('Every 2 weeks from Monday');
        expect(new CyclePeriod('daily', 10).describe()).toBe('Every 10 days');
        expect(new CyclePeriod('yearly', 1, '2020-08-01').describe()).toBe('Every year from August 1');
    });

    it('must repeat at least once', () => {
        expect(() => new CyclePeriod('monthly', 0)).toThrow();
    });
});

import { bcadd, bccomp, bcdiv, bcmul } from '../../support/bc';
import * as D from '../../support/date';
import { Money } from '../../support/money';

const SCALE = 10;

/**
 * Projects the interest an account earns day by day: it accrues daily at rate/365 on the balance
 * and is added to the balance daily, monthly (last day of the month) or yearly (31 December).
 * Projected only; nothing is ever recorded from it.
 *
 * @param flows net money moving in (+) or out (-) of the account by date
 * @returns by month ("Y-m"): interest earned and the closing balance
 */
export function runYield(
    opening: Money,
    annualRate: string,
    compounding: string,
    start: string,
    end: string,
    flows: Map<string, Money> = new Map(),
): Map<string, { interest: Money; closing: Money }> {
    let principal = opening.toDecimalString();
    let accrued = '0';
    const dailyRate = bcdiv(bcdiv(annualRate, '100', SCALE), '365', SCALE);
    const months = new Map<string, { interest: string; closing: string }>();

    for (let day = start; day <= end; day = D.addDays(day, 1)) {
        const month = day.slice(0, 7);
        if (!months.has(month)) months.set(month, { interest: '0', closing: '0' });
        const row = months.get(month)!;

        const flow = flows.get(day);
        if (flow) principal = bcadd(principal, flow.toDecimalString(), SCALE);

        const earned = bccomp(principal, '0', SCALE) > 0 ? bcmul(principal, dailyRate, SCALE) : '0';
        accrued = bcadd(accrued, earned, SCALE);
        row.interest = bcadd(row.interest, earned, SCALE);

        if (creditsOn(compounding, day)) {
            principal = bcadd(principal, accrued, SCALE);
            accrued = '0';
        }

        row.closing = bcadd(principal, accrued, SCALE);
    }

    const result = new Map<string, { interest: Money; closing: Money }>();
    for (const [month, row] of months) result.set(month, { interest: Money.of(row.interest), closing: Money.of(row.closing) });

    return result;
}

function creditsOn(compounding: string, day: string): boolean {
    if (compounding === 'monthly') return day === D.endOfMonth(day);
    if (compounding === 'yearly') return day.slice(5) === '12-31';

    return true;
}

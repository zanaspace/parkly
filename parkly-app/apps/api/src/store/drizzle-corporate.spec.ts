import { describe, expect, it } from 'vitest';
import { resolveBillingPeriod } from './drizzle-corporate.js';

describe('resolveBillingPeriod', () => {
  it('keys a legacy (billingCycleDays = 0) tenant by calendar month, matching currentBillingPeriod', () => {
    const at = new Date('2026-12-02T17:22:00.000Z');
    const { periodKey, periodStart, periodEnd } = resolveBillingPeriod(
      { billingCycleDays: 0, billingAnchorAt: new Date('2020-01-01T00:00:00.000Z') },
      at,
    );
    expect(periodKey).toBe('2026-12');
    expect(periodStart.toISOString()).toBe('2026-12-01T00:00:00.000Z');
    expect(periodEnd.toISOString()).toBe('2027-01-01T00:00:00.000Z');
  });

  it('ignores the anchor entirely for a calendar-month tenant', () => {
    const at = new Date('2026-12-02T00:00:00.000Z');
    const a = resolveBillingPeriod(
      { billingCycleDays: 0, billingAnchorAt: new Date('2026-11-17T00:00:00.000Z') },
      at,
    );
    const b = resolveBillingPeriod(
      { billingCycleDays: 0, billingAnchorAt: new Date('2019-06-01T00:00:00.000Z') },
      at,
    );
    expect(a).toEqual(b);
  });

  it('keys a custom-cycle tenant by the rolling cycle-start date, not calendar month', () => {
    const anchor = new Date('2026-11-18T00:00:00.000Z');
    const account = { billingCycleDays: 14, billingAnchorAt: anchor };

    const first = resolveBillingPeriod(account, new Date('2026-11-20T00:00:00.000Z'));
    expect(first.periodKey).toBe('2026-11-18');
    expect(first.periodStart.toISOString()).toBe(anchor.toISOString());
    expect(first.periodEnd.toISOString()).toBe('2026-12-02T00:00:00.000Z');

    // One cycle later: 14 days after the anchor, a fresh period starts.
    const second = resolveBillingPeriod(account, new Date('2026-12-05T00:00:00.000Z'));
    expect(second.periodKey).toBe('2026-12-02');
  });

  it('never drifts: N cycles of a custom length always land exactly N*cycleDays after the anchor', () => {
    const anchor = new Date('2026-01-01T00:00:00.000Z');
    const account = { billingCycleDays: 7, billingAnchorAt: anchor };
    const farFuture = new Date(anchor.getTime() + 52 * 7 * 24 * 60 * 60 * 1000 + 1000);
    const { periodStart } = resolveBillingPeriod(account, farFuture);
    const expectedStart = new Date(anchor.getTime() + 52 * 7 * 24 * 60 * 60 * 1000);
    expect(periodStart.toISOString()).toBe(expectedStart.toISOString());
  });
});

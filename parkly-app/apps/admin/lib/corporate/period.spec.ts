import { describe, expect, it } from 'vitest';
import { billingPeriodLabel, readBillingPeriod, shiftBillingPeriod } from './period';

describe('readBillingPeriod', () => {
  it('accepts a valid YYYY-MM period', () => {
    expect(readBillingPeriod({ period: '2026-11' })).toBe('2026-11');
  });

  it('falls back to the current month for missing or malformed input', () => {
    const now = new Date().toISOString().slice(0, 7);
    expect(readBillingPeriod({})).toBe(now);
    expect(readBillingPeriod({ period: 'not-a-period' })).toBe(now);
    expect(readBillingPeriod({ period: ['2026-11'] })).toBe(now);
  });
});

describe('shiftBillingPeriod', () => {
  it('moves forward and backward across year boundaries', () => {
    expect(shiftBillingPeriod('2026-11', 1)).toBe('2026-12');
    expect(shiftBillingPeriod('2026-12', 1)).toBe('2027-01');
    expect(shiftBillingPeriod('2026-01', -1)).toBe('2025-12');
  });
});

describe('billingPeriodLabel', () => {
  it('formats a period as a month and year', () => {
    expect(billingPeriodLabel('2026-11')).toBe('November 2026');
  });
});

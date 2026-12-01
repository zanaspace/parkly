const PERIOD_RE = /^\d{4}-\d{2}$/;

export function currentBillingPeriod(d: Date = new Date()): string {
  return d.toISOString().slice(0, 7);
}

/** The `period` search param (YYYY-MM), or the current calendar month. */
export function readBillingPeriod(params: Record<string, string | string[] | undefined>): string {
  const v = params.period;
  return typeof v === 'string' && PERIOD_RE.test(v) ? v : currentBillingPeriod();
}

export function shiftBillingPeriod(period: string, deltaMonths: number): string {
  const [yearStr, monthStr] = period.split('-');
  const d = new Date(Date.UTC(Number(yearStr), Number(monthStr) - 1 + deltaMonths, 1));
  return d.toISOString().slice(0, 7);
}

/** "November 2026" from "2026-11". */
export function billingPeriodLabel(period: string): string {
  const d = new Date(`${period}-01T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return period;
  return d.toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

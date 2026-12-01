import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiProblem } from '../api';
import { markCorporateBillingInvoicedAction, markCorporateBillingPaidAction } from './actions';

const mockApiFetch = vi.fn();
const mockRequireAccess = vi.fn();
const mockRevalidatePath = vi.fn();

vi.mock('../api', () => ({
  apiFetch: (...args: unknown[]) => mockApiFetch(...args),
  ApiProblem: class ApiProblem extends Error {
    constructor(
      public status: number,
      public code: string,
      public detail?: string,
    ) {
      super(detail ?? code);
    }
  },
}));

vi.mock('../auth/session', () => ({
  requireAccess: () => mockRequireAccess(),
}));

vi.mock('../env', () => ({
  publicEnv: () => ({ apiUrl: 'http://localhost:4000' }),
}));

vi.mock('next/cache', () => ({
  revalidatePath: (path: string) => mockRevalidatePath(path),
}));

describe('markCorporateBillingInvoicedAction', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireAccess.mockResolvedValue({
      accessToken: 'test-token',
      me: { id: 'user-1', roles: [{ role: 'ADMIN_FINANCE' }] },
    });
  });

  it('calls the invoice endpoint and revalidates both pages on success', async () => {
    const result = {
      corporateId: 'corp-1',
      billingPeriod: '2026-11',
      status: 'INVOICED',
      invoiceReference: 'PKL-CORP-ZENITH-2026-11',
      bookingsUpdated: 2,
      amountKobo: 107500,
    };
    mockApiFetch.mockResolvedValue(result);

    const res = await markCorporateBillingInvoicedAction({
      corporateId: 'corp-1',
      billingPeriod: '2026-11',
    });

    expect(res).toEqual({ ok: true, result });
    expect(mockApiFetch).toHaveBeenCalledWith(
      'http://localhost:4000',
      '/v1/admin/corporate/tenants/corp-1/invoice',
      'test-token',
      { method: 'POST', body: { billingPeriod: '2026-11' } },
    );
    expect(mockRevalidatePath).toHaveBeenCalledWith('/corporate/corp-1');
    expect(mockRevalidatePath).toHaveBeenCalledWith('/corporate');
  });

  it('surfaces an ApiProblem as a friendly error', async () => {
    mockApiFetch.mockRejectedValue(
      new ApiProblem(409, 'INVALID_STATE_TRANSITION', 'No accrued bookings for Zenith in 2026-11'),
    );

    const res = await markCorporateBillingInvoicedAction({
      corporateId: 'corp-1',
      billingPeriod: '2026-11',
    });

    expect(res).toEqual({
      ok: false,
      error: 'No accrued bookings for Zenith in 2026-11',
    });
  });
});

describe('markCorporateBillingPaidAction', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireAccess.mockResolvedValue({
      accessToken: 'test-token',
      me: { id: 'user-1', roles: [{ role: 'SUPER_ADMIN' }] },
    });
  });

  it('calls the mark-paid endpoint and revalidates both pages on success', async () => {
    const result = {
      corporateId: 'corp-1',
      billingPeriod: '2026-11',
      status: 'PAID',
      bookingsUpdated: 2,
      amountKobo: 107500,
    };
    mockApiFetch.mockResolvedValue(result);

    const res = await markCorporateBillingPaidAction({
      corporateId: 'corp-1',
      billingPeriod: '2026-11',
    });

    expect(res).toEqual({ ok: true, result });
    expect(mockApiFetch).toHaveBeenCalledWith(
      'http://localhost:4000',
      '/v1/admin/corporate/tenants/corp-1/mark-paid',
      'test-token',
      { method: 'POST', body: { billingPeriod: '2026-11' } },
    );
  });
});

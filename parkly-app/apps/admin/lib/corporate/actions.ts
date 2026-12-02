'use server';

import type {
  BackfillCorporateBookingsResponse,
  CorporateBillingSettingsResponse,
  MarkCorporateBillingResponse,
} from '@parkly/contracts';
import { revalidatePath } from 'next/cache';
import { apiFetch, ApiProblem } from '../api';
import { requireAccess } from '../auth/session';
import { publicEnv } from '../env';

type BillingSettingsActionResult =
  { ok: true; result: CorporateBillingSettingsResponse } | { ok: false; error: string };

type ActionResult =
  { ok: true; result: MarkCorporateBillingResponse } | { ok: false; error: string };

export async function markCorporateBillingInvoicedAction(params: {
  corporateId: string;
  billingPeriod: string;
}): Promise<ActionResult> {
  try {
    const { accessToken } = await requireAccess();
    const result = await apiFetch<MarkCorporateBillingResponse>(
      publicEnv().apiUrl,
      `/v1/admin/corporate/tenants/${encodeURIComponent(params.corporateId)}/invoice`,
      accessToken,
      { method: 'POST', body: { billingPeriod: params.billingPeriod } },
    );
    revalidatePath(`/corporate/${params.corporateId}`);
    revalidatePath('/corporate');
    return { ok: true, result };
  } catch (err) {
    if (err instanceof ApiProblem) return { ok: false, error: err.detail ?? err.message };
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to mark the period invoiced',
    };
  }
}

export async function markCorporateBillingPaidAction(params: {
  corporateId: string;
  billingPeriod: string;
}): Promise<ActionResult> {
  try {
    const { accessToken } = await requireAccess();
    const result = await apiFetch<MarkCorporateBillingResponse>(
      publicEnv().apiUrl,
      `/v1/admin/corporate/tenants/${encodeURIComponent(params.corporateId)}/mark-paid`,
      accessToken,
      { method: 'POST', body: { billingPeriod: params.billingPeriod } },
    );
    revalidatePath(`/corporate/${params.corporateId}`);
    revalidatePath('/corporate');
    return { ok: true, result };
  } catch (err) {
    if (err instanceof ApiProblem) return { ok: false, error: err.detail ?? err.message };
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to mark the period paid',
    };
  }
}

export async function backfillCorporateBookingsAction(params: {
  corporateId: string;
}): Promise<
  { ok: true; result: BackfillCorporateBookingsResponse } | { ok: false; error: string }
> {
  try {
    const { accessToken } = await requireAccess();
    const result = await apiFetch<BackfillCorporateBookingsResponse>(
      publicEnv().apiUrl,
      `/v1/admin/corporate/tenants/${encodeURIComponent(params.corporateId)}/backfill`,
      accessToken,
      { method: 'POST' },
    );
    revalidatePath(`/corporate/${params.corporateId}`);
    revalidatePath('/corporate');
    return { ok: true, result };
  } catch (err) {
    if (err instanceof ApiProblem) return { ok: false, error: err.detail ?? err.message };
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to backfill missed bookings',
    };
  }
}

export async function updateCorporateBillingSettingsAction(params: {
  corporateId: string;
  billingCycleDays?: number;
  paymentTermsDays?: number;
  creditLimitKobo?: number | null;
}): Promise<BillingSettingsActionResult> {
  try {
    const { accessToken } = await requireAccess();
    const { corporateId, ...patch } = params;
    const result = await apiFetch<CorporateBillingSettingsResponse>(
      publicEnv().apiUrl,
      `/v1/admin/corporate/tenants/${encodeURIComponent(corporateId)}/billing-settings`,
      accessToken,
      { method: 'PATCH', body: patch },
    );
    revalidatePath(`/corporate/${corporateId}`);
    revalidatePath('/corporate');
    return { ok: true, result };
  } catch (err) {
    if (err instanceof ApiProblem) return { ok: false, error: err.detail ?? err.message };
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to update billing settings',
    };
  }
}

export async function suspendCorporateBillingAction(params: {
  corporateId: string;
  reason?: string;
}): Promise<BillingSettingsActionResult> {
  try {
    const { accessToken } = await requireAccess();
    const result = await apiFetch<CorporateBillingSettingsResponse>(
      publicEnv().apiUrl,
      `/v1/admin/corporate/tenants/${encodeURIComponent(params.corporateId)}/suspend`,
      accessToken,
      { method: 'POST', body: { reason: params.reason } },
    );
    revalidatePath(`/corporate/${params.corporateId}`);
    revalidatePath('/corporate');
    return { ok: true, result };
  } catch (err) {
    if (err instanceof ApiProblem) return { ok: false, error: err.detail ?? err.message };
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to suspend corporate billing',
    };
  }
}

export async function reactivateCorporateBillingAction(params: {
  corporateId: string;
}): Promise<BillingSettingsActionResult> {
  try {
    const { accessToken } = await requireAccess();
    const result = await apiFetch<CorporateBillingSettingsResponse>(
      publicEnv().apiUrl,
      `/v1/admin/corporate/tenants/${encodeURIComponent(params.corporateId)}/reactivate`,
      accessToken,
      { method: 'POST' },
    );
    revalidatePath(`/corporate/${params.corporateId}`);
    revalidatePath('/corporate');
    return { ok: true, result };
  } catch (err) {
    if (err instanceof ApiProblem) return { ok: false, error: err.detail ?? err.message };
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to reactivate corporate billing',
    };
  }
}

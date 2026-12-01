'use server';

import type { MarkCorporateBillingResponse } from '@parkly/contracts';
import { revalidatePath } from 'next/cache';
import { apiFetch, ApiProblem } from '../api';
import { requireAccess } from '../auth/session';
import { publicEnv } from '../env';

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

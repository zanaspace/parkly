import { describe, expect, it } from 'vitest';
import { world } from '../../test-helpers.js';

const staff = (
  w: ReturnType<typeof world>,
  role: 'ADMIN_SUPPORT' | 'ADMIN_OPS' | 'ADMIN_FINANCE' | 'SUPER_ADMIN',
) => ({ as: w.user([{ role, operatorId: null }], role), aal: 'aal2' as const });

async function setupTenantWithAccrual() {
  const w = world();
  const account = await w.store.corporate.createAccount({
    slug: 'zenith',
    legalName: 'Zenith Bank PLC',
    cacRcNumber: 'RC123456',
    industry: 'BANKING',
    headOfficeAddress: 'Victoria Island, Lagos',
    primaryContactName: 'Ebenezer Onyeagwu',
    primaryContactEmail: 'contact@zenithbank.com',
    primaryContactPhone: '+2348030001122',
    billingTier: 'ENTERPRISE',
  });
  const driverUserId = '018f0000-0000-7000-8000-000000000099';
  await w.store.users.ensure(driverUserId, { phoneLast4: '2233' });
  const period = new Date().toISOString().slice(0, 7);

  await w.store.corporate.recordBooking({
    corporateId: account.id,
    bookingId: '018f0000-0000-7000-8000-000000000001',
    driverUserId,
    workEmail: 'babajide@zenithbank.com',
    companyName: 'Zenith Bank PLC',
    amountKobo: 40000,
    serviceFeeKobo: 10000,
    vatKobo: 3000,
    billingPeriod: period,
  });
  await w.store.corporate.recordBooking({
    corporateId: account.id,
    bookingId: '018f0000-0000-7000-8000-000000000002',
    driverUserId,
    workEmail: 'babajide@zenithbank.com',
    companyName: 'Zenith Bank PLC',
    amountKobo: 60000,
    serviceFeeKobo: 10000,
    vatKobo: 4500,
    billingPeriod: period,
  });

  return { w, account, period };
}

describe('Admin corporate billing console (Sprint CORP-05 admin MVP)', () => {
  it('lists every tenant’s accrual rollup for admin finance/ops roles only', async () => {
    const { w, account, period } = await setupTenantWithAccrual();

    const denied = await w.call('GET', '/v1/admin/corporate/tenants', staff(w, 'ADMIN_SUPPORT'));
    expect(denied.status).toBe(403);

    const res = await w.call(
      'GET',
      `/v1/admin/corporate/tenants?period=${period}`,
      staff(w, 'ADMIN_FINANCE'),
    );
    expect(res.status).toBe(200);
    const body = res.body as {
      billingPeriod: string;
      tenants: Array<{ corporateId: string; accruedCount: number; accruedAmountKobo: number }>;
    };
    expect(body.billingPeriod).toBe(period);
    const row = body.tenants.find((t) => t.corporateId === account.id);
    expect(row).toMatchObject({ accruedCount: 2, accruedAmountKobo: 107500 });
  });

  it('shows who booked and lets admin finance invoice then mark a period paid, audited', async () => {
    const { w, account, period } = await setupTenantWithAccrual();

    const bookingsRes = await w.call(
      'GET',
      `/v1/admin/corporate/tenants/${account.id}/bookings`,
      staff(w, 'ADMIN_OPS'),
    );
    expect(bookingsRes.status).toBe(200);
    const bookingsBody = bookingsRes.body as {
      bookings: Array<{ workEmail: string }>;
      total: number;
    };
    expect(bookingsBody.total).toBe(2);
    expect(bookingsBody.bookings[0]?.workEmail).toBe('babajide@zenithbank.com');

    // ADMIN_OPS can read, but only ADMIN_FINANCE/SUPER_ADMIN can invoice.
    const opsInvoice = await w.call('POST', `/v1/admin/corporate/tenants/${account.id}/invoice`, {
      ...staff(w, 'ADMIN_OPS'),
      body: { billingPeriod: period },
    });
    expect(opsInvoice.status).toBe(403);

    const invoiceRes = await w.call('POST', `/v1/admin/corporate/tenants/${account.id}/invoice`, {
      ...staff(w, 'ADMIN_FINANCE'),
      body: { billingPeriod: period },
    });
    expect(invoiceRes.status).toBe(200);
    expect(invoiceRes.body).toMatchObject({
      corporateId: account.id,
      billingPeriod: period,
      status: 'INVOICED',
      bookingsUpdated: 2,
      amountKobo: 107500,
      invoiceReference: `PKL-CORP-ZENITH-${period}`,
    });
    expect(w.store.auditRows.at(-1)).toMatchObject({
      action: 'corporate.billing_invoiced',
      entityId: account.id,
    });

    // Nothing left to invoice: a second call is a no-op error, not a silent success.
    const again = await w.call('POST', `/v1/admin/corporate/tenants/${account.id}/invoice`, {
      ...staff(w, 'ADMIN_FINANCE'),
      body: { billingPeriod: period },
    });
    expect(again.status).toBe(409);

    const paidRes = await w.call('POST', `/v1/admin/corporate/tenants/${account.id}/mark-paid`, {
      ...staff(w, 'SUPER_ADMIN'),
      body: { billingPeriod: period },
    });
    expect(paidRes.status).toBe(200);
    expect(paidRes.body).toMatchObject({ status: 'PAID', bookingsUpdated: 2, amountKobo: 107500 });
    expect(w.store.auditRows.at(-1)).toMatchObject({
      action: 'corporate.billing_paid',
      entityId: account.id,
    });

    const finalBookings = await w.call(
      'GET',
      `/v1/admin/corporate/tenants/${account.id}/bookings?status=PAID`,
      staff(w, 'ADMIN_FINANCE'),
    );
    expect((finalBookings.body as { total: number }).total).toBe(2);
  });

  it('finds a linked driver’s already-made booking that was never attributed, and backfills it', async () => {
    const w = world();
    const account = await w.store.corporate.createAccount({
      slug: 'sellytichq',
      legalName: 'Sellyticshq Inc',
      cacRcNumber: 'RC777777',
      industry: 'Technology',
      headOfficeAddress: 'Victoria Island, Lagos',
      primaryContactName: 'Corp Admin',
      primaryContactEmail: 'admin@sellytichq.com',
      primaryContactPhone: '+2348030001122',
    });
    const driverUserId = '018f0000-0000-7000-8000-00000000d001';
    await w.store.users.ensure(driverUserId, { phoneLast4: '4455' });
    await w.store.corporate.addMember({
      corporateId: account.id,
      userId: driverUserId,
      workEmail: 'driver@sellytichq.com',
    });

    // Seeds a confirmed booking directly, as if it had already happened (e.g. before a fix to
    // the attribution logic, or because that attempt silently failed): no corporate_bookings
    // row exists for it yet.
    const bookingId = '018f0000-0000-7000-8000-00000000b001';
    w.store.booking.bookingRows.push({
      id: bookingId,
      code: 'PK-ABC123',
      driverId: driverUserId,
      vehicleId: '018f0000-0000-7000-8000-00000000v001',
      plateNorm: 'LND123AB',
      lotId: '018f0000-0000-7000-8000-00000000l001',
      product: 'HOURLY',
      startAt: new Date('2026-11-15T09:00:00Z'),
      endAt: new Date('2026-11-15T11:00:00Z'),
      status: 'COMPLETED',
      holdExpiresAt: null,
      priceKobo: 50000,
      serviceFeeKobo: 10000,
      totalKobo: 60000,
      commissionBps: 1200,
      ratePlanId: '018f0000-0000-7000-8000-00000000r001',
      pricingBreakdown: {},
      source: 'MOBILE',
      createdAt: new Date('2026-11-15T11:05:00Z'),
    });

    const deniedRead = await w.call(
      'GET',
      `/v1/admin/corporate/tenants/${account.id}/unattributed`,
      staff(w, 'ADMIN_SUPPORT'),
    );
    expect(deniedRead.status).toBe(403);

    const listRes = await w.call(
      'GET',
      `/v1/admin/corporate/tenants/${account.id}/unattributed`,
      staff(w, 'ADMIN_OPS'),
    );
    expect(listRes.status).toBe(200);
    const listBody = listRes.body as {
      bookings: Array<{ bookingId: string; workEmail: string | null; priceKobo: number }>;
      total: number;
    };
    expect(listBody.total).toBe(1);
    expect(listBody.bookings[0]).toMatchObject({
      bookingId,
      workEmail: 'driver@sellytichq.com',
      priceKobo: 50000,
    });

    // Read-only role cannot backfill.
    const deniedBackfill = await w.call(
      'POST',
      `/v1/admin/corporate/tenants/${account.id}/backfill`,
      staff(w, 'ADMIN_OPS'),
    );
    expect(deniedBackfill.status).toBe(403);

    const backfillRes = await w.call(
      'POST',
      `/v1/admin/corporate/tenants/${account.id}/backfill`,
      staff(w, 'ADMIN_FINANCE'),
    );
    expect(backfillRes.status).toBe(200);
    expect(backfillRes.body).toMatchObject({
      corporateId: account.id,
      bookingsBackfilled: 1,
      amountKobo: 50000 + Math.round(50000 * 0.075),
    });
    expect(w.store.auditRows.at(-1)).toMatchObject({
      action: 'corporate.bookings_backfilled',
      entityId: account.id,
    });

    // Now it shows up like any other corporate booking, and isn't offered again.
    const bookingsRes = await w.call(
      'GET',
      `/v1/admin/corporate/tenants/${account.id}/bookings`,
      staff(w, 'ADMIN_FINANCE'),
    );
    expect((bookingsRes.body as { total: number }).total).toBe(1);

    const again = await w.call(
      'GET',
      `/v1/admin/corporate/tenants/${account.id}/unattributed`,
      staff(w, 'ADMIN_FINANCE'),
    );
    expect((again.body as { total: number }).total).toBe(0);

    const noMoreBackfill = await w.call(
      'POST',
      `/v1/admin/corporate/tenants/${account.id}/backfill`,
      staff(w, 'ADMIN_FINANCE'),
    );
    expect(noMoreBackfill.status).toBe(409);
  });

  it('404s on an unknown tenant instead of leaking existence to disallowed roles', async () => {
    const w = world();
    const unknownId = '018f0000-0000-7000-8000-00000000dead';

    const deniedRole = await w.call(
      'GET',
      `/v1/admin/corporate/tenants/${unknownId}/finance`,
      staff(w, 'ADMIN_SUPPORT'),
    );
    expect(deniedRole.status).toBe(403);

    const allowedRole = await w.call(
      'GET',
      `/v1/admin/corporate/tenants/${unknownId}/finance`,
      staff(w, 'ADMIN_FINANCE'),
    );
    expect(allowedRole.status).toBe(404);
  });

  it('lets ADMIN_FINANCE update a tenant’s billing cycle, payment terms and credit limit, audited', async () => {
    const w = world();
    const account = await w.store.corporate.createAccount({
      slug: 'guaranty-trust',
      legalName: 'Guaranty Trust Holding Co',
      cacRcNumber: 'RC222222',
      industry: 'BANKING',
      headOfficeAddress: 'Victoria Island, Lagos',
      primaryContactName: 'Finance Lead',
      primaryContactEmail: 'finance@gtco.com',
      primaryContactPhone: '+2348030009999',
    });

    const deniedRole = await w.call(
      'PATCH',
      `/v1/admin/corporate/tenants/${account.id}/billing-settings`,
      { ...staff(w, 'ADMIN_OPS'), body: { billingCycleDays: 10 } },
    );
    expect(deniedRole.status).toBe(403);

    const res = await w.call(
      'PATCH',
      `/v1/admin/corporate/tenants/${account.id}/billing-settings`,
      {
        ...staff(w, 'ADMIN_FINANCE'),
        body: { billingCycleDays: 10, paymentTermsDays: 14, creditLimitKobo: 5_000_000 },
      },
    );
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      corporateId: account.id,
      billingCycleDays: 10,
      paymentTermsDays: 14,
      creditLimitKobo: 5_000_000,
      isSuspended: false,
      suspensionReason: null,
    });
    expect(w.store.auditRows.at(-1)).toMatchObject({
      action: 'corporate.billing_settings_updated',
      entityId: account.id,
      before: { billingCycleDays: expect.any(Number) },
      after: { billingCycleDays: 10, paymentTermsDays: 14, creditLimitKobo: 5_000_000 },
    });

    const unknownId = '018f0000-0000-7000-8000-00000000dead';
    const notFound = await w.call(
      'PATCH',
      `/v1/admin/corporate/tenants/${unknownId}/billing-settings`,
      { ...staff(w, 'ADMIN_FINANCE'), body: { billingCycleDays: 10 } },
    );
    expect(notFound.status).toBe(404);
  });

  it('lets ADMIN_FINANCE suspend then reactivate a tenant’s billing, each audited', async () => {
    const w = world();
    const account = await w.store.corporate.createAccount({
      slug: 'access-corp',
      legalName: 'Access Holdings PLC',
      cacRcNumber: 'RC333333',
      industry: 'BANKING',
      headOfficeAddress: 'Victoria Island, Lagos',
      primaryContactName: 'Finance Lead',
      primaryContactEmail: 'finance@accesscorp.com',
      primaryContactPhone: '+2348030008888',
    });

    const deniedSuspend = await w.call(
      'POST',
      `/v1/admin/corporate/tenants/${account.id}/suspend`,
      { ...staff(w, 'ADMIN_OPS'), body: { reason: 'Invoice overdue' } },
    );
    expect(deniedSuspend.status).toBe(403);

    const suspendRes = await w.call('POST', `/v1/admin/corporate/tenants/${account.id}/suspend`, {
      ...staff(w, 'ADMIN_FINANCE'),
      body: { reason: 'Invoice overdue' },
    });
    expect(suspendRes.status).toBe(200);
    expect(suspendRes.body).toMatchObject({
      corporateId: account.id,
      isSuspended: true,
      suspensionReason: 'MANUAL',
    });
    expect(w.store.auditRows.at(-1)).toMatchObject({
      action: 'corporate.billing_suspended',
      entityId: account.id,
      after: { isSuspended: true, reason: 'Invoice overdue' },
    });

    const deniedReactivate = await w.call(
      'POST',
      `/v1/admin/corporate/tenants/${account.id}/reactivate`,
      staff(w, 'ADMIN_OPS'),
    );
    expect(deniedReactivate.status).toBe(403);

    const reactivateRes = await w.call(
      'POST',
      `/v1/admin/corporate/tenants/${account.id}/reactivate`,
      staff(w, 'ADMIN_FINANCE'),
    );
    expect(reactivateRes.status).toBe(200);
    expect(reactivateRes.body).toMatchObject({
      corporateId: account.id,
      isSuspended: false,
      suspensionReason: null,
    });
    expect(w.store.auditRows.at(-1)).toMatchObject({
      action: 'corporate.billing_reactivated',
      entityId: account.id,
      after: { isSuspended: false },
    });

    const unknownId = '018f0000-0000-7000-8000-00000000dead';
    const notFound = await w.call('POST', `/v1/admin/corporate/tenants/${unknownId}/suspend`, {
      ...staff(w, 'ADMIN_FINANCE'),
      body: {},
    });
    expect(notFound.status).toBe(404);
  });
});

describe('getBillingEligibility branches', () => {
  it('is eligible when there is no suspension, no overdue invoice, and no limit is set', async () => {
    const w = world();
    const account = await w.store.corporate.createAccount({
      slug: 'eligible-co',
      legalName: 'Eligible Co',
      cacRcNumber: 'RC100001',
      industry: 'Logistics',
      headOfficeAddress: 'Ikeja, Lagos',
      primaryContactName: 'Finance Lead',
      primaryContactEmail: 'finance@eligible.co',
      primaryContactPhone: '+2348030010001',
    });

    const result = await w.store.corporate.getBillingEligibility(account.id, 10_000);
    expect(result).toMatchObject({ eligible: true, reason: null, limitKobo: null });
  });

  it('is ineligible with reason MANUAL when billing has been suspended by an admin', async () => {
    const w = world();
    const account = await w.store.corporate.createAccount({
      slug: 'manually-suspended-co',
      legalName: 'Manually Suspended Co',
      cacRcNumber: 'RC100002',
      industry: 'Logistics',
      headOfficeAddress: 'Ikeja, Lagos',
      primaryContactName: 'Finance Lead',
      primaryContactEmail: 'finance@manuallysuspended.co',
      primaryContactPhone: '+2348030010002',
    });
    await w.store.corporate.suspendBilling(account.id, 'MANUAL');

    const result = await w.store.corporate.getBillingEligibility(account.id, 10_000);
    expect(result).toMatchObject({ eligible: false, reason: 'MANUAL' });
  });

  it('is ineligible with reason CREDIT_LIMIT_EXCEEDED when the incoming charge would breach the limit', async () => {
    const w = world();
    const account = await w.store.corporate.createAccount({
      slug: 'over-limit-co',
      legalName: 'Over Limit Co',
      cacRcNumber: 'RC100003',
      industry: 'Logistics',
      headOfficeAddress: 'Ikeja, Lagos',
      primaryContactName: 'Finance Lead',
      primaryContactEmail: 'finance@overlimit.co',
      primaryContactPhone: '+2348030010003',
    });
    await w.store.corporate.updateBillingSettings(account.id, { creditLimitKobo: 50_000 });
    await w.store.corporate.recordBooking({
      corporateId: account.id,
      bookingId: '018f0000-0000-7000-8000-0000000e0001',
      driverUserId: '018f0000-0000-7000-8000-0000000d0001',
      workEmail: 'driver@overlimit.co',
      companyName: 'Over Limit Co',
      amountKobo: 40_000,
      serviceFeeKobo: 0,
      vatKobo: 3_000,
    });

    const result = await w.store.corporate.getBillingEligibility(account.id, 10_000);
    expect(result).toMatchObject({
      eligible: false,
      reason: 'CREDIT_LIMIT_EXCEEDED',
      outstandingKobo: 43_000,
      limitKobo: 50_000,
    });
  });

  it('is ineligible with reason OVERDUE_INVOICE once an invoiced booking passes its payment terms, and persists the suspension', async () => {
    const w = world();
    const account = await w.store.corporate.createAccount({
      slug: 'overdue-co',
      legalName: 'Overdue Co',
      cacRcNumber: 'RC100004',
      industry: 'Logistics',
      headOfficeAddress: 'Ikeja, Lagos',
      primaryContactName: 'Finance Lead',
      primaryContactEmail: 'finance@overdue.co',
      primaryContactPhone: '+2348030010004',
    });
    await w.store.corporate.updateBillingSettings(account.id, { paymentTermsDays: 7 });
    const period = new Date().toISOString().slice(0, 7);
    await w.store.corporate.recordBooking({
      corporateId: account.id,
      bookingId: '018f0000-0000-7000-8000-0000000e0002',
      driverUserId: '018f0000-0000-7000-8000-0000000d0002',
      workEmail: 'driver@overdue.co',
      companyName: 'Overdue Co',
      amountKobo: 40_000,
      serviceFeeKobo: 0,
      vatKobo: 3_000,
      billingPeriod: period,
    });
    await w.store.corporate.markBookingsInvoiced(account.id, period);

    // Still within payment terms: eligible.
    const stillOk = await w.store.corporate.getBillingEligibility(account.id, 10_000);
    expect(stillOk).toMatchObject({ eligible: true, reason: null });

    // 8 days after invoicing, past the 7-day payment terms: now overdue.
    const pastTerms = new Date(Date.now() + 8 * 24 * 60 * 60 * 1000);
    const overdue = await w.store.corporate.getBillingEligibility(account.id, 10_000, pastTerms);
    expect(overdue).toMatchObject({ eligible: false, reason: 'OVERDUE_INVOICE' });

    // The first detection persists the suspension, so a later check short-circuits on it too.
    const after = await w.store.corporate.findById(account.id);
    expect(after).toMatchObject({
      billingSuspendedReason: 'OVERDUE_INVOICE',
    });
    const stillSuspended = await w.store.corporate.getBillingEligibility(account.id, 10_000);
    expect(stillSuspended).toMatchObject({ eligible: false, reason: 'OVERDUE_INVOICE' });
  });
});

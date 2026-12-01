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
});

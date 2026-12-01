import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import type { Db } from '@parkly/db';
import { schema } from '@parkly/db';
import type {
  CorporateBookingItem,
  CorporateBookingStatus,
  CorporateCostCenterSummary,
  CorporateFinanceSummary,
  CorporateMemberDetail,
  CorporateTenantBillingSummary,
  CorporateUnattributedBooking,
} from '@parkly/contracts';
import type { CorporateBookingRow } from './types.js';

const {
  corporateBookings,
  corporateAccounts,
  corporateMembers,
  bookings,
  lots,
  users,
  corporateCostCenters,
} = schema;

const BILLABLE_BOOKING_STATUSES = ['CONFIRMED', 'CHECKED_IN', 'COMPLETED'] as const;

export function currentBillingPeriod(d: Date = new Date()): string {
  return d.toISOString().slice(0, 7);
}

export async function recordCorporateBooking(
  db: Db,
  data: {
    id?: string;
    corporateId: string;
    bookingId: string;
    driverUserId: string;
    costCenterId?: string | null;
    workEmail?: string | null;
    companyName?: string | null;
    amountKobo: number;
    serviceFeeKobo?: number;
    vatKobo?: number;
    billingPeriod?: string;
    status?: CorporateBookingStatus;
  },
): Promise<CorporateBookingRow> {
  const period = data.billingPeriod ?? currentBillingPeriod();
  const serviceFee = data.serviceFeeKobo ?? 0;
  const vat = data.vatKobo ?? Math.round(data.amountKobo * 0.075);

  const [row] = await db
    .insert(corporateBookings)
    .values({
      id: data.id ?? uuidv7(),
      corporateId: data.corporateId,
      bookingId: data.bookingId,
      driverUserId: data.driverUserId,
      costCenterId: data.costCenterId ?? null,
      workEmail: data.workEmail ?? null,
      companyName: data.companyName ?? 'Corporate',
      amountKobo: data.amountKobo,
      serviceFeeKobo: serviceFee,
      vatKobo: vat,
      billingPeriod: period,
      status: data.status ?? 'ACCRUED',
    })
    .returning();

  return row as CorporateBookingRow;
}

/**
 * If this booking was already attributed to an employer, adds an overstay charge to that same
 * row instead of leaving it to be billed to the driver, reopening it to ACCRUED if it had
 * already been invoiced or paid.
 */
export async function chargeOverstayToEmployer(
  db: Db,
  bookingId: string,
  overstayAmountKobo: number,
): Promise<CorporateBookingRow | null> {
  const incrementVatKobo = Math.round(overstayAmountKobo * 0.075);
  const [row] = await db
    .update(corporateBookings)
    .set({
      amountKobo: sql`${corporateBookings.amountKobo} + ${overstayAmountKobo}`,
      vatKobo: sql`${corporateBookings.vatKobo} + ${incrementVatKobo}`,
      status: 'ACCRUED',
    })
    .where(eq(corporateBookings.bookingId, bookingId))
    .returning();

  return (row as CorporateBookingRow) ?? null;
}

export async function listCorporateBookings(
  db: Db,
  corporateId: string,
  options?: {
    limit?: number;
    offset?: number;
    status?: CorporateBookingStatus;
    billingPeriod?: string;
  },
): Promise<CorporateBookingItem[]> {
  const conditions = [eq(corporateBookings.corporateId, corporateId)];
  if (options?.status) {
    conditions.push(eq(corporateBookings.status, options.status));
  }
  if (options?.billingPeriod) {
    conditions.push(eq(corporateBookings.billingPeriod, options.billingPeriod));
  }

  const query = db
    .select({
      id: corporateBookings.id,
      corporateId: corporateBookings.corporateId,
      bookingId: corporateBookings.bookingId,
      driverUserId: corporateBookings.driverUserId,
      costCenterId: corporateBookings.costCenterId,
      workEmail: corporateBookings.workEmail,
      companyName: corporateBookings.companyName,
      amountKobo: corporateBookings.amountKobo,
      serviceFeeKobo: corporateBookings.serviceFeeKobo,
      vatKobo: corporateBookings.vatKobo,
      billingPeriod: corporateBookings.billingPeriod,
      status: corporateBookings.status,
      createdAt: corporateBookings.createdAt,
      bookingCode: bookings.code,
      product: bookings.product,
      startsAt: bookings.startAt,
      endsAt: bookings.endAt,
      driverFirstName: users.firstName,
      driverLastName: users.lastName,
      vehiclePlate: bookings.plateNormSnapshot,
      costCenterName: corporateCostCenters.name,
      lotName: lots.name,
    })
    .from(corporateBookings)
    .innerJoin(bookings, eq(corporateBookings.bookingId, bookings.id))
    .leftJoin(lots, eq(bookings.lotId, lots.id))
    .leftJoin(users, eq(corporateBookings.driverUserId, users.id))
    .leftJoin(corporateCostCenters, eq(corporateBookings.costCenterId, corporateCostCenters.id))
    .where(and(...conditions))
    .orderBy(desc(corporateBookings.createdAt))
    .limit(options?.limit ?? 50)
    .offset(options?.offset ?? 0);

  const rows = await query;

  return rows.map((r) => {
    const driverFullName = [r.driverFirstName, r.driverLastName].filter(Boolean).join(' ').trim();
    return {
      id: r.id,
      corporateId: r.corporateId,
      bookingId: r.bookingId,
      driverUserId: r.driverUserId,
      costCenterId: r.costCenterId,
      workEmail: r.workEmail,
      companyName: r.companyName,
      amountKobo: r.amountKobo,
      serviceFeeKobo: r.serviceFeeKobo,
      vatKobo: r.vatKobo,
      billingPeriod: r.billingPeriod,
      status: r.status as CorporateBookingStatus,
      createdAt: r.createdAt.toISOString(),
      bookingCode: r.bookingCode,
      lotName: r.lotName ?? 'Parkly Lot',
      product: r.product,
      startsAt: r.startsAt?.toISOString(),
      endsAt: r.endsAt?.toISOString(),
      driverName: driverFullName || (r.workEmail ? r.workEmail.split('@')[0] : 'Corporate Driver'),
      vehiclePlate: r.vehiclePlate ?? undefined,
      costCenterName: r.costCenterName ?? 'General Operations',
    };
  });
}

export async function getCorporateFinanceSummary(
  db: Db,
  corporateId: string,
  billingPeriod?: string,
): Promise<CorporateFinanceSummary> {
  const period = billingPeriod ?? currentBillingPeriod();

  const bookingRows = await db
    .select({
      amountKobo: corporateBookings.amountKobo,
      serviceFeeKobo: corporateBookings.serviceFeeKobo,
      vatKobo: corporateBookings.vatKobo,
      driverUserId: corporateBookings.driverUserId,
      costCenterId: corporateBookings.costCenterId,
    })
    .from(corporateBookings)
    .where(
      and(
        eq(corporateBookings.corporateId, corporateId),
        eq(corporateBookings.billingPeriod, period),
      ),
    );

  let subtotalKobo = 0;
  let serviceFeeKobo = 0;
  let vatKobo = 0;
  const uniqueDrivers = new Set<string>();
  const spendByCostCenter = new Map<string, { spend: number; count: number }>();

  for (const b of bookingRows) {
    subtotalKobo += b.amountKobo;
    serviceFeeKobo += b.serviceFeeKobo;
    vatKobo += b.vatKobo;
    uniqueDrivers.add(b.driverUserId);
    const ccKey = b.costCenterId ?? 'unassigned';
    const curr = spendByCostCenter.get(ccKey) ?? { spend: 0, count: 0 };
    curr.spend += b.amountKobo + b.vatKobo;
    curr.count += 1;
    spendByCostCenter.set(ccKey, curr);
  }

  const allCostCenters = await db
    .select()
    .from(corporateCostCenters)
    .where(
      and(
        eq(corporateCostCenters.corporateId, corporateId),
        eq(corporateCostCenters.isActive, true),
      ),
    );

  const costCenterBreakdown: CorporateCostCenterSummary[] = [];

  for (const cc of allCostCenters) {
    const stats = spendByCostCenter.get(cc.id) ?? { spend: 0, count: 0 };
    costCenterBreakdown.push({
      costCenterId: cc.id,
      name: cc.name,
      code: cc.code,
      totalSpendKobo: stats.spend,
      bookingCount: stats.count,
      monthlyBudgetKobo: cc.monthlyBudgetKobo,
    });
    spendByCostCenter.delete(cc.id);
  }

  const unassigned = spendByCostCenter.get('unassigned');
  if (unassigned && unassigned.count > 0) {
    costCenterBreakdown.push({
      costCenterId: null,
      name: 'General / Unassigned',
      code: 'CC-GEN-00',
      totalSpendKobo: unassigned.spend,
      bookingCount: unassigned.count,
      monthlyBudgetKobo: null,
    });
  }

  const totalSpendKobo = subtotalKobo + vatKobo;

  return {
    billingPeriod: period,
    totalSpendKobo,
    subtotalKobo,
    serviceFeeKobo,
    vatKobo,
    totalBookings: bookingRows.length,
    activeDrivers: uniqueDrivers.size,
    costCenterBreakdown,
  };
}

/** Every active corporate tenant's accrual/invoiced/paid rollup for one billing period (admin console). */
export async function listCorporateTenantBillingSummaries(
  db: Db,
  billingPeriod?: string,
): Promise<CorporateTenantBillingSummary[]> {
  const period = billingPeriod ?? currentBillingPeriod();

  const accounts = await db
    .select()
    .from(corporateAccounts)
    .where(eq(corporateAccounts.isActive, true));
  if (accounts.length === 0) return [];

  const periodBookings = await db
    .select({
      corporateId: corporateBookings.corporateId,
      driverUserId: corporateBookings.driverUserId,
      amountKobo: corporateBookings.amountKobo,
      vatKobo: corporateBookings.vatKobo,
      status: corporateBookings.status,
      createdAt: corporateBookings.createdAt,
    })
    .from(corporateBookings)
    .where(eq(corporateBookings.billingPeriod, period));

  type Bucket = {
    accruedCount: number;
    accruedAmountKobo: number;
    invoicedCount: number;
    invoicedAmountKobo: number;
    paidCount: number;
    paidAmountKobo: number;
    drivers: Set<string>;
    lastBookingAt: Date | null;
  };
  const byTenant = new Map<string, Bucket>();

  for (const b of periodBookings) {
    const bucket = byTenant.get(b.corporateId) ?? {
      accruedCount: 0,
      accruedAmountKobo: 0,
      invoicedCount: 0,
      invoicedAmountKobo: 0,
      paidCount: 0,
      paidAmountKobo: 0,
      drivers: new Set<string>(),
      lastBookingAt: null,
    };
    const total = b.amountKobo + b.vatKobo;
    bucket.drivers.add(b.driverUserId);
    if (!bucket.lastBookingAt || b.createdAt > bucket.lastBookingAt) {
      bucket.lastBookingAt = b.createdAt;
    }
    if (b.status === 'ACCRUED') {
      bucket.accruedCount += 1;
      bucket.accruedAmountKobo += total;
    } else if (b.status === 'INVOICED') {
      bucket.invoicedCount += 1;
      bucket.invoicedAmountKobo += total;
    } else {
      bucket.paidCount += 1;
      bucket.paidAmountKobo += total;
    }
    byTenant.set(b.corporateId, bucket);
  }

  return accounts
    .map((a) => {
      const bucket = byTenant.get(a.id);
      return {
        corporateId: a.id,
        slug: a.slug,
        legalName: a.legalName,
        billingTier: a.billingTier,
        isActive: a.isActive,
        billingPeriod: period,
        accruedCount: bucket?.accruedCount ?? 0,
        accruedAmountKobo: bucket?.accruedAmountKobo ?? 0,
        invoicedCount: bucket?.invoicedCount ?? 0,
        invoicedAmountKobo: bucket?.invoicedAmountKobo ?? 0,
        paidCount: bucket?.paidCount ?? 0,
        paidAmountKobo: bucket?.paidAmountKobo ?? 0,
        activeDrivers: bucket?.drivers.size ?? 0,
        lastBookingAt: bucket?.lastBookingAt ? bucket.lastBookingAt.toISOString() : null,
      };
    })
    .sort((a, b) => b.accruedAmountKobo - a.accruedAmountKobo);
}

/** Bulk-transitions a tenant's ACCRUED bookings for a period to INVOICED; returns what moved. */
export async function markCorporateBookingsInvoiced(
  db: Db,
  corporateId: string,
  billingPeriod: string,
): Promise<{ count: number; amountKobo: number }> {
  const rows = await db
    .update(corporateBookings)
    .set({ status: 'INVOICED' })
    .where(
      and(
        eq(corporateBookings.corporateId, corporateId),
        eq(corporateBookings.billingPeriod, billingPeriod),
        eq(corporateBookings.status, 'ACCRUED'),
      ),
    )
    .returning({ amountKobo: corporateBookings.amountKobo, vatKobo: corporateBookings.vatKobo });

  return {
    count: rows.length,
    amountKobo: rows.reduce((sum, r) => sum + r.amountKobo + r.vatKobo, 0),
  };
}

/**
 * Completed/active bookings made by this tenant's verified members that have no corresponding
 * `corporate_bookings` row yet — e.g. attribution failed at checkout, or happened before a fix
 * that corrected which tenant a driver's booking resolves to. Lets an admin recover them.
 */
export async function findUnattributedCorporateMemberBookings(
  db: Db,
  corporateId: string,
): Promise<CorporateUnattributedBooking[]> {
  const members = await db
    .select({
      userId: corporateMembers.userId,
      workEmail: corporateMembers.workEmail,
      costCenterId: corporateMembers.costCenterId,
    })
    .from(corporateMembers)
    .where(and(eq(corporateMembers.corporateId, corporateId), eq(corporateMembers.isActive, true)));
  if (members.length === 0) return [];

  const memberById = new Map(members.map((m) => [m.userId, m]));
  const userIds = members.map((m) => m.userId);

  const rows = await db
    .select({
      bookingId: bookings.id,
      driverId: bookings.driverId,
      code: bookings.code,
      priceKobo: bookings.priceKobo,
      serviceFeeKobo: bookings.serviceFeeKobo,
      status: bookings.status,
      startAt: bookings.startAt,
      endAt: bookings.endAt,
      createdAt: bookings.createdAt,
      plateNormSnapshot: bookings.plateNormSnapshot,
      lotName: lots.name,
      driverFirstName: users.firstName,
      driverLastName: users.lastName,
    })
    .from(bookings)
    .leftJoin(lots, eq(bookings.lotId, lots.id))
    .leftJoin(users, eq(bookings.driverId, users.id))
    .leftJoin(corporateBookings, eq(corporateBookings.bookingId, bookings.id))
    .where(
      and(
        inArray(bookings.driverId, userIds),
        inArray(bookings.status, BILLABLE_BOOKING_STATUSES),
        isNull(corporateBookings.id),
      ),
    )
    .orderBy(desc(bookings.createdAt));

  return rows.map((r) => {
    const driverFullName = [r.driverFirstName, r.driverLastName].filter(Boolean).join(' ').trim();
    return {
      bookingId: r.bookingId,
      driverUserId: r.driverId,
      driverName: driverFullName || 'Corporate Driver',
      workEmail: memberById.get(r.driverId)?.workEmail ?? null,
      vehiclePlate: r.plateNormSnapshot ?? undefined,
      lotName: r.lotName ?? undefined,
      bookingCode: r.code,
      startsAt: r.startAt?.toISOString(),
      endsAt: r.endAt?.toISOString(),
      priceKobo: r.priceKobo,
      serviceFeeKobo: r.serviceFeeKobo,
      status: r.status,
      createdAt: r.createdAt.toISOString(),
    };
  });
}

/** Records a corporate_bookings row for every unattributed booking found above, ACCRUED. */
export async function backfillCorporateMemberBookings(
  db: Db,
  corporateId: string,
  companyName: string,
): Promise<{ count: number; amountKobo: number }> {
  const members = await db
    .select({ userId: corporateMembers.userId, costCenterId: corporateMembers.costCenterId })
    .from(corporateMembers)
    .where(and(eq(corporateMembers.corporateId, corporateId), eq(corporateMembers.isActive, true)));
  const costCenterByUser = new Map(members.map((m) => [m.userId, m.costCenterId]));

  const unattributed = await findUnattributedCorporateMemberBookings(db, corporateId);
  let count = 0;
  let amountKobo = 0;

  for (const b of unattributed) {
    const billingPeriod = b.createdAt.slice(0, 7);
    const vatKobo = Math.round(b.priceKobo * 0.075);
    try {
      await recordCorporateBooking(db, {
        corporateId,
        bookingId: b.bookingId,
        driverUserId: b.driverUserId,
        costCenterId: costCenterByUser.get(b.driverUserId) ?? null,
        workEmail: b.workEmail ?? null,
        companyName,
        amountKobo: b.priceKobo,
        serviceFeeKobo: b.serviceFeeKobo,
        vatKobo,
        billingPeriod,
      });
      count += 1;
      amountKobo += b.priceKobo + vatKobo;
    } catch {
      // Already attributed (unique booking_id) by a concurrent backfill or a late-landing
      // checkout attribution; skip it rather than aborting the rest of the batch.
    }
  }

  return { count, amountKobo };
}

/** Bulk-transitions a tenant's INVOICED bookings for a period to PAID; returns what moved. */
export async function markCorporateBookingsPaid(
  db: Db,
  corporateId: string,
  billingPeriod: string,
): Promise<{ count: number; amountKobo: number }> {
  const rows = await db
    .update(corporateBookings)
    .set({ status: 'PAID' })
    .where(
      and(
        eq(corporateBookings.corporateId, corporateId),
        eq(corporateBookings.billingPeriod, billingPeriod),
        eq(corporateBookings.status, 'INVOICED'),
      ),
    )
    .returning({ amountKobo: corporateBookings.amountKobo, vatKobo: corporateBookings.vatKobo });

  return {
    count: rows.length,
    amountKobo: rows.reduce((sum, r) => sum + r.amountKobo + r.vatKobo, 0),
  };
}

/**
 * Staff directory: every active member linked via work-email verification, CSV roster upload or
 * email-domain auto-match — the roster a driver's "Dual-Profile Activated" flow creates, distinct
 * from the join-code Field & Fleet Driver Directory.
 */
export async function listCorporateMembersWithDetails(
  db: Db,
  corporateId: string,
): Promise<CorporateMemberDetail[]> {
  const rows = await db
    .select({
      id: corporateMembers.id,
      userId: corporateMembers.userId,
      role: corporateMembers.role,
      workEmail: corporateMembers.workEmail,
      isActive: corporateMembers.isActive,
      createdAt: corporateMembers.createdAt,
      firstName: users.firstName,
      lastName: users.lastName,
      costCenterName: corporateCostCenters.name,
    })
    .from(corporateMembers)
    .leftJoin(users, eq(corporateMembers.userId, users.id))
    .leftJoin(corporateCostCenters, eq(corporateMembers.costCenterId, corporateCostCenters.id))
    .where(and(eq(corporateMembers.corporateId, corporateId), eq(corporateMembers.isActive, true)))
    .orderBy(desc(corporateMembers.createdAt));

  return rows.map((r) => {
    const driverName = [r.firstName, r.lastName].filter(Boolean).join(' ').trim();
    return {
      id: r.id,
      userId: r.userId,
      driverName:
        driverName || (r.workEmail ? r.workEmail.split('@')[0] : null) || 'Corporate Staff',
      workEmail: r.workEmail,
      role: r.role,
      costCenterName: r.costCenterName ?? null,
      isActive: r.isActive,
      createdAt: r.createdAt.toISOString(),
    };
  });
}

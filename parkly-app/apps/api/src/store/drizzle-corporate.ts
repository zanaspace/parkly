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
import type {
  CorporateAccountRow,
  CorporateBillingEligibility,
  CorporateBillingSuspensionReason,
  CorporateBookingRow,
} from './types.js';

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

/** A brand-new corporate tenant defaults to a shorter cycle than legacy calendar-month billing. */
export const NEW_TENANT_DEFAULT_CYCLE_DAYS = 14;

export function currentBillingPeriod(d: Date = new Date()): string {
  return d.toISOString().slice(0, 7);
}

/**
 * Resolves the billing-period key, start and end for a tenant at a point in time. A tenant with
 * `billingCycleDays === 0` (every tenant, until an admin opts it into a custom cycle) stays on
 * legacy calendar-month billing, keyed `YYYY-MM` exactly like `currentBillingPeriod()` above — no
 * day-count drift, and the period key format never changes for a tenant that hasn't been
 * reconfigured. A positive `billingCycleDays` is a rolling cycle anchored at `billingAnchorAt`,
 * keyed by its start date (`YYYY-MM-DD`).
 */
export function resolveBillingPeriod(
  account: Pick<CorporateAccountRow, 'billingCycleDays' | 'billingAnchorAt'>,
  at: Date = new Date(),
): { periodKey: string; periodStart: Date; periodEnd: Date } {
  if (account.billingCycleDays <= 0) {
    return {
      periodKey: currentBillingPeriod(at),
      periodStart: new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1)),
      periodEnd: new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1)),
    };
  }

  const cycleMs = account.billingCycleDays * 24 * 60 * 60 * 1000;
  const anchorMs = account.billingAnchorAt.getTime();
  const cycleIndex = Math.floor((at.getTime() - anchorMs) / cycleMs);
  const periodStart = new Date(anchorMs + cycleIndex * cycleMs);
  const periodEnd = new Date(periodStart.getTime() + cycleMs);
  return { periodKey: periodStart.toISOString().slice(0, 10), periodStart, periodEnd };
}

async function fetchCorporateAccount(db: Db, corporateId: string): Promise<CorporateAccountRow> {
  const [account] = await db
    .select()
    .from(corporateAccounts)
    .where(eq(corporateAccounts.id, corporateId));
  if (!account) throw new Error(`Corporate account ${corporateId} not found`);
  return account as CorporateAccountRow;
}

/** Total outstanding (ACCRUED+INVOICED) exposure across every period for one tenant. */
async function sumOutstandingCorporateExposure(db: Db, corporateId: string): Promise<number> {
  const rows = await db
    .select({ amountKobo: corporateBookings.amountKobo, vatKobo: corporateBookings.vatKobo })
    .from(corporateBookings)
    .where(
      and(
        eq(corporateBookings.corporateId, corporateId),
        inArray(corporateBookings.status, ['ACCRUED', 'INVOICED']),
      ),
    );
  return rows.reduce((sum, r) => sum + r.amountKobo + r.vatKobo, 0);
}

/**
 * Whether a tenant may be billed `incomingAmountKobo` more right now (checked before settling a
 * corporate booking or overstay charge): false if manually suspended, if an invoiced period is
 * overdue past its payment terms (which also persists the suspension, so it's visible and
 * doesn't need recomputing on every call), or if it would push total outstanding exposure past
 * the tenant's credit limit.
 */
export async function getCorporateBillingEligibility(
  db: Db,
  corporateId: string,
  incomingAmountKobo: number,
  at: Date = new Date(),
): Promise<CorporateBillingEligibility> {
  const account = await fetchCorporateAccount(db, corporateId);
  const { periodKey, periodStart, periodEnd } = resolveBillingPeriod(account, at);

  if (account.billingSuspendedAt) {
    return {
      eligible: false,
      reason: account.billingSuspendedReason ?? 'MANUAL',
      outstandingKobo: await sumOutstandingCorporateExposure(db, corporateId),
      limitKobo: account.creditLimitKobo,
      periodKey,
      periodStart,
      periodEnd,
    };
  }

  const invoicedRows = await db
    .select({ invoicedAt: corporateBookings.invoicedAt })
    .from(corporateBookings)
    .where(
      and(eq(corporateBookings.corporateId, corporateId), eq(corporateBookings.status, 'INVOICED')),
    );
  const termsMs = account.paymentTermsDays * 24 * 60 * 60 * 1000;
  const isOverdue = invoicedRows.some(
    (r) => r.invoicedAt && at.getTime() - r.invoicedAt.getTime() > termsMs,
  );
  const outstandingKobo = await sumOutstandingCorporateExposure(db, corporateId);

  if (isOverdue) {
    await db
      .update(corporateAccounts)
      .set({ billingSuspendedAt: at, billingSuspendedReason: 'OVERDUE_INVOICE' })
      .where(eq(corporateAccounts.id, corporateId));
    return {
      eligible: false,
      reason: 'OVERDUE_INVOICE',
      outstandingKobo,
      limitKobo: account.creditLimitKobo,
      periodKey,
      periodStart,
      periodEnd,
    };
  }

  if (
    account.creditLimitKobo !== null &&
    outstandingKobo + incomingAmountKobo > account.creditLimitKobo
  ) {
    return {
      eligible: false,
      reason: 'CREDIT_LIMIT_EXCEEDED',
      outstandingKobo,
      limitKobo: account.creditLimitKobo,
      periodKey,
      periodStart,
      periodEnd,
    };
  }

  return {
    eligible: true,
    reason: null,
    outstandingKobo,
    limitKobo: account.creditLimitKobo,
    periodKey,
    periodStart,
    periodEnd,
  };
}

export async function updateCorporateBillingSettings(
  db: Db,
  corporateId: string,
  patch: { billingCycleDays?: number; paymentTermsDays?: number; creditLimitKobo?: number | null },
): Promise<CorporateAccountRow> {
  const [row] = await db
    .update(corporateAccounts)
    .set({
      ...(patch.billingCycleDays !== undefined && {
        billingCycleDays: patch.billingCycleDays,
        billingAnchorAt: new Date(),
      }),
      ...(patch.paymentTermsDays !== undefined && { paymentTermsDays: patch.paymentTermsDays }),
      ...(patch.creditLimitKobo !== undefined && { creditLimitKobo: patch.creditLimitKobo }),
      updatedAt: new Date(),
    })
    .where(eq(corporateAccounts.id, corporateId))
    .returning();
  if (!row) throw new Error(`Corporate account ${corporateId} not found`);
  return row as CorporateAccountRow;
}

export async function suspendCorporateBilling(
  db: Db,
  corporateId: string,
  reason: CorporateBillingSuspensionReason = 'MANUAL',
): Promise<CorporateAccountRow> {
  const [row] = await db
    .update(corporateAccounts)
    .set({ billingSuspendedAt: new Date(), billingSuspendedReason: reason, updatedAt: new Date() })
    .where(eq(corporateAccounts.id, corporateId))
    .returning();
  if (!row) throw new Error(`Corporate account ${corporateId} not found`);
  return row as CorporateAccountRow;
}

export async function reactivateCorporateBilling(
  db: Db,
  corporateId: string,
): Promise<CorporateAccountRow> {
  const [row] = await db
    .update(corporateAccounts)
    .set({ billingSuspendedAt: null, billingSuspendedReason: null, updatedAt: new Date() })
    .where(eq(corporateAccounts.id, corporateId))
    .returning();
  if (!row) throw new Error(`Corporate account ${corporateId} not found`);
  return row as CorporateAccountRow;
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
  const period =
    data.billingPeriod ??
    resolveBillingPeriod(await fetchCorporateAccount(db, data.corporateId)).periodKey;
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

/** Which tenant (if any) a booking is already attributed to, without mutating anything. */
export async function findCorporateBookingAttribution(
  db: Db,
  bookingId: string,
): Promise<{ corporateId: string } | null> {
  const [row] = await db
    .select({ corporateId: corporateBookings.corporateId })
    .from(corporateBookings)
    .where(eq(corporateBookings.bookingId, bookingId));
  return row ?? null;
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
  const period =
    billingPeriod ?? resolveBillingPeriod(await fetchCorporateAccount(db, corporateId)).periodKey;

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

type TenantBillingBucket = {
  accruedCount: number;
  accruedAmountKobo: number;
  invoicedCount: number;
  invoicedAmountKobo: number;
  paidCount: number;
  paidAmountKobo: number;
  drivers: Set<string>;
  lastBookingAt: Date | null;
};

function emptyTenantBillingBucket(): TenantBillingBucket {
  return {
    accruedCount: 0,
    accruedAmountKobo: 0,
    invoicedCount: 0,
    invoicedAmountKobo: 0,
    paidCount: 0,
    paidAmountKobo: 0,
    drivers: new Set<string>(),
    lastBookingAt: null,
  };
}

function addToTenantBillingBucket(
  bucket: TenantBillingBucket,
  b: {
    driverUserId: string;
    amountKobo: number;
    vatKobo: number;
    status: CorporateBookingStatus;
    createdAt: Date;
  },
): void {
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
}

/**
 * Every active corporate tenant's accrual/invoiced/paid rollup for one billing period (admin
 * console). When `billingPeriod` is omitted, each tenant's own *current* period is resolved from
 * its own billing cycle (tenants can have different cycle lengths/anchors), rather than one
 * global period string.
 */
export async function listCorporateTenantBillingSummaries(
  db: Db,
  billingPeriod?: string,
  at: Date = new Date(),
): Promise<CorporateTenantBillingSummary[]> {
  const accounts = await db
    .select()
    .from(corporateAccounts)
    .where(eq(corporateAccounts.isActive, true));
  if (accounts.length === 0) return [];

  const results: CorporateTenantBillingSummary[] = [];

  for (const a of accounts as CorporateAccountRow[]) {
    const period = billingPeriod ?? resolveBillingPeriod(a, at).periodKey;
    const periodBookings = await db
      .select({
        driverUserId: corporateBookings.driverUserId,
        amountKobo: corporateBookings.amountKobo,
        vatKobo: corporateBookings.vatKobo,
        status: corporateBookings.status,
        createdAt: corporateBookings.createdAt,
      })
      .from(corporateBookings)
      .where(
        and(eq(corporateBookings.corporateId, a.id), eq(corporateBookings.billingPeriod, period)),
      );

    const bucket = emptyTenantBillingBucket();
    for (const b of periodBookings) addToTenantBillingBucket(bucket, b);

    const outstandingKobo = await sumOutstandingCorporateExposure(db, a.id);

    results.push({
      corporateId: a.id,
      slug: a.slug,
      legalName: a.legalName,
      billingTier: a.billingTier,
      isActive: a.isActive,
      billingPeriod: period,
      accruedCount: bucket.accruedCount,
      accruedAmountKobo: bucket.accruedAmountKobo,
      invoicedCount: bucket.invoicedCount,
      invoicedAmountKobo: bucket.invoicedAmountKobo,
      paidCount: bucket.paidCount,
      paidAmountKobo: bucket.paidAmountKobo,
      activeDrivers: bucket.drivers.size,
      lastBookingAt: bucket.lastBookingAt ? bucket.lastBookingAt.toISOString() : null,
      billingCycleDays: a.billingCycleDays,
      paymentTermsDays: a.paymentTermsDays,
      creditLimitKobo: a.creditLimitKobo,
      outstandingKobo,
      isSuspended: a.billingSuspendedAt !== null,
      suspensionReason: a.billingSuspendedReason,
    });
  }

  return results.sort((a, b) => b.accruedAmountKobo - a.accruedAmountKobo);
}

/** Bulk-transitions a tenant's ACCRUED bookings for a period to INVOICED; returns what moved. */
export async function markCorporateBookingsInvoiced(
  db: Db,
  corporateId: string,
  billingPeriod: string,
): Promise<{ count: number; amountKobo: number }> {
  const rows = await db
    .update(corporateBookings)
    .set({ status: 'INVOICED', invoicedAt: new Date() })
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

  const account = await fetchCorporateAccount(db, corporateId);
  const unattributed = await findUnattributedCorporateMemberBookings(db, corporateId);
  let count = 0;
  let amountKobo = 0;

  for (const b of unattributed) {
    const billingPeriod = resolveBillingPeriod(account, new Date(b.createdAt)).periodKey;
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

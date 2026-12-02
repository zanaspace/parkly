import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import type { Context } from 'hono';
import { timingSafeEqual } from 'node:crypto';
import {
  BookingListQuerySchema,
  BookingListSchema,
  BookingReceiptSchema,
  type BookingReceipt,
  BookingSchema,
  CancelBookingRequestSchema,
  CancelBookingResponseSchema,
  CreateBookingRequestSchema,
  CreateBookingResponseSchema,
  EarlyStartOptionSchema,
  EarlyStartRequestSchema,
  ExtendBookingRequestSchema,
  ExtendBookingResponseSchema,
  ExtensionOptionsSchema,
  OverstayPayRequestSchema,
  OverstayPayResponseSchema,
  UnpaidOverstaySchema,
  ReceiptLinkSchema,
  VerifyPaymentResponseSchema,
  type Booking,
  type BookingExtension,
  type Checkout,
  type CreateBookingResponse,
  type EmployerBillingDeclined,
} from '@parkly/contracts';
import { checkSearchWindow, extensionWindow, isOpenDuring } from '@parkly/domain/availability';
import {
  calculateExtensionQuote,
  cancellationPolicy,
  checkHoldCapacity,
  holdExpiresAt,
  paymentSplit,
  validateExtensionWindow,
  calculateEarlyStartQuote,
  earlyStartFor,
} from '@parkly/domain/booking';
import { generateBookingCode } from '@parkly/domain/codes';
import { mulDivRoundHalfUp, type Kobo } from '@parkly/domain/money';
import { quote as priceQuote, type Quote as DomainQuote } from '@parkly/domain/pricing';
import { lagosDateKey } from '@parkly/domain/time';
import { checkVerifiedDriverGate } from '@parkly/domain/verification';
import { v7 as uuidv7 } from 'uuid';
import type { AppDeps } from '../../app.js';
import { authenticate, authorize, loadActor, type AuthEnv } from '../../auth/context.js';
import { audit } from '../../lib/audit.js';
import { ApiError } from '../../lib/errors.js';
import { idempotent } from '../../lib/idempotency.js';
import { qrTickets } from '../../lib/qr-tickets.js';
import {
  BookingCodeTakenError,
  BookingHoldError,
  type BookingExtensionRow,
  type BookingRow,
  type LotRow,
  type PaymentRow,
} from '../../store/types.js';
import { loadSettings, toOpeningDay, toPublicQuote } from '../discovery/routes.js';
import { renderReceiptHtml } from './receipt.js';
import { issueReceipt } from './receipt-issue.js';
import { renderReceiptPdf } from './receipt-pdf.js';
import { overstayPricer } from './overstay-price.js';
import { settleCorporateBooking, verifyAndSettle } from './settle.js';

const json = <T>(schema: T) => ({ content: { 'application/json': { schema } } });
const LIST_LIMIT = 50;
const CODE_ATTEMPTS = 3;

/** Paystack needs an email; phone-only drivers get a per-driver address that is never mailed by us. */
const checkoutEmail = (userId: string) => `driver-${userId}@users.parkly.ng`;

/** Longest stay an extension may reach, measured from the booking's start (doc 02 §4). */
const MAX_EXTENDED_STAY_MIN = 24 * 60;

const lagosClock = (d: Date) =>
  d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Lagos' });
const lagosDay = (d: Date) =>
  d.toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'Africa/Lagos' });

/** "The car park closes at 00:00 and reopens Tue 07:00." (Lagos time) */
export function closedForExtensionDetail(closesAt: Date | null, reopensAt: Date | null): string {
  if (!closesAt) return 'The car park is closed during the extension window';
  const closes = `The car park closes at ${lagosClock(closesAt)}`;
  if (!reopensAt) return `${closes}, so this stay can’t be extended`;
  return `${closes} and reopens ${lagosDay(reopensAt)} ${lagosClock(reopensAt)}`;
}

export const toCheckout = (p: PaymentRow, booking: BookingRow): Checkout => ({
  reference: p.id,
  status: p.status,
  authorizationUrl: p.status === 'INITIATED' || p.status === 'PENDING' ? p.authorizationUrl : null,
  expiresAt:
    booking.status === 'PENDING_PAYMENT' ? (booking.holdExpiresAt?.toISOString() ?? null) : null,
});

export const toBookingExtension = (e: BookingExtensionRow): BookingExtension => ({
  id: e.id,
  bookingId: e.bookingId,
  kind: e.kind,
  startAt: e.startAt.toISOString(),
  newEndAt: e.newEndAt.toISOString(),
  addedMinutes: e.addedMinutes,
  priceKobo: e.priceKobo,
  status: e.status,
  createdAt: e.createdAt.toISOString(),
});

export function toBooking(
  b: BookingRow,
  lot: Pick<LotRow, 'id' | 'slug' | 'name' | 'addressLine' | 'selfCheckinEnabled'> &
    Partial<Pick<LotRow, 'area' | 'location' | 'entranceNotes' | 'requiresVerifiedDriver'>>,
  extra: {
    qrToken?: string | null;
    overstay?: Booking['overstay'];
    stay?: Booking['stay'];
    contactPhone?: string | null;
    checkInOpensAt?: string | null;
    driverVerified?: boolean;
  } = {},
): Booking {
  const lines = (b.pricingBreakdown as DomainQuote['lines'] | null) ?? [];
  return {
    id: b.id,
    code: b.code,
    status: b.status,
    product: b.product,
    bookingType: b.bookingType ?? 'RESERVE',
    startAt: b.startAt.toISOString(),
    endAt: b.endAt.toISOString(),
    holdExpiresAt: b.status === 'PENDING_PAYMENT' ? (b.holdExpiresAt?.toISOString() ?? null) : null,
    holdStartedAt: b.holdStartedAt ? b.holdStartedAt.toISOString() : null,
    holdingFeeKobo: b.holdingFeeKobo ?? 0,
    lot: {
      id: lot.id,
      slug: lot.slug,
      name: lot.name,
      addressLine: lot.addressLine,
      area: lot.area ?? null,
      location: lot.location ?? null,
      entranceNotes: lot.entranceNotes ?? null,
      contactPhone: extra.contactPhone ?? null,
      selfCheckIn: lot.selfCheckinEnabled,
      requiresVerifiedDriver: lot.requiresVerifiedDriver ?? false,
    },
    vehicle: { id: b.vehicleId, plate: b.plateNorm },
    priceKobo: b.priceKobo,
    serviceFeeKobo: b.serviceFeeKobo,
    totalKobo: b.totalKobo,
    lines: toPublicQuote({
      product: b.product,
      priceKobo: b.priceKobo,
      serviceFeeKobo: b.serviceFeeKobo,
      totalKobo: b.totalKobo,
      commissionKobo: 0,
      operatorAmountKobo: 0,
      lines,
    }).lines,
    qrToken: extra.qrToken ?? null,
    overstay: extra.overstay ?? null,
    checkInOpensAt: extra.checkInOpensAt ?? null,
    stay: extra.stay ?? null,
    driverVerified: Boolean(extra.driverVerified),
    createdAt: b.createdAt.toISOString(),
  };
}

/**
 * Driver bookings and payment (FR-BOOK-001/003/004, FR-PAY-001/002, doc 02 §6.4).
 * Prices come from the domain engine here; a booking is confirmed only by a
 * server-side verify of the payment, never by the app.
 */
export function bookingRoutes(deps: AppDeps) {
  const app = new OpenAPIHono<AuthEnv>();
  const middleware = [authenticate(deps.verifyToken), loadActor(deps.store)];
  const secured = { security: [{ bearerAuth: [] }], middleware };

  /** The receipt as a PDF download, named by its number and revision. */
  async function pdfResponse(c: Context, receipt: BookingReceipt) {
    const bytes = await renderReceiptPdf(receipt);
    const name = `parkly-${receipt.receiptNumber}${receipt.revision > 1 ? `-r${receipt.revision}` : ''}.pdf`;
    return c.body(bytes as unknown as ArrayBuffer, 200, {
      'content-type': 'application/pdf',
      'content-disposition': `attachment; filename="${name}"`,
      'cache-control': 'private, no-store',
    });
  }
  const ticketFor = qrTickets(deps);

  /**
   * Ticket, overstay price and stay for each booking (ADR 0016). Overstay is
   * priced here with the domain engine: live while the car is still in past
   * end + grace, as recorded after check-out.
   */
  async function viewsFor(rows: BookingRow[]) {
    const now = deps.now();
    const stays = await deps.store.attend.sessionsForBookings(rows.map((r) => r.id));
    // The booking's own plan and overstay terms, as at check-out (gap review L-3).
    const overstay = overstayPricer(deps.store);
    // How early the gate lets a car in (ADR 0023); the same setting the gate uses.
    const earlyMin = (await deps.store.settings.get<number>('booking.early_arrival_min')) ?? 30;
    const phoneMap = new Map<string, string | null>();
    for (const lotId of new Set(rows.map((r) => r.lotId))) {
      const l = await lotOf(lotId);
      const op = await deps.store.operators.find(l.operatorId);
      phoneMap.set(lotId, op?.contactPhoneEnc ? deps.crypto.decrypt(op.contactPhoneEnc) : null);
    }
    return Promise.all(
      rows.map(async (b) => {
        const terms = await overstay.terms(b);
        const graceMin = terms?.graceMin ?? 0;
        const s = stays.get(b.id);
        const driver = await deps.store.users.find(b.driverId);
        let stay: Booking['stay'] = null;
        if (s) {
          const late =
            !s.checkOutAt && s.checkInAt && now.getTime() > b.endAt.getTime() + graceMin * 60_000;
          const live = late ? await overstay.price(b, now) : null;
          stay = {
            checkedInAt: s.checkInAt?.toISOString() ?? null,
            checkedOutAt: s.checkOutAt?.toISOString() ?? null,
            overstayMinutes: live ? live.minutes : s.overstayMinutes,
            overstayKobo: live ? live.kobo : s.overstayAmountKobo,
            // Still parked past the grace: accruing, so due.
            overstayStatus: live && live.kobo > 0 ? 'DUE' : s.overstayStatus,
          };
        }
        return {
          qrToken: await ticketFor(b),
          overstay: terms,
          checkInOpensAt:
            b.status === 'CONFIRMED' && !s?.checkInAt
              ? b.bookingType === 'PARK_NOW'
                ? (b.holdStartedAt ?? b.createdAt).toISOString()
                : new Date(b.startAt.getTime() - earlyMin * 60_000).toISOString()
              : null,
          stay,
          contactPhone: phoneMap.get(b.lotId) ?? null,
          driverVerified: Boolean(driver?.isVerifiedDriver),
        };
      }),
    );
  }

  async function lotOf(lotId: string) {
    const lot = await deps.store.lots.findById(lotId);
    if (!lot) throw new Error(`lot ${lotId} of a booking is missing`);
    return lot;
  }

  /** The driver's own booking, or 404 (never 403: no enumeration). */
  /**
   * Runs a mutating booking request once per Idempotency-Key (AGENTS.md §5, gap
   * review P-13): a double tap or a retry gets the first response back instead
   * of a second checkout. Same store and rules as POST /bookings.
   */
  async function replayable<R extends Response>(
    c: Context<AuthEnv>,
    path: string,
    run: () => Promise<R>,
  ): Promise<R> {
    const result = await idempotent<unknown>(
      deps.store,
      {
        actorId: c.get('actor').userId,
        key: c.req.header('idempotency-key'),
        method: 'POST',
        path,
        body: await c.req.json().catch(() => null),
        now: deps.now(),
      },
      async () => {
        const res = await run();
        return { status: res.status, body: await res.json() };
      },
    );
    if (result.replayed) c.header('idempotent-replayed', 'true');
    return c.json(result.body, result.status as 200) as unknown as R;
  }

  async function ownBooking(c: Parameters<typeof authorize>[0], id: string) {
    const booking = await deps.store.bookings.find(id);
    if (!booking) throw new ApiError('BOOKING_NOT_FOUND');
    try {
      authorize(
        c,
        deps.logger,
        'booking:read:own',
        { ownerUserId: booking.driverId },
        {
          denyAs: 'NOT_FOUND',
        },
      );
    } catch (err) {
      if (err instanceof ApiError && err.code === 'NOT_FOUND')
        throw new ApiError('BOOKING_NOT_FOUND');
      throw err;
    }
    return booking;
  }

  app.openapi(
    createRoute({
      method: 'post',
      path: '/bookings',
      tags: ['bookings'],
      ...secured,
      request: {
        headers: z.object({ 'idempotency-key': z.string().optional() }),
        body: { ...json(CreateBookingRequestSchema), required: true },
      },
      responses: {
        201: { description: 'Space held; pay to confirm', ...json(CreateBookingResponseSchema) },
      },
    }),
    async (c) => {
      const actor = c.get('actor');
      authorize(c, deps.logger, 'booking:create:own', { ownerUserId: actor.userId });
      const body = c.req.valid('json');
      const result = await idempotent<CreateBookingResponse>(
        deps.store,
        {
          actorId: actor.userId,
          key: c.req.header('idempotency-key'),
          method: 'POST',
          path: '/v1/bookings',
          body,
          now: deps.now(),
        },
        async () => ({ status: 201, body: await createBooking(actor.userId, body) }),
      );
      if (result.replayed) c.header('idempotent-replayed', 'true');
      return c.json(result.body, 201);
    },
  );

  async function createBooking(
    driverId: string,
    body: z.infer<typeof CreateBookingRequestSchema>,
  ): Promise<CreateBookingResponse> {
    const now = deps.now();
    // FR-BOOK-008: an overstay unpaid for 24 hours must be paid (or waived) first.
    const unpaid = await deps.store.attend.unpaidOverstay(driverId);
    if (unpaid)
      throw new ApiError(
        'OVERSTAY_UNPAID',
        `Pay the overstay on booking ${unpaid.bookingCode} before booking again`,
      );
    const lot = await deps.store.lots.findLive(body.lotId, lagosDateKey(now));
    if (!lot) throw new ApiError('LOT_NOT_BOOKABLE');
    const driver = await deps.store.users.find(driverId);
    const verGate = checkVerifiedDriverGate({
      lotRequiresVerifiedDriver: Boolean(lot.requiresVerifiedDriver),
      isVerifiedDriver: Boolean(driver?.isVerifiedDriver),
    });
    if (!verGate.ok)
      throw new ApiError(
        'DRIVER_VERIFICATION_REQUIRED',
        'Verified driver required for this car park',
      );
    const vehicle = await deps.store.vehicles.find(driverId, body.vehicleId);
    if (!vehicle) throw new ApiError('NOT_FOUND', 'Vehicle not found');

    if (body.bookingType === 'PARK_NOW') {
      const activeHolds = await deps.store.bookings.activeHoldsCount(lot.id, now);
      const cap = checkHoldCapacity({
        activeHoldsCount: activeHolds,
        capacityBookable: lot.capacityBookable,
        holdCapPercent: lot.holdCapPercent,
      });
      if (!cap.allowed) {
        throw new ApiError(
          'HOLD_CAP_REACHED',
          'Park now holds are currently at capacity for this lot. Please reserve for a scheduled time.',
        );
      }
    }

    const { fees, limits } = await loadSettings(deps.store);
    const startAt = new Date(body.startAt);
    const endAt = new Date(body.endAt);
    const allowTestStays = deps.config.testShortStays;
    if (checkSearchWindow({ startAt, endAt, now, limits, product: body.product, allowTestStays }))
      throw new ApiError(
        'BOOKING_WINDOW_INVALID',
        'Pick a time on the quarter hour, from now up to 30 days ahead, of at most 24 hours',
      );
    const hours = await deps.store.lots.openingHours(lot.id);
    if (!isOpenDuring({ hours: hours.map(toOpeningDay), startAt, endAt, product: body.product }))
      throw new ApiError('BOOKING_OUTSIDE_OPENING_HOURS');
    const plan = (await deps.store.ratePlans.activeFor([lot.id])).find(
      (p) => p.product === body.product,
    );
    if (!plan) throw new ApiError('LOT_NOT_BOOKABLE', 'This lot does not sell that option');
    const priced = priceQuote({
      ratePlan: plan,
      startAt,
      endAt,
      settings: { ...fees, commissionBps: lot.commissionBps },
      allowTestStays,
    });
    if (!priced.ok)
      throw new ApiError(
        'PRICING_INVALID_DURATION',
        `The minimum stay here is ${plan.minMinutes} minutes`,
      );
    const q = priced.quote;
    const split = paymentSplit({
      priceKobo: q.priceKobo,
      serviceFeeKobo: q.serviceFeeKobo,
      commissionBps: lot.commissionBps,
    });

    // The operator's share goes to their Paystack subaccount. Demo lots on dev have none.
    const payout = await deps.store.payoutAccounts.find(lot.operatorId);
    const subaccountCode = payout?.status === 'ACTIVE' ? payout.providerSubaccountCode : null;
    if (!subaccountCode && deps.config.appEnv === 'prod')
      throw new ApiError('LOT_NOT_BOOKABLE', 'This lot cannot take payments yet');

    // No open redirects: Paystack may only send drivers back to our own sites.
    let callbackUrl: string | null = null;
    if (body.returnTo) {
      if (!deps.config.corsOrigins.includes(new URL(body.returnTo).origin))
        throw new ApiError('VALIDATION_FAILED', 'returnTo must be a Parkly site');
      callbackUrl = body.returnTo;
    }

    const holdMinutes = (await deps.store.settings.get<number>('booking.hold_minutes')) ?? 10;
    const bookingId = uuidv7();
    const paymentId = uuidv7();
    let held: Awaited<ReturnType<typeof deps.store.bookings.hold>> | undefined;
    for (let attempt = 1; !held; attempt++) {
      try {
        held = await deps.store.bookings.hold(
          {
            id: bookingId,
            code: generateBookingCode(),
            driverId,
            vehicleId: vehicle.id,
            plateNorm: vehicle.plateNorm,
            lotId: lot.id,
            product: body.product,
            bookingType: body.bookingType ?? 'RESERVE',
            startAt,
            endAt,
            holdExpiresAt: holdExpiresAt(now, holdMinutes),
            priceKobo: q.priceKobo,
            serviceFeeKobo: q.serviceFeeKobo,
            commissionBps: lot.commissionBps,
            ratePlanId: plan.id,
            pricingBreakdown: q.lines,
            source: body.source,
          },
          {
            id: paymentId,
            payerUserId: driverId,
            provider:
              deps.payments.name === 'paystack'
                ? 'PAYSTACK'
                : deps.payments.name === 'flutterwave'
                  ? 'FLUTTERWAVE'
                  : 'FAKE',
            amountKobo: split.amountKobo,
            platformAmountKobo: split.platformAmountKobo,
            operatorAmountKobo: split.operatorAmountKobo,
            operatorId: lot.operatorId,
            subaccountCode,
          },
          now,
        );
      } catch (err) {
        if (err instanceof BookingHoldError) throw new ApiError(err.code);
        if (err instanceof BookingCodeTakenError && attempt < CODE_ATTEMPTS) continue;
        throw err;
      }
    }

    let corporateBilling: {
      tenantId: string;
      companyName: string | null;
      costCenterId: string | null;
      workEmail: string | null;
    } | null = null;
    let employerBillingDeclined: EmployerBillingDeclined | null = null;

    if (body.corporate) {
      try {
        let corporateTenantId: string | null = null;
        let companyName = body.corporateCompany ?? null;

        // 1. The driver's own verified corporate membership always wins. It must never be
        //    overridden by a free-text company name the client happened to send — otherwise a
        //    driver who is actually linked to their real employer can get silently attributed
        //    to a different (or auto-provisioned demo/duplicate) tenant, and the real company's
        //    dashboard never sees the charge.
        const userTenants = await deps.store.corporate.findTenantsForUser(driverId);
        const membershipTenant = userTenants[0];
        if (membershipTenant) {
          const tenantMatch = await deps.store.corporate.findBySlug(membershipTenant.slug);
          if (tenantMatch) {
            corporateTenantId = tenantMatch.account.id;
            companyName = tenantMatch.account.legalName;
          }
        }

        const cleanCompany = (body.corporateCompany ?? 'Corporate Fleet').trim();
        const slugCandidate =
          cleanCompany.toLowerCase().replace(/[^a-z0-9-]/g, '') || 'sellyticshq';

        // 2. Direct match on slug (only reached for a driver with no existing membership)
        if (!corporateTenantId) {
          let directMatch = await deps.store.corporate.findBySlug(slugCandidate);

          // 3. Common aliases
          if (!directMatch) {
            if (slugCandidate.includes('sellytichq') || slugCandidate.includes('sellyticshq')) {
              directMatch =
                (await deps.store.corporate.findBySlug('sellytichq')) ??
                (await deps.store.corporate.findBySlug('sellyticshq'));
            } else if (slugCandidate.includes('cicod')) {
              directMatch =
                (await deps.store.corporate.findBySlug('cicodcrm')) ??
                (await deps.store.corporate.findBySlug('cicod'));
            }
          }

          if (directMatch) {
            corporateTenantId = directMatch.account.id;
            companyName = directMatch.account.legalName;
          }
        }

        // 4. Default seed tenants
        if (!corporateTenantId) {
          const defaultTenant =
            (await deps.store.corporate.findBySlug('sellyticshq')) ??
            (await deps.store.corporate.findBySlug('sellytichq')) ??
            (await deps.store.corporate.findBySlug('zenith'));
          if (defaultTenant) {
            corporateTenantId = defaultTenant.account.id;
            companyName = companyName ?? defaultTenant.account.legalName;
          }
        }

        // 5. If tenant does not exist in DB yet, auto-provision it so bookings are never dropped
        if (!corporateTenantId) {
          const autoAccount = await deps.store.corporate.createAccount({
            slug: slugCandidate,
            legalName: cleanCompany,
            cacRcNumber: 'RC-CORP-AUTO',
            industry: 'Enterprise Mobility',
            headOfficeAddress: 'Victoria Island, Lagos, Nigeria',
            primaryContactName: 'Corporate Administrator',
            primaryContactEmail: `admin@${slugCandidate}.com`,
            primaryContactPhone: '+2348000000000',
          });
          corporateTenantId = autoAccount.id;
          companyName = autoAccount.legalName;
        }

        // Gate: a suspended tenant, one past its credit limit, or one with an overdue invoice
        // never gets a new ₦0-to-driver corporate booking — it falls back to the normal
        // driver-paid checkout below instead, same as a booking with no corporate attribution.
        const eligibility = await deps.store.corporate.getBillingEligibility(
          corporateTenantId,
          split.amountKobo,
          now,
        );
        if (eligibility.eligible) {
          const member = await deps.store.corporate.findMember(corporateTenantId, driverId);
          corporateBilling = {
            tenantId: corporateTenantId,
            companyName,
            costCenterId: member?.costCenterId ?? null,
            workEmail: member?.workEmail ?? null,
          };
        } else {
          employerBillingDeclined = eligibility.reason ? { reason: eligibility.reason } : null;
          deps.logger.info(
            {
              event: 'booking.corporate_billing_declined',
              bookingId,
              corporateTenantId,
              reason: eligibility.reason,
            },
            'corporate billing unavailable for this tenant; falling back to driver-paid checkout',
          );
        }
      } catch (attribErr) {
        // Resolving which employer (if any) owns this booking failed before anything was
        // settled — fall back to the driver-paid checkout below rather than either dropping the
        // booking or billing an unverified employer.
        deps.logger.error(
          { err: attribErr, bookingId },
          'Failed to resolve corporate billing attribution; falling back to driver-paid checkout',
        );
      }
    }

    if (corporateBilling) {
      const settled = await settleCorporateBooking(deps, paymentId, split.amountKobo);
      try {
        const vatKobo = Math.round(split.amountKobo * 0.075);
        await deps.store.corporate.recordBooking({
          corporateId: corporateBilling.tenantId,
          bookingId,
          driverUserId: driverId,
          costCenterId: corporateBilling.costCenterId,
          workEmail: corporateBilling.workEmail,
          companyName: corporateBilling.companyName ?? 'Corporate Account',
          amountKobo: split.amountKobo,
          serviceFeeKobo: q.serviceFeeKobo,
          vatKobo,
        });
      } catch (recordErr) {
        // The booking and payment already succeeded; a billing-attribution failure must not
        // undo that. But it silently drops a company's charge, so it's an error, not a warning
        // — the admin "unattributed bookings" backfill is the recovery path for this booking.
        deps.logger.error(
          { err: recordErr, bookingId },
          'Failed to record corporate booking attribution',
        );
      }

      deps.logger.info(
        {
          event: 'booking.corporate_confirmed',
          bookingId,
          lotId: lot.id,
          company: body.corporateCompany,
        },
        'corporate fleet booking confirmed and invoiced to employer',
      );
      const op = await deps.store.operators.find(lot.operatorId);
      const contactPhone = op?.contactPhoneEnc ? deps.crypto.decrypt(op.contactPhoneEnc) : null;
      return {
        booking: toBooking(settled.booking, lot, {
          contactPhone,
          driverVerified: Boolean(driver?.isVerifiedDriver),
        }),
        payment: toCheckout(settled.payment, settled.booking),
        employerBillingDeclined: null,
      };
    }

    // Also reached when `body.corporate` was never set, or when corporate billing above was
    // declined (suspended tenant, over its credit limit, or an overdue invoice).
    let payment: PaymentRow;
    try {
      const checkout = await deps.payments.initialize({
        reference: paymentId,
        amountKobo: split.amountKobo,
        email: checkoutEmail(driverId),
        subaccountCode,
        platformShareKobo: split.platformAmountKobo,
        callbackUrl,
        metadata: { bookingCode: held.booking.code, bookingId },
      });
      payment = await deps.store.payments.checkoutStarted(paymentId, checkout, deps.now());
    } catch (err) {
      deps.logger.error({ err, bookingId }, 'checkout could not start');
      await deps.store.bookings.releaseHold(bookingId, 'checkout.failed', deps.now());
      throw new ApiError('PAYMENT_PROVIDER_UNAVAILABLE');
    }
    deps.logger.info({ event: 'booking.hold_created', bookingId, lotId: lot.id }, 'booking held');
    const op = await deps.store.operators.find(lot.operatorId);
    const contactPhone = op?.contactPhoneEnc ? deps.crypto.decrypt(op.contactPhoneEnc) : null;
    return {
      booking: toBooking(held.booking, lot, {
        contactPhone,
        driverVerified: Boolean(driver?.isVerifiedDriver),
      }),
      payment: toCheckout(payment, held.booking),
      employerBillingDeclined,
    };
  }

  app.openapi(
    createRoute({
      method: 'get',
      path: '/bookings',
      tags: ['bookings'],
      ...secured,
      request: { query: BookingListQuerySchema },
      responses: { 200: { description: 'My bookings', ...json(BookingListSchema) } },
    }),
    async (c) => {
      const actor = c.get('actor');
      authorize(c, deps.logger, 'booking:read:own', { ownerUserId: actor.userId });
      const rows = await deps.store.bookings.listForDriver(
        actor.userId,
        c.req.valid('query').status,
        deps.now(),
        LIST_LIMIT,
      );
      const lots = new Map<string, LotRow>();
      for (const id of new Set(rows.map((r) => r.lotId))) lots.set(id, await lotOf(id));
      const views = await viewsFor(rows);
      const items = rows.map((r, i) => toBooking(r, lots.get(r.lotId) as LotRow, views[i]));
      return c.json({ items }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/bookings/{id}',
      tags: ['bookings'],
      ...secured,
      request: { params: z.object({ id: z.uuid() }) },
      responses: { 200: { description: 'One booking', ...json(BookingSchema) } },
    }),
    async (c) => {
      const booking = await ownBooking(c, c.req.valid('param').id);
      const [view] = await viewsFor([booking]);
      return c.json(toBooking(booking, await lotOf(booking.lotId), view), 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/bookings/{id}/receipt',
      tags: ['bookings'],
      ...secured,
      request: {
        params: z.object({ id: z.uuid() }),
        query: z.object({ format: z.enum(['json', 'html', 'pdf']).default('json') }),
      },
      responses: {
        200: {
          description: 'Booking receipt',
          content: {
            'application/json': { schema: BookingReceiptSchema },
            'text/html': { schema: z.string() },
            'application/pdf': { schema: z.string() },
          },
        },
      },
    }),
    async (c) => {
      const booking = await ownBooking(c, c.req.valid('param').id);
      // FR-BOOK-009: the stored receipt, issued or brought up to date (gap review L-5).
      const issued = await issueReceipt(deps, booking);
      if (!issued) throw new ApiError('NOT_FOUND', 'There is no receipt until something is paid');
      const format = c.req.valid('query').format;
      if (format === 'pdf') return pdfResponse(c, issued.receipt);
      const accept = c.req.header('accept') ?? '';
      if (format === 'html' || accept.includes('text/html')) {
        return c.html(renderReceiptHtml(issued.receipt), 200);
      }
      return c.json(issued.receipt, 200);
    },
  );

  /**
   * A receipt link that opens in any browser without the driver's token (gap
   * review S-2): signed for this booking only and valid for five minutes.
   */
  const RECEIPT_LINK_MS = 5 * 60_000;
  const receiptSignature = (bookingId: string, exp: number) =>
    deps.crypto.lookupHash(`receipt-link:${bookingId}:${exp}`).toString('base64url');

  app.openapi(
    createRoute({
      method: 'post',
      path: '/bookings/{id}/receipt-link',
      tags: ['bookings'],
      ...secured,
      request: { params: z.object({ id: z.uuid() }) },
      responses: {
        200: {
          description: 'Short-lived receipt link',
          ...json(ReceiptLinkSchema),
        },
      },
    }),
    async (c) => {
      const booking = await ownBooking(c, c.req.valid('param').id);
      const exp = deps.now().getTime() + RECEIPT_LINK_MS;
      const origin = new URL(c.req.url).origin;
      const url = `${origin}/v1/receipts/${booking.id}?exp=${exp}&sig=${receiptSignature(booking.id, exp)}`;
      return c.json({ url, expiresAt: new Date(exp).toISOString() }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/receipts/{id}',
      tags: ['bookings'],
      request: {
        params: z.object({ id: z.uuid() }),
        query: z.object({
          exp: z.coerce.number().int(),
          sig: z.string().max(100),
          format: z.enum(['html', 'pdf']).default('html'),
        }),
      },
      responses: {
        200: { description: 'Receipt page', content: { 'text/html': { schema: z.string() } } },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const { exp, sig } = c.req.valid('query');
      const now = deps.now().getTime();
      const expected = Buffer.from(receiptSignature(id, exp));
      const given = Buffer.from(sig);
      const valid =
        exp > now &&
        exp <= now + RECEIPT_LINK_MS &&
        given.length === expected.length &&
        timingSafeEqual(given, expected);
      if (!valid) throw new ApiError('NOT_FOUND', 'This receipt link has expired');
      const booking = await deps.store.bookings.find(id);
      if (!booking) throw new ApiError('BOOKING_NOT_FOUND');
      const issued = await issueReceipt(deps, booking);
      if (!issued) throw new ApiError('NOT_FOUND', 'There is no receipt until something is paid');
      c.header('cache-control', 'private, no-store');
      if (c.req.valid('query').format === 'pdf') return pdfResponse(c, issued.receipt);
      return c.html(renderReceiptHtml(issued.receipt), 200);
    },
  );

  // Doc 01 §5.2: the app returns from checkout before the webhook; ask the provider now.
  app.openapi(
    createRoute({
      method: 'post',
      path: '/payments/{reference}/verify',
      tags: ['bookings'],
      ...secured,
      request: { params: z.object({ reference: z.uuid() }) },
      responses: {
        200: { description: 'Payment and booking now', ...json(VerifyPaymentResponseSchema) },
      },
    }),
    async (c) => {
      const reference = c.req.valid('param').reference;
      const payment = await deps.store.payments.find(reference);
      if (!payment?.bookingId) throw new ApiError('PAYMENT_NOT_FOUND');
      let booking = await ownBooking(c, payment.bookingId).catch((err: unknown) => {
        throw err instanceof ApiError && err.code === 'BOOKING_NOT_FOUND'
          ? new ApiError('PAYMENT_NOT_FOUND')
          : err;
      });
      let current = payment;
      if (payment.status === 'INITIATED' || payment.status === 'PENDING') {
        try {
          const settled = await verifyAndSettle(deps, reference);
          if (settled) ({ booking, payment: current } = settled);
        } catch (err) {
          deps.logger.error({ err, paymentId: reference }, 'verify failed');
          throw new ApiError('PAYMENT_PROVIDER_UNAVAILABLE');
        }
      }
      return c.json(
        {
          payment: toCheckout(current, booking),
          booking: toBooking(booking, await lotOf(booking.lotId), (await viewsFor([booking]))[0]),
        },
        200,
      );
    },
  );

  // FR-BOOK-005: how far this stay can be extended, so clients only offer valid durations.
  app.openapi(
    createRoute({
      method: 'get',
      path: '/bookings/{id}/extensions/options',
      tags: ['bookings'],
      ...secured,
      request: { params: z.object({ id: z.uuid() }) },
      responses: {
        200: { description: 'Extension options', ...json(ExtensionOptionsSchema) },
      },
    }),
    async (c) => {
      const booking = await ownBooking(c, c.req.valid('param').id);
      const maxEndAt = new Date(booking.startAt.getTime() + MAX_EXTENDED_STAY_MIN * 60_000);
      const extendable = booking.status === 'CONFIRMED' || booking.status === 'CHECKED_IN';
      if (!extendable) {
        return c.json(
          {
            extendable: false,
            extendableUntil: null,
            closesAt: null,
            reopensAt: null,
            maxEndAt: maxEndAt.toISOString(),
          },
          200,
        );
      }
      const hours = await deps.store.lots.openingHours(booking.lotId);
      const w = extensionWindow({
        hours: hours.map(toOpeningDay),
        currentEndAt: booking.endAt,
        maxEndAt,
        product: booking.product,
      });
      return c.json(
        {
          extendable: true,
          extendableUntil: w.extendableUntil?.toISOString() ?? null,
          closesAt: w.closesAt?.toISOString() ?? null,
          reopensAt: w.reopensAt?.toISOString() ?? null,
          maxEndAt: maxEndAt.toISOString(),
        },
        200,
      );
    },
  );

  // FR-BOOK-005: extend a booking forward on the 15-minute grid.
  app.openapi(
    createRoute({
      method: 'post',
      path: '/bookings/{id}/extensions',
      tags: ['bookings'],
      ...secured,
      request: {
        params: z.object({ id: z.uuid() }),
        headers: z.object({ 'idempotency-key': z.string().optional() }),
        body: { ...json(ExtendBookingRequestSchema), required: true },
      },
      responses: {
        200: { description: 'Booking extension', ...json(ExtendBookingResponseSchema) },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      return replayable(c, `/v1/bookings/${id}/extensions`, async () => {
        const body = c.req.valid('json');
        const actor = c.get('actor');
        const booking = await ownBooking(c, id);
        const now = deps.now();

        const newEndAt = new Date(body.newEndAt);
        const validation = validateExtensionWindow({
          startAt: booking.startAt,
          currentEndAt: booking.endAt,
          newEndAt,
          now,
          status: booking.status,
          maxDurationMinutes: MAX_EXTENDED_STAY_MIN,
          graceMin: await deps.store.settings
            .get<number>('session.overstay_grace_min')
            .then((v) => v ?? 10),
          allowTestStays: deps.config.testShortStays,
        });
        if (!validation.ok) {
          if (validation.code === 'BOOKING_NOT_EXTENDABLE') {
            throw new ApiError('BOOKING_NOT_EXTENDABLE', 'This booking cannot be extended');
          }
          if (validation.code === 'EXTENSION_TOO_LATE') {
            throw new ApiError(
              'BOOKING_WINDOW_INVALID',
              'This stay has already ended. Pay the overstay at check-out instead',
            );
          }
          throw new ApiError(
            'BOOKING_WINDOW_INVALID',
            `Invalid extension window: ${validation.code}`,
          );
        }

        const lot = await lotOf(booking.lotId);
        const hours = (await deps.store.lots.openingHours(lot.id)).map(toOpeningDay);
        if (
          !isOpenDuring({
            hours,
            startAt: booking.endAt,
            endAt: newEndAt,
            product: booking.product,
          })
        ) {
          const w = extensionWindow({
            hours,
            currentEndAt: booking.endAt,
            maxEndAt: newEndAt,
            product: booking.product,
          });
          throw new ApiError(
            'BOOKING_OUTSIDE_OPENING_HOURS',
            closedForExtensionDetail(w.closesAt, w.reopensAt),
          );
        }

        // The booking's own plan, as for overstay: whole stay minus what was paid, both
        // at the price it was sold at, so a later price cut can't make it free (P-14).
        const plan = await deps.store.ratePlans.find(booking.ratePlanId);
        if (!plan)
          throw new ApiError('LOT_NOT_BOOKABLE', 'This lot does not have an active rate plan');

        const extQuote = calculateExtensionQuote({
          ratePlan: plan,
          settings: { commissionBps: booking.commissionBps },
          startAt: booking.startAt,
          currentEndAt: booking.endAt,
          newEndAt,
          currentPriceKobo: booking.priceKobo,
        });

        const extensionId = uuidv7();

        if (extQuote.priceKobo === 0) {
          try {
            const held = await deps.store.bookings.holdExtension(
              {
                id: extensionId,
                bookingId: booking.id,
                newEndAt,
                priceKobo: 0,
                platformAmountKobo: 0,
                operatorAmountKobo: 0,
                holdExpiresAt: now,
              },
              null,
              now,
            );
            const updatedBooking = await deps.store.bookings.confirmExtension(
              extensionId,
              null,
              now,
            );
            const extRow = await deps.store.bookings.findExtension(extensionId);
            const [view] = await viewsFor([updatedBooking]);
            return c.json(
              {
                extension: toBookingExtension(extRow ?? held.extension),
                booking: toBooking(updatedBooking, lot, view),
                payment: null,
              },
              200,
            );
          } catch (err) {
            if (err instanceof BookingHoldError) throw new ApiError(err.code);
            throw err;
          }
        }

        const payout = await deps.store.payoutAccounts.find(lot.operatorId);
        const subaccountCode = payout?.status === 'ACTIVE' ? payout.providerSubaccountCode : null;
        if (!subaccountCode && deps.config.appEnv === 'prod') {
          throw new ApiError('LOT_NOT_BOOKABLE', 'This lot cannot take payments yet');
        }

        let callbackUrl: string | null = null;
        if (body.returnTo) {
          if (!deps.config.corsOrigins.includes(new URL(body.returnTo).origin)) {
            throw new ApiError('VALIDATION_FAILED', 'returnTo must be a Parkly site');
          }
          callbackUrl = body.returnTo;
        }

        const paymentId = uuidv7();
        let held: Awaited<ReturnType<typeof deps.store.bookings.holdExtension>>;
        try {
          held = await deps.store.bookings.holdExtension(
            {
              id: extensionId,
              bookingId: booking.id,
              newEndAt,
              priceKobo: extQuote.priceKobo,
              platformAmountKobo: extQuote.commissionKobo,
              operatorAmountKobo: extQuote.operatorAmountKobo,
              holdExpiresAt: holdExpiresAt(
                now,
                (await deps.store.settings.get<number>('booking.hold_minutes')) ?? 10,
              ),
            },
            {
              id: paymentId,
              kind: 'EXTENSION',
              payerUserId: actor.userId,
              provider: deps.payments.name === 'paystack' ? 'PAYSTACK' : 'FAKE',
              amountKobo: extQuote.priceKobo,
              platformAmountKobo: extQuote.commissionKobo,
              operatorAmountKobo: extQuote.operatorAmountKobo,
              operatorId: lot.operatorId,
              subaccountCode,
            },
            now,
          );
        } catch (err) {
          if (err instanceof BookingHoldError) throw new ApiError(err.code);
          throw err;
        }

        let payment: PaymentRow;
        try {
          const checkout = await deps.payments.initialize({
            reference: paymentId,
            amountKobo: extQuote.priceKobo,
            email: checkoutEmail(actor.userId),
            subaccountCode,
            platformShareKobo: extQuote.commissionKobo,
            callbackUrl,
            metadata: { bookingCode: booking.code, bookingId: booking.id, extensionId },
          });
          payment = await deps.store.payments.checkoutStarted(paymentId, checkout, deps.now());
        } catch (err) {
          deps.logger.error(
            { err, bookingId: booking.id, extensionId },
            'extension checkout failed',
          );
          // Give the space back now rather than when the hold runs out (gap review P-4).
          await deps.store.bookings.releaseExtension(extensionId, 'EXPIRED', deps.now());
          throw new ApiError('PAYMENT_PROVIDER_UNAVAILABLE');
        }

        const [view] = await viewsFor([booking]);
        return c.json(
          {
            extension: toBookingExtension(held.extension),
            booking: toBooking(booking, lot, view),
            payment: toCheckout(payment, booking),
          },
          200,
        );
      });
    },
  );

  /**
   * ADR 0023 stage 2: what an early start would cost now, or why there is none.
   * Free space and opening hours are checked here and again by the hold.
   */
  async function earlyStartOption(booking: BookingRow) {
    const none = (reason: 'NOT_NEEDED' | 'NOT_CONFIRMED' | 'FULL' | 'CLOSED') => ({
      available: false,
      reason,
      newStartAt: null,
      addedMinutes: null,
      priceKobo: null,
      quote: null,
    });
    if (booking.status !== 'CONFIRMED') return none('NOT_CONFIRMED');
    const now = deps.now();
    const earlyArrivalMin =
      (await deps.store.settings.get<number>('booking.early_arrival_min')) ?? 30;
    const early = earlyStartFor({ now, startAt: booking.startAt, earlyArrivalMin });
    if (!early) return none('NOT_NEEDED');
    const lot = await lotOf(booking.lotId);
    const hours = (await deps.store.lots.openingHours(lot.id)).map(toOpeningDay);
    if (
      !isOpenDuring({
        hours,
        startAt: early.newStartAt,
        endAt: booking.startAt,
        product: booking.product,
      })
    )
      return none('CLOSED');
    const slots = await deps.store.inventory.slots([lot.id], early.newStartAt, booking.startAt);
    const full = slots.some((x) => x.capacity - x.booked - x.held - x.passReserved - x.blocked < 1);
    if (full || lot.status !== 'LIVE') return none('FULL');
    const plan = await deps.store.ratePlans.find(booking.ratePlanId);
    if (!plan) return none('CLOSED');
    const q = calculateEarlyStartQuote({
      ratePlan: plan,
      commissionBps: booking.commissionBps,
      newStartAt: early.newStartAt,
      endAt: booking.endAt,
      currentPriceKobo: booking.priceKobo as Kobo,
    });
    return {
      available: true,
      reason: null,
      newStartAt: early.newStartAt.toISOString(),
      addedMinutes: early.addedMinutes,
      priceKobo: q.priceKobo as number,
      quote: q,
    };
  }

  // ADR 0023 stage 2: can this early driver start now, and for how much?
  app.openapi(
    createRoute({
      method: 'get',
      path: '/bookings/{id}/early-start',
      tags: ['bookings'],
      ...secured,
      request: { params: z.object({ id: z.uuid() }) },
      responses: { 200: { description: 'Early start option', ...json(EarlyStartOptionSchema) } },
    }),
    async (c) => {
      const booking = await ownBooking(c, c.req.valid('param').id);
      const option = await earlyStartOption(booking);
      return c.json(
        {
          available: option.available,
          reason: option.reason,
          newStartAt: option.newStartAt,
          addedMinutes: option.addedMinutes,
          priceKobo: option.priceKobo,
        },
        200,
      );
    },
  );

  // ADR 0023 stage 2: pay to start earlier when there is space.
  app.openapi(
    createRoute({
      method: 'post',
      path: '/bookings/{id}/early-start',
      tags: ['bookings'],
      ...secured,
      request: {
        params: z.object({ id: z.uuid() }),
        headers: z.object({ 'idempotency-key': z.string().optional() }),
        body: { ...json(EarlyStartRequestSchema), required: true },
      },
      responses: {
        200: { description: 'Early start', ...json(ExtendBookingResponseSchema) },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      return replayable(c, `/v1/bookings/${id}/early-start`, async () => {
        const body = c.req.valid('json');
        const actor = c.get('actor');
        const booking = await ownBooking(c, id);
        const option = await earlyStartOption(booking);
        if (!option.available || !option.quote || !option.newStartAt) {
          if (option.reason === 'FULL') throw new ApiError('BOOKING_SLOT_UNAVAILABLE');
          if (option.reason === 'CLOSED') throw new ApiError('BOOKING_OUTSIDE_OPENING_HOURS');
          if (option.reason === 'NOT_NEEDED')
            throw new ApiError('BOOKING_WINDOW_INVALID', 'Check-in is already open: just check in');
          throw new ApiError('BOOKING_NOT_EXTENDABLE', 'This booking cannot start earlier');
        }
        // The driver confirms the time we quoted; it moves every 15 minutes.
        if (new Date(body.newStartAt).getTime() !== Date.parse(option.newStartAt))
          throw new ApiError(
            'BOOKING_WINDOW_INVALID',
            'The early start time has changed. Check the new price and try again',
          );
        const newStartAt = new Date(option.newStartAt);
        const q = option.quote;
        const lot = await lotOf(booking.lotId);
        const now = deps.now();
        const extensionId = uuidv7();
        const earlyStart = {
          id: extensionId,
          bookingId: booking.id,
          newStartAt,
          priceKobo: q.priceKobo,
          platformAmountKobo: q.commissionKobo,
          operatorAmountKobo: q.operatorAmountKobo,
        };

        if (q.priceKobo === 0) {
          try {
            const held = await deps.store.bookings.holdEarlyStart(
              { ...earlyStart, holdExpiresAt: now },
              null,
              now,
            );
            const updated = await deps.store.bookings.confirmExtension(extensionId, null, now);
            const extRow = await deps.store.bookings.findExtension(extensionId);
            const [view] = await viewsFor([updated]);
            return c.json(
              {
                extension: toBookingExtension(extRow ?? held.extension),
                booking: toBooking(updated, lot, view),
                payment: null,
              },
              200,
            );
          } catch (err) {
            if (err instanceof BookingHoldError) throw new ApiError(err.code);
            throw err;
          }
        }

        const payout = await deps.store.payoutAccounts.find(lot.operatorId);
        const subaccountCode = payout?.status === 'ACTIVE' ? payout.providerSubaccountCode : null;
        if (!subaccountCode && deps.config.appEnv === 'prod')
          throw new ApiError('LOT_NOT_BOOKABLE', 'This lot cannot take payments yet');
        let callbackUrl: string | null = null;
        if (body.returnTo) {
          if (!deps.config.corsOrigins.includes(new URL(body.returnTo).origin))
            throw new ApiError('VALIDATION_FAILED', 'returnTo must be a Parkly site');
          callbackUrl = body.returnTo;
        }

        const paymentId = uuidv7();
        let held: Awaited<ReturnType<typeof deps.store.bookings.holdEarlyStart>>;
        try {
          held = await deps.store.bookings.holdEarlyStart(
            {
              ...earlyStart,
              holdExpiresAt: holdExpiresAt(
                now,
                (await deps.store.settings.get<number>('booking.hold_minutes')) ?? 10,
              ),
            },
            {
              id: paymentId,
              kind: 'EXTENSION',
              payerUserId: actor.userId,
              provider: deps.payments.name === 'paystack' ? 'PAYSTACK' : 'FAKE',
              amountKobo: q.priceKobo,
              platformAmountKobo: q.commissionKobo,
              operatorAmountKobo: q.operatorAmountKobo,
              operatorId: lot.operatorId,
              subaccountCode,
            },
            now,
          );
        } catch (err) {
          if (err instanceof BookingHoldError) throw new ApiError(err.code);
          throw err;
        }

        let payment: PaymentRow;
        try {
          const checkout = await deps.payments.initialize({
            reference: paymentId,
            amountKobo: q.priceKobo,
            email: checkoutEmail(actor.userId),
            subaccountCode,
            platformShareKobo: q.commissionKobo,
            callbackUrl,
            metadata: { bookingCode: booking.code, bookingId: booking.id, extensionId },
          });
          payment = await deps.store.payments.checkoutStarted(paymentId, checkout, deps.now());
        } catch (err) {
          deps.logger.error(
            { err, bookingId: booking.id, extensionId },
            'early start checkout failed',
          );
          // Give the space back now rather than when the hold runs out (gap review P-4).
          await deps.store.bookings.releaseExtension(extensionId, 'EXPIRED', deps.now());
          throw new ApiError('PAYMENT_PROVIDER_UNAVAILABLE');
        }

        const [view] = await viewsFor([booking]);
        return c.json(
          {
            extension: toBookingExtension(held.extension),
            booking: toBooking(booking, lot, view),
            payment: toCheckout(payment, booking),
          },
          200,
        );
      });
    },
  );

  // FR-BOOK-006: cancel a booking with policy calculation and optional refund.
  app.openapi(
    createRoute({
      method: 'post',
      path: '/bookings/{id}/cancel',
      tags: ['bookings'],
      ...secured,
      request: {
        params: z.object({ id: z.uuid() }),
        headers: z.object({ 'idempotency-key': z.string().optional() }),
        body: { ...json(CancelBookingRequestSchema), required: false },
      },
      responses: {
        200: { description: 'Booking cancellation', ...json(CancelBookingResponseSchema) },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      return replayable(c, `/v1/bookings/${id}/cancel`, async () => {
        const body = c.req.valid('json') ?? {};
        const actor = c.get('actor');
        const booking = await ownBooking(c, id);
        const now = deps.now();

        const freeLeadMin =
          (await deps.store.settings.get<number>('booking.free_cancel_before_start_min')) ?? 30;
        const policy = cancellationPolicy({
          startAt: booking.startAt,
          now,
          status: booking.status,
          priceKobo: booking.priceKobo,
          serviceFeeKobo: booking.serviceFeeKobo,
          totalKobo: booking.totalKobo,
          actor: 'DRIVER',
          settings: { freeCancellationLeadMin: freeLeadMin },
        });

        if (!policy.cancellable) {
          throw new ApiError('BOOKING_NOT_CANCELLABLE', 'This booking cannot be cancelled');
        }

        let cancelled: Awaited<ReturnType<typeof deps.store.bookings.cancel>>;
        try {
          cancelled = await deps.store.bookings.cancel(
            booking.id,
            'DRIVER',
            actor.userId,
            body.reason ?? 'DRIVER_CANCEL',
            policy.refundKobo > 0
              ? {
                  amountKobo: policy.refundKobo,
                  reason: policy.reason,
                  refundPriceKobo: policy.refundPriceKobo,
                  refundServiceFeeKobo: policy.refundServiceFeeKobo,
                }
              : null,
            now,
          );
        } catch (err) {
          if (err instanceof BookingHoldError) throw new ApiError(err.code);
          throw err;
        }

        // One provider refund per charge, against that charge (gap review P-8). A
        // failure here is retried by the retry-refunds job; it never blocks the cancel.
        for (const r of cancelled.refunds) {
          try {
            const sent = await deps.payments.refund({
              reference: r.paymentId,
              amountKobo: r.amountKobo,
            });
            await deps.store.payments.refundRequested(r.id, sent.refundId);
          } catch (err) {
            deps.logger.error(
              { err, bookingId: booking.id, refundId: r.id },
              'cancellation refund request failed',
            );
          }
        }

        const lot = await lotOf(booking.lotId);
        await deps.notifications.notify({
          key: 'booking.cancelled',
          driverId: booking.driverId,
          bookingId: booking.id,
          bookingCode: booking.code,
          lotName: lot.name,
          refundKobo: policy.refundKobo,
        });
        const [view] = await viewsFor([cancelled.booking]);
        return c.json(
          {
            booking: toBooking(cancelled.booking, lot, view),
            refundKobo: policy.refundKobo,
            isFreeCancellation: policy.isFreeCancellation,
          },
          200,
        );
      });
    },
  );

  // FR-BOOK-008: the overstay blocking new bookings, so the apps can show it with a pay button.
  app.openapi(
    createRoute({
      method: 'get',
      path: '/me/unpaid-overstay',
      tags: ['bookings'],
      ...secured,
      responses: { 200: { description: 'Unpaid overstay, if any', ...json(UnpaidOverstaySchema) } },
    }),
    async (c) => {
      const actor = c.get('actor');
      authorize(c, deps.logger, 'booking:read:own', { ownerUserId: actor.userId });
      const unpaid = await deps.store.attend.unpaidOverstay(actor.userId);
      if (!unpaid) return c.json({ unpaid: null }, 200);
      const lot = await lotOf(unpaid.lotId);
      return c.json(
        {
          unpaid: {
            bookingId: unpaid.bookingId,
            bookingCode: unpaid.bookingCode,
            lotName: lot.name,
            amountKobo: unpaid.amountKobo,
          },
        },
        200,
      );
    },
  );

  // FR-BOOK-008: pay overstay charges.
  app.openapi(
    createRoute({
      method: 'post',
      path: '/bookings/{id}/overstay/pay',
      tags: ['bookings'],
      ...secured,
      request: {
        params: z.object({ id: z.uuid() }),
        headers: z.object({ 'idempotency-key': z.string().optional() }),
        body: { ...json(OverstayPayRequestSchema), required: false },
      },
      responses: {
        200: { description: 'Overstay checkout initiated', ...json(OverstayPayResponseSchema) },
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      return replayable(c, `/v1/bookings/${id}/overstay/pay`, async () => {
        const body = c.req.valid('json') ?? {};
        const actor = c.get('actor');
        const booking = await ownBooking(c, id);
        const now = deps.now();

        const session = await deps.store.attend.sessionByBooking(booking.id);
        const owed = session?.overstayStatus === 'DUE' || session?.overstayStatus === 'UNPAID';
        if (!session || !owed || session.overstayAmountKobo <= 0) {
          throw new ApiError('OVERSTAY_NOT_DUE', 'No overstay payment is due for this booking');
        }

        // A booking originally sponsored by an employer keeps that promise for an overstay too:
        // the charge is added to the company's bill, never the driver's card — unless that
        // employer is now suspended, over its credit limit, or has an overdue invoice, in which
        // case this overstay falls back to the driver-paid flow below instead.
        const existingAttribution = await deps.store.corporate.findBookingAttribution(booking.id);
        const overstayEligibility = existingAttribution
          ? await deps.store.corporate.getBillingEligibility(
              existingAttribution.corporateId,
              session.overstayAmountKobo,
              now,
            )
          : null;
        let employerBillingDeclined: EmployerBillingDeclined | null = null;
        if (existingAttribution && !overstayEligibility?.eligible) {
          employerBillingDeclined = overstayEligibility?.reason
            ? { reason: overstayEligibility.reason }
            : null;
          deps.logger.info(
            {
              event: 'booking.corporate_overstay_declined',
              bookingId: booking.id,
              corporateId: existingAttribution.corporateId,
              reason: overstayEligibility?.reason,
            },
            'corporate billing unavailable for this overstay; falling back to driver-paid checkout',
          );
        }
        const attribution =
          existingAttribution && overstayEligibility?.eligible
            ? await deps.store.corporate.chargeOverstayToEmployer(
                booking.id,
                session.overstayAmountKobo,
              )
            : null;
        if (attribution) {
          const corpLot = await lotOf(booking.lotId);
          const corpPayout = await deps.store.payoutAccounts.find(corpLot.operatorId);
          const corpSubaccountCode =
            corpPayout?.status === 'ACTIVE' ? corpPayout.providerSubaccountCode : null;
          const corpCommissionKobo = mulDivRoundHalfUp(
            session.overstayAmountKobo,
            booking.commissionBps,
            10_000,
          );
          const paymentId = uuidv7();
          await deps.store.payments.create(
            {
              id: paymentId,
              payerUserId: actor.userId,
              bookingId: booking.id,
              kind: 'OVERSTAY',
              provider: deps.payments.name === 'paystack' ? 'PAYSTACK' : 'FAKE',
              amountKobo: session.overstayAmountKobo,
              platformAmountKobo: corpCommissionKobo,
              operatorAmountKobo: session.overstayAmountKobo - corpCommissionKobo,
              operatorId: corpLot.operatorId,
              subaccountCode: corpSubaccountCode,
            },
            now,
          );
          const settled = await settleCorporateBooking(deps, paymentId, session.overstayAmountKobo);
          await audit(c, deps, {
            action: 'corporate.overstay_billed',
            entityType: 'corporate_account',
            entityId: attribution.corporateId,
            after: { bookingId: booking.id, overstayAmountKobo: session.overstayAmountKobo },
          });
          return c.json(
            {
              payment: toCheckout(settled.payment, booking),
              overstayMinutes: session.overstayMinutes,
              amountKobo: session.overstayAmountKobo,
              employerBillingDeclined: null,
            },
            200,
          );
        }

        // One open checkout per overstay: a second tap or tab gets the same one (gap review P-7).
        const openCheckout = async () =>
          (await deps.store.payments.listForBooking(booking.id)).find(
            (p) =>
              p.kind === 'OVERSTAY' &&
              p.status === 'PENDING' &&
              p.authorizationUrl !== null &&
              p.amountKobo === session.overstayAmountKobo,
          );
        const reply = (payment: PaymentRow) =>
          c.json(
            {
              payment: toCheckout(payment, booking),
              overstayMinutes: session.overstayMinutes,
              amountKobo: session.overstayAmountKobo,
              employerBillingDeclined,
            },
            200,
          );
        const open = await openCheckout();
        if (open) return reply(open);

        const lot = await lotOf(booking.lotId);
        const payout = await deps.store.payoutAccounts.find(lot.operatorId);
        const subaccountCode = payout?.status === 'ACTIVE' ? payout.providerSubaccountCode : null;
        if (!subaccountCode && deps.config.appEnv === 'prod') {
          throw new ApiError('LOT_NOT_BOOKABLE', 'This lot cannot take payments yet');
        }

        let callbackUrl: string | null = null;
        if (body.returnTo) {
          if (!deps.config.corsOrigins.includes(new URL(body.returnTo).origin)) {
            throw new ApiError('VALIDATION_FAILED', 'returnTo must be a Parkly site');
          }
          callbackUrl = body.returnTo;
        }

        const commissionKobo = mulDivRoundHalfUp(
          session.overstayAmountKobo,
          booking.commissionBps,
          10_000,
        );
        const operatorAmountKobo = session.overstayAmountKobo - commissionKobo;

        const paymentId = uuidv7();
        await deps.store.payments.create(
          {
            id: paymentId,
            payerUserId: actor.userId,
            bookingId: booking.id,
            kind: 'OVERSTAY',
            provider: deps.payments.name === 'paystack' ? 'PAYSTACK' : 'FAKE',
            amountKobo: session.overstayAmountKobo,
            platformAmountKobo: commissionKobo,
            operatorAmountKobo,
            operatorId: lot.operatorId,
            subaccountCode,
          },
          now,
        );

        let payment: PaymentRow;
        try {
          const checkout = await deps.payments.initialize({
            reference: paymentId,
            amountKobo: session.overstayAmountKobo,
            email: checkoutEmail(actor.userId),
            subaccountCode,
            platformShareKobo: commissionKobo,
            callbackUrl,
            metadata: { bookingCode: booking.code, bookingId: booking.id, kind: 'OVERSTAY' },
          });
          payment = await deps.store.payments.checkoutStarted(paymentId, checkout, now);
        } catch (err) {
          // Another tab opened a checkout at the same moment: hand back that one.
          const raced = await openCheckout();
          if (raced) return reply(raced);
          deps.logger.error({ err, bookingId: booking.id, paymentId }, 'overstay checkout failed');
          throw new ApiError('PAYMENT_PROVIDER_UNAVAILABLE');
        }

        return reply(payment);
      });
    },
  );

  return app;
}

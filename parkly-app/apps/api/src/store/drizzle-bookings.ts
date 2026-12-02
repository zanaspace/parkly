import type { Db } from '@parkly/db';
import { schema } from '@parkly/db';
import {
  accountType,
  addOnDecision,
  allocateRefund,
  cancellationRefundJournal,
  confirmDecision,
  extensionApplies,
  isBalanced,
  type JournalLine,
} from '@parkly/domain/booking';
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  lt,
  lte,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { addOnSettlePlan, settlePlan, type SettlePlan } from './settle-plan.js';
import {
  BookingCodeTakenError,
  BookingHoldError,
  type BookingExtensionRow,
  type BookingHoldCode,
  type BookingRow,
  type PaymentRow,
  RefundExceedsError,
  type RefundRow,
  type Store,
} from './types.js';

const {
  bookings,
  bookingExtensions,
  bookingStatusHistory,
  payments,
  refunds,
  webhookEvents,
  idempotencyKeys,
  ledgerAccounts,
  ledgerEntries,
  sessions,
} = schema;

export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

const HOLD_CODES = new Set<BookingHoldCode>([
  'BOOKING_SLOT_UNAVAILABLE',
  'BOOKING_OVERLAP_SAME_VEHICLE',
  'LOT_NOT_BOOKABLE',
  'BOOKING_WINDOW_INVALID',
  'BOOKING_NOT_EXTENDABLE',
  'BOOKING_NOT_CANCELLABLE',
  'EXTENSION_UNAVAILABLE',
]);
const LIVE = ['PENDING_PAYMENT', 'CONFIRMED', 'CHECKED_IN'] as const;

/** The Postgres error under Drizzle's wrapper. */
function pgError(err: unknown): { code?: string; message?: string; constraint_name?: string } {
  const e = err as { code?: string; cause?: unknown };
  return (e.code ? e : (e.cause ?? {})) as { code?: string; message?: string };
}

const bookingColumns = {
  id: bookings.id,
  code: bookings.code,
  driverId: bookings.driverId,
  vehicleId: bookings.vehicleId,
  plateNorm: bookings.plateNormSnapshot,
  lotId: bookings.lotId,
  product: bookings.product,
  bookingType: bookings.bookingType,
  startAt: bookings.startAt,
  endAt: bookings.endAt,
  status: bookings.status,
  holdExpiresAt: bookings.holdExpiresAt,
  holdStartedAt: bookings.holdStartedAt,
  holdingFeeKobo: bookings.holdingFeeKobo,
  priceKobo: bookings.priceKobo,
  serviceFeeKobo: bookings.serviceFeeKobo,
  totalKobo: bookings.totalKobo,
  commissionBps: bookings.commissionBps,
  ratePlanId: bookings.ratePlanId,
  pricingBreakdown: bookings.pricingBreakdown,
  source: bookings.source,
  createdAt: bookings.createdAt,
};

const paymentColumns = {
  id: payments.id,
  kind: payments.kind,
  bookingId: payments.bookingId,
  payerUserId: payments.payerUserId,
  provider: payments.provider,
  status: payments.status,
  amountKobo: payments.amountKobo,
  platformAmountKobo: payments.platformAmountKobo,
  operatorAmountKobo: payments.operatorAmountKobo,
  operatorId: payments.operatorId,
  subaccountCode: payments.subaccountCode,
  authorizationUrl: payments.authorizationUrl,
  paidAt: payments.paidAt,
  failureCode: payments.failureCode,
  channel: payments.channel,
  cardLast4: payments.cardLast4,
  cardBrand: payments.cardBrand,
  feesKobo: payments.feesKobo,
  createdAt: payments.createdAt,
};

const extensionColumns = {
  id: bookingExtensions.id,
  bookingId: bookingExtensions.bookingId,
  kind: bookingExtensions.kind,
  startAt: bookingExtensions.startAt,
  newEndAt: bookingExtensions.newEndAt,
  addedMinutes: bookingExtensions.addedMinutes,
  priceKobo: bookingExtensions.priceKobo,
  platformAmountKobo: bookingExtensions.platformAmountKobo,
  operatorAmountKobo: bookingExtensions.operatorAmountKobo,
  paymentId: bookingExtensions.paymentId,
  status: bookingExtensions.status,
  createdAt: bookingExtensions.createdAt,
};

// The bookings CHECK limits product to HOURLY/DAILY; the column type is the shared enum.
const asBooking = (r: Omit<BookingRow, 'product'> & { product: string }): BookingRow =>
  r as BookingRow;
const asPayment = (r: Omit<PaymentRow, 'provider'> & { provider: string }): PaymentRow =>
  r as PaymentRow;

/** Account id for a code, creating OPERATOR_PAYABLE:<id> accounts on first use. */
export async function accountIds(tx: Tx, codes: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(codes)];
  await tx
    .insert(ledgerAccounts)
    .values(
      unique.map((code) => ({
        id: uuidv7(),
        code,
        type: accountType(code),
        operatorId: code.startsWith('OPERATOR_PAYABLE:') ? code.slice(17) : null,
      })),
    )
    .onConflictDoNothing({ target: ledgerAccounts.code });
  const rows = await tx
    .select({ id: ledgerAccounts.id, code: ledgerAccounts.code })
    .from(ledgerAccounts)
    .where(inArray(ledgerAccounts.code, unique));
  return new Map(rows.map((r) => [r.code, r.id]));
}

/** Posts one journal, dated `at` so reports put it on the day it happened. */
async function postJournal(tx: Tx, lines: JournalLine[], paymentId: string, at: Date) {
  if (!isBalanced(lines)) throw new Error('ledger journal is unbalanced');
  const ids = await accountIds(
    tx,
    lines.map((l) => l.account),
  );
  const journalId = uuidv7();
  await tx.insert(ledgerEntries).values(
    lines.map((l) => ({
      id: uuidv7(),
      journalId,
      accountId: ids.get(l.account) ?? '',
      direction: l.direction,
      amountKobo: l.amountKobo,
      paymentId,
      createdAt: at,
    })),
  );
}

/**
 * Locks what an extension or overstay payment pays for and says whether it can
 * still be applied: the extension is pending, the booking is live and still ends
 * where the extension starts; or the overstay is still due. The booking row is
 * already locked by the caller.
 */
const noop = async () => {};

async function lockAddOn(tx: Tx, payment: PaymentRow, booking: BookingRow) {
  if (payment.kind === 'EXTENSION') {
    const [ext] = await tx
      .select(extensionColumns)
      .from(bookingExtensions)
      .where(eq(bookingExtensions.paymentId, payment.id))
      .for('update');
    if (!ext || ext.status !== 'PENDING_PAYMENT') return { applicable: false, apply: noop };
    return {
      // Extension meets the end, early start meets the start (ADR 0023).
      applicable: extensionApplies(ext, booking),
      apply: async () => {
        await tx.execute(
          sql`select public.fn_confirm_extension(${ext.id}::uuid, ${payment.id}::uuid)`,
        );
      },
    };
  }
  const [session] = await tx
    .select({ overstayStatus: sessions.overstayStatus })
    .from(sessions)
    .where(eq(sessions.bookingId, booking.id))
    .for('update');
  return {
    // Also payable once the overstay-unpaid cron has aged it to UNPAID (migration
    // 20261030190000): that status only blocks new bookings, it never means "can't
    // be settled anymore" — a successful charge here must still mark it paid.
    applicable: session?.overstayStatus === 'DUE' || session?.overstayStatus === 'UNPAID',
    apply: async () => {
      await tx.execute(sql`select public.fn_mark_overstay_paid(${booking.id}::uuid)`);
    },
  };
}

async function applyPlan(
  tx: Tx,
  plan: SettlePlan,
  booking: BookingRow,
  paymentId: string,
  at: Date,
) {
  if (plan.slots === 'convert') await tx.execute(sql`select public.fn_convert_hold(${booking.id})`);
  if (plan.slots === 'release')
    await tx.execute(sql`select public.fn_release_slots(${booking.id}, 'held')`);
  if (plan.booking) {
    let holdExpiresAt: Date | null = null;
    let holdStartedAt: Date | undefined;
    if (plan.booking.to === 'CONFIRMED' && booking.bookingType === 'PARK_NOW') {
      holdStartedAt = at;
      const [lot] = await tx
        .select({ maxHoldMinutes: schema.lots.maxHoldMinutes })
        .from(schema.lots)
        .where(eq(schema.lots.id, booking.lotId));
      holdExpiresAt = new Date(at.getTime() + (lot?.maxHoldMinutes ?? 180) * 60_000);
    }
    await tx
      .update(bookings)
      .set({
        status: plan.booking.to,
        holdExpiresAt,
        ...(holdStartedAt ? { holdStartedAt } : {}),
        version: sql`${bookings.version} + 1`,
        updatedAt: at,
      })
      .where(eq(bookings.id, booking.id));
    await tx.insert(bookingStatusHistory).values({
      id: uuidv7(),
      bookingId: booking.id,
      fromStatus: plan.booking.from,
      toStatus: plan.booking.to,
      actorType: 'SYSTEM',
      reason: plan.booking.reason,
      createdAt: at,
    });
  }
  if (plan.payment)
    await tx
      .update(payments)
      .set({ ...plan.payment, version: sql`${payments.version} + 1`, updatedAt: at })
      .where(eq(payments.id, paymentId));
  for (const lines of plan.journals) await postJournal(tx, lines, paymentId, at);
  if (!plan.refund) return null;
  const refundId = uuidv7();
  await tx.insert(refunds).values({
    id: refundId,
    paymentId,
    amountKobo: plan.refund.amountKobo,
    reason: plan.refund.reason,
    createdAt: at,
  });
  return { id: refundId, amountKobo: plan.refund.amountKobo };
}

/**
 * Refunds a booking's booking and extension charges, newest first, with one
 * reversal journal against the latest charge (cancellation, FR-ADM-003). The
 * charges are locked first, so two refunds can't both take the same money.
 */
async function insertRefunds(
  tx: Tx,
  bookingId: string,
  refund: {
    amountKobo: number;
    reason: RefundRow['reason'];
    refundPriceKobo: number;
    refundServiceFeeKobo: number;
    note: string | null;
    approvedBy: string | null;
  },
  actorId: string,
  at: Date,
): Promise<{ id: string; paymentId: string; amountKobo: number }[]> {
  const paid = await tx
    .select(paymentColumns)
    .from(payments)
    .where(
      and(
        eq(payments.bookingId, bookingId),
        inArray(payments.kind, ['BOOKING', 'EXTENSION']),
        inArray(payments.status, ['SUCCEEDED', 'PARTIALLY_REFUNDED']),
      ),
    )
    .orderBy(desc(payments.createdAt))
    .for('update');
  const payment = paid[0];
  if (!payment) throw new RefundExceedsError(`no successful payment for booking ${bookingId}`);
  const already = await tx
    .select({ paymentId: refunds.paymentId, amountKobo: refunds.amountKobo })
    .from(refunds)
    .where(
      and(
        inArray(
          refunds.paymentId,
          paid.map((p) => p.id),
        ),
        notInArray(refunds.status, ['FAILED']),
      ),
    );
  const split = allocateRefund(
    refund.amountKobo,
    paid.map((p) => ({
      id: p.id,
      amountKobo: p.amountKobo,
      refundedKobo: already
        .filter((r) => r.paymentId === p.id)
        .reduce((n, r) => n + r.amountKobo, 0),
    })),
  );
  if (!split) throw new RefundExceedsError(`refund exceeds what booking ${bookingId} paid`);

  const [b] = await tx.select(bookingColumns).from(bookings).where(eq(bookings.id, bookingId));
  if (!b) throw new Error(`booking ${bookingId} not found`);

  const created: { id: string; paymentId: string; amountKobo: number }[] = [];
  for (const part of split) {
    const id = uuidv7();
    await tx.insert(refunds).values({
      id,
      paymentId: part.paymentId,
      amountKobo: part.amountKobo,
      reason: refund.reason,
      status: 'PENDING',
      requestedBy: actorId,
      approvedBy: refund.approvedBy,
      note: refund.note,
      createdAt: at,
      updatedAt: at,
    });
    created.push({ id, ...part });
  }

  const lines = cancellationRefundJournal({
    payment: {
      provider: payment.provider,
      operatorId: payment.operatorId,
      priceKobo: b.priceKobo,
      serviceFeeKobo: b.serviceFeeKobo,
      commissionBps: b.commissionBps,
    },
    refundPriceKobo: refund.refundPriceKobo,
    refundServiceFeeKobo: refund.refundServiceFeeKobo,
  });
  if (lines.length > 0) await postJournal(tx, lines, payment.id, at);
  return created;
}

/** Sprint 4 parts of DrizzleStore: bookings, payments, webhooks, idempotency keys. */
export function drizzleBookings(
  db: Db,
): Pick<Store, 'bookings' | 'payments' | 'webhooks' | 'idempotency'> {
  return {
    bookings: {
      async hold(input, payment, at) {
        try {
          return await db.transaction(async (tx) => {
            await tx.execute(sql`
              select public.fn_hold_booking(
                ${input.id}, ${input.code}, ${input.driverId}, ${input.vehicleId},
                ${input.plateNorm}, ${input.lotId}, ${input.product}::public.product,
                ${input.startAt.toISOString()}::timestamptz, ${input.endAt.toISOString()}::timestamptz,
                ${input.holdExpiresAt.toISOString()}::timestamptz, ${input.priceKobo},
                ${input.serviceFeeKobo}, ${input.commissionBps}, ${input.ratePlanId},
                ${JSON.stringify(input.pricingBreakdown)}::jsonb, ${input.source}::public.booking_source
              )`);
            await tx.insert(payments).values({
              ...payment,
              kind: 'BOOKING',
              bookingId: input.id,
              providerReference: payment.id,
              createdAt: at,
              updatedAt: at,
            });
            if (input.bookingType === 'PARK_NOW') {
              await tx
                .update(bookings)
                .set({ bookingType: 'PARK_NOW' })
                .where(eq(bookings.id, input.id));
            }
            const [booking] = await tx
              .select(bookingColumns)
              .from(bookings)
              .where(eq(bookings.id, input.id));
            const [row] = await tx
              .select(paymentColumns)
              .from(payments)
              .where(eq(payments.id, payment.id));
            if (!booking || !row) throw new Error('booking hold not saved');
            return { booking: asBooking(booking), payment: asPayment(row) };
          });
        } catch (err) {
          const pg = pgError(err);
          if (pg.message && HOLD_CODES.has(pg.message as BookingHoldCode))
            throw new BookingHoldError(pg.message as BookingHoldCode);
          if (pg.code === '23505' && pg.constraint_name === 'bookings_code_key')
            throw new BookingCodeTakenError();
          throw err;
        }
      },

      async find(id) {
        const [row] = await db.select(bookingColumns).from(bookings).where(eq(bookings.id, id));
        return row ? asBooking(row) : null;
      },

      async findByCode(code) {
        const [row] = await db.select(bookingColumns).from(bookings).where(eq(bookings.code, code));
        return row ? asBooking(row) : null;
      },

      async listRecent(limit = 50) {
        const rows = await db
          .select(bookingColumns)
          .from(bookings)
          .orderBy(desc(bookings.createdAt))
          .limit(limit);
        return rows.map(asBooking);
      },

      async listForDriver(driverId, which, now, limit) {
        const upcoming = and(inArray(bookings.status, [...LIVE]), gt(bookings.endAt, now));
        const past = or(notInArray(bookings.status, [...LIVE]), lte(bookings.endAt, now));
        const rows = await db
          .select(bookingColumns)
          .from(bookings)
          .where(and(eq(bookings.driverId, driverId), which === 'upcoming' ? upcoming : past))
          .orderBy(which === 'upcoming' ? asc(bookings.startAt) : desc(bookings.startAt))
          .limit(limit);
        return rows.map(asBooking);
      },

      async listUpcomingForLot(lotId, now) {
        const rows = await db
          .select(bookingColumns)
          .from(bookings)
          .where(
            and(
              eq(bookings.lotId, lotId),
              inArray(bookings.status, [...LIVE, 'PENDING_PAYMENT']),
              gt(bookings.endAt, now),
            ),
          )
          .orderBy(asc(bookings.startAt));
        return rows.map(asBooking);
      },

      async activeHoldsCount(lotId, now) {
        const [r] = await db
          .select({ count: sql<number>`count(*)::int` })
          .from(bookings)
          .where(
            and(
              eq(bookings.lotId, lotId),
              eq(bookings.bookingType, 'PARK_NOW'),
              inArray(bookings.status, ['PENDING_PAYMENT', 'CONFIRMED']),
              or(isNull(bookings.holdExpiresAt), gt(bookings.holdExpiresAt, now)),
            ),
          );
        return r?.count ?? 0;
      },

      async releaseHold(id, reason, at) {
        await db.transaction(async (tx) => {
          const [b] = await tx
            .select(bookingColumns)
            .from(bookings)
            .where(eq(bookings.id, id))
            .for('update');
          if (!b || b.status !== 'PENDING_PAYMENT') return;
          await applyPlan(
            tx,
            {
              payment: null,
              booking: { from: 'PENDING_PAYMENT', to: 'EXPIRED', reason },
              slots: 'release',
              journals: [],
              refund: null,
            },
            asBooking(b),
            '',
            at,
          );
          await tx
            .update(payments)
            .set({ status: 'FAILED', failureCode: reason.slice(0, 64), updatedAt: at })
            .where(and(eq(payments.bookingId, id), eq(payments.status, 'INITIATED')));
        });
      },

      async holdExtension(ext, payment, at) {
        try {
          return await db.transaction(async (tx) => {
            await tx.execute(sql`select public.fn_hold_extension(
              ${ext.id}::uuid, ${ext.bookingId}::uuid, ${ext.newEndAt.toISOString()}::timestamptz,
              ${ext.priceKobo}, ${ext.platformAmountKobo}, ${ext.operatorAmountKobo},
              ${ext.holdExpiresAt.toISOString()}::timestamptz
            )`);

            let paymentRow: PaymentRow | null = null;
            if (payment) {
              await tx.insert(payments).values({
                ...payment,
                kind: 'EXTENSION',
                bookingId: ext.bookingId,
                providerReference: payment.id,
                createdAt: at,
                updatedAt: at,
              });
              await tx
                .update(bookingExtensions)
                .set({ paymentId: payment.id })
                .where(eq(bookingExtensions.id, ext.id));
              const [row] = await tx
                .select(paymentColumns)
                .from(payments)
                .where(eq(payments.id, payment.id));
              if (row) paymentRow = asPayment(row);
            }

            const [extension] = await tx
              .select(extensionColumns)
              .from(bookingExtensions)
              .where(eq(bookingExtensions.id, ext.id));
            if (!extension) throw new Error('extension hold not saved');
            return { extension: extension as BookingExtensionRow, payment: paymentRow };
          });
        } catch (err) {
          const pg = pgError(err);
          if (pg.message && HOLD_CODES.has(pg.message as BookingHoldCode)) {
            throw new BookingHoldError(pg.message as BookingHoldCode);
          }
          throw err;
        }
      },

      async holdEarlyStart(ext, payment, at) {
        try {
          return await db.transaction(async (tx) => {
            await tx.execute(sql`select public.fn_hold_early_start(
              ${ext.id}::uuid, ${ext.bookingId}::uuid, ${ext.newStartAt.toISOString()}::timestamptz,
              ${ext.priceKobo}, ${ext.platformAmountKobo}, ${ext.operatorAmountKobo},
              ${ext.holdExpiresAt.toISOString()}::timestamptz
            )`);

            let paymentRow: PaymentRow | null = null;
            if (payment) {
              await tx.insert(payments).values({
                ...payment,
                kind: 'EXTENSION',
                bookingId: ext.bookingId,
                providerReference: payment.id,
                createdAt: at,
                updatedAt: at,
              });
              await tx
                .update(bookingExtensions)
                .set({ paymentId: payment.id })
                .where(eq(bookingExtensions.id, ext.id));
              const [row] = await tx
                .select(paymentColumns)
                .from(payments)
                .where(eq(payments.id, payment.id));
              if (row) paymentRow = asPayment(row);
            }

            const [extension] = await tx
              .select(extensionColumns)
              .from(bookingExtensions)
              .where(eq(bookingExtensions.id, ext.id));
            if (!extension) throw new Error('extension hold not saved');
            return { extension: extension as BookingExtensionRow, payment: paymentRow };
          });
        } catch (err) {
          const pg = pgError(err);
          if (pg.message && HOLD_CODES.has(pg.message as BookingHoldCode)) {
            throw new BookingHoldError(pg.message as BookingHoldCode);
          }
          throw err;
        }
      },

      async releaseExtension(id, status) {
        const [r] = await db.execute<{ ok: boolean }>(
          sql`select public.fn_release_extension(${id}::uuid, ${status}::public.booking_status) as ok`,
        );
        return r?.ok ?? false;
      },

      async confirmExtension(extensionId, paymentId, _at) {
        try {
          return await db.transaction(async (tx) => {
            await tx.execute(sql`select public.fn_confirm_extension(
              ${extensionId}::uuid, ${paymentId ? sql`${paymentId}::uuid` : sql`null`}
            )`);
            const [ext] = await tx
              .select(extensionColumns)
              .from(bookingExtensions)
              .where(eq(bookingExtensions.id, extensionId));
            if (!ext) throw new Error(`extension ${extensionId} not found`);
            const [b] = await tx
              .select(bookingColumns)
              .from(bookings)
              .where(eq(bookings.id, ext.bookingId));
            if (!b) throw new Error(`booking ${ext.bookingId} not found`);
            return asBooking(b);
          });
        } catch (err) {
          const pg = pgError(err);
          if (pg.message && HOLD_CODES.has(pg.message as BookingHoldCode)) {
            throw new BookingHoldError(pg.message as BookingHoldCode);
          }
          throw err;
        }
      },

      async findExtension(id) {
        const [row] = await db
          .select(extensionColumns)
          .from(bookingExtensions)
          .where(eq(bookingExtensions.id, id));
        return (row as BookingExtensionRow) ?? null;
      },

      async cancel(bookingId, actor, actorId, reason, refund, at) {
        try {
          return await db.transaction(async (tx) => {
            await tx.execute(sql`select public.fn_cancel_booking(
              ${bookingId}::uuid, ${actor}::public.booking_actor, ${actorId}::uuid, ${reason}
            )`);

            const created =
              refund && refund.amountKobo > 0
                ? await insertRefunds(
                    tx,
                    bookingId,
                    { ...refund, note: null, approvedBy: null },
                    actorId,
                    at,
                  )
                : [];

            const [b] = await tx
              .select(bookingColumns)
              .from(bookings)
              .where(eq(bookings.id, bookingId));
            if (!b) throw new Error(`booking ${bookingId} not found`);
            return { booking: asBooking(b), refunds: created };
          });
        } catch (err) {
          const pg = pgError(err);
          if (pg.message && HOLD_CODES.has(pg.message as BookingHoldCode)) {
            throw new BookingHoldError(pg.message as BookingHoldCode);
          }
          throw err;
        }
      },
    },

    payments: {
      async find(id) {
        const [row] = await db.select(paymentColumns).from(payments).where(eq(payments.id, id));
        return row ? asPayment(row) : null;
      },

      async latestForBooking(bookingId) {
        const [row] = await db
          .select(paymentColumns)
          .from(payments)
          .where(eq(payments.bookingId, bookingId))
          .orderBy(desc(payments.createdAt))
          .limit(1);
        return row ? asPayment(row) : null;
      },

      async listForBooking(bookingId) {
        const rows = await db
          .select(paymentColumns)
          .from(payments)
          .where(eq(payments.bookingId, bookingId))
          .orderBy(asc(payments.createdAt));
        return rows.map(asPayment);
      },

      async refundsForBooking(bookingId) {
        const rows = await db
          .select()
          .from(refunds)
          .innerJoin(payments, eq(refunds.paymentId, payments.id))
          .where(eq(payments.bookingId, bookingId))
          .orderBy(asc(refunds.createdAt));
        return rows.map(({ refunds: r }) => ({
          id: r.id,
          paymentId: r.paymentId,
          amountKobo: r.amountKobo,
          reason: r.reason,
          status: r.status,
          providerRefundId: r.providerRefundId,
          requestedBy: r.requestedBy,
          approvedBy: r.approvedBy,
          note: r.note,
          createdAt: r.createdAt,
        }));
      },

      async create(payment, at) {
        await db.insert(payments).values({
          ...payment,
          providerReference: payment.id,
          createdAt: at,
          updatedAt: at,
        });
        const [row] = await db
          .select(paymentColumns)
          .from(payments)
          .where(eq(payments.id, payment.id));
        if (!row) throw new Error('payment not created');
        return asPayment(row);
      },

      async checkoutStarted(id, checkout, at) {
        await db
          .update(payments)
          .set({
            status: 'PENDING',
            authorizationUrl: checkout.authorizationUrl,
            providerAccessCode: checkout.accessCode,
            updatedAt: at,
          })
          .where(and(eq(payments.id, id), eq(payments.status, 'INITIATED')));
        const [row] = await db.select(paymentColumns).from(payments).where(eq(payments.id, id));
        if (!row) throw new Error(`payment ${id} not found`);
        return asPayment(row);
      },

      async settle(id, charge, at) {
        return db.transaction(async (tx) => {
          const [p] = await tx
            .select(paymentColumns)
            .from(payments)
            .where(eq(payments.id, id))
            .for('update');
          if (!p?.bookingId) throw new Error(`payment ${id} has no booking`);
          const [b] = await tx
            .select(bookingColumns)
            .from(bookings)
            .where(eq(bookings.id, p.bookingId))
            .for('update');
          if (!b) throw new Error(`payment ${id} has no booking`);
          const booking = asBooking(b);
          const payment = asPayment(p);

          if (payment.kind === 'EXTENSION' || payment.kind === 'OVERSTAY') {
            const addOn = await lockAddOn(tx, payment, booking);
            const decision = addOnDecision({
              payment: { status: payment.status, amountKobo: payment.amountKobo },
              verify: charge,
              applicable: addOn.applicable,
            });
            const plan = addOnSettlePlan(decision, charge, booking, payment);
            if (plan.applyAddOn) await addOn.apply();
            const refund = await applyPlan(tx, plan, booking, payment.id, at);
            const [after] = await tx
              .select(bookingColumns)
              .from(bookings)
              .where(eq(bookings.id, booking.id));
            const [paid] = await tx
              .select(paymentColumns)
              .from(payments)
              .where(eq(payments.id, id));
            if (!after || !paid) throw new Error('settlement rows vanished');
            return { decision, booking: asBooking(after), payment: asPayment(paid), refund };
          }

          let decision = confirmDecision({
            payment: { status: payment.status, amountKobo: payment.amountKobo },
            verify: charge,
            bookingStatus: booking.status,
            capacityAvailable: true,
          });
          if (decision === 'REACQUIRE_AND_CONFIRM') {
            const [r] = await tx.execute<{ ok: boolean }>(
              sql`select public.fn_reacquire_booking(${booking.id}) as ok`,
            );
            if (!r?.ok) decision = 'REFUND_HOLD_EXPIRED';
          }
          const refund = await applyPlan(
            tx,
            settlePlan(decision, charge, booking, payment),
            booking,
            payment.id,
            at,
          );
          const [after] = await tx
            .select(bookingColumns)
            .from(bookings)
            .where(eq(bookings.id, booking.id));
          const [paid] = await tx.select(paymentColumns).from(payments).where(eq(payments.id, id));
          if (!after || !paid) throw new Error('settlement rows vanished');
          return { decision, booking: asBooking(after), payment: asPayment(paid), refund };
        });
      },

      async unsettled({ from, to, limit }) {
        const rows = await db
          .select({ id: payments.id })
          .from(payments)
          .where(
            and(
              eq(payments.status, 'PENDING'),
              gte(payments.createdAt, from),
              lt(payments.createdAt, to),
            ),
          )
          .orderBy(asc(payments.createdAt))
          .limit(limit);
        return rows.map((r) => r.id);
      },

      async forReconciliation({ provider, from, to }) {
        const rows = await db
          .select(paymentColumns)
          .from(payments)
          .where(
            and(
              eq(payments.provider, provider),
              // Created time, like Paystack's own date filter (review fix 3).
              gte(payments.createdAt, from),
              lt(payments.createdAt, to),
            ),
          )
          .orderBy(asc(payments.createdAt));
        return rows.map(asPayment);
      },

      async refundBooking(bookingId, refund, actorId, at) {
        return db.transaction((tx) => insertRefunds(tx, bookingId, refund, actorId, at));
      },

      async refundRequested(refundId, providerRefundId) {
        await db.update(refunds).set({ providerRefundId }).where(eq(refunds.id, refundId));
      },

      async refundsToRetry({ before, limit }) {
        return db
          .select({ id: refunds.id, paymentId: refunds.paymentId, amountKobo: refunds.amountKobo })
          .from(refunds)
          .where(
            and(
              eq(refunds.status, 'PENDING'),
              sql`${refunds.providerRefundId} is null`,
              lt(refunds.createdAt, before),
            ),
          )
          .orderBy(asc(refunds.createdAt))
          .limit(limit);
      },

      async refundOutcome({ providerRefundId, paymentId, status, at }) {
        return db.transaction(async (tx) => {
          const [p] = await tx
            .select(paymentColumns)
            .from(payments)
            .where(eq(payments.id, paymentId))
            .for('update');
          if (!p) return false;
          const rows = await tx
            .select({
              id: refunds.id,
              status: refunds.status,
              amountKobo: refunds.amountKobo,
              providerRefundId: refunds.providerRefundId,
            })
            .from(refunds)
            .where(eq(refunds.paymentId, paymentId))
            .orderBy(asc(refunds.createdAt));
          const match =
            rows.find((r) => providerRefundId && r.providerRefundId === providerRefundId) ??
            rows.find((r) => r.status === 'PENDING');
          if (!match || match.status !== 'PENDING') return Boolean(match);
          await tx.update(refunds).set({ status, updatedAt: at }).where(eq(refunds.id, match.id));
          if (status === 'SUCCEEDED') {
            const refunded = rows
              .filter((r) => r.status === 'SUCCEEDED' || r.id === match.id)
              .reduce((n, r) => n + r.amountKobo, 0);
            await tx
              .update(payments)
              .set({
                status: refunded >= p.amountKobo ? 'REFUNDED' : 'PARTIALLY_REFUNDED',
                version: sql`${payments.version} + 1`,
                updatedAt: at,
              })
              .where(eq(payments.id, paymentId));
          }
          return true;
        });
      },
    },

    webhooks: {
      async record(e) {
        const id = uuidv7();
        const inserted = await db
          .insert(webhookEvents)
          .values({
            id,
            provider: e.provider,
            dedupeKey: e.dedupeKey,
            eventType: e.eventType.slice(0, 64),
            reference: e.reference,
            payload: e.payload,
            receivedAt: e.at,
          })
          .onConflictDoNothing({ target: [webhookEvents.provider, webhookEvents.dedupeKey] })
          .returning({ id: webhookEvents.id });
        if (inserted.length > 0) return { id, duplicate: false };
        const [existing] = await db
          .select({ id: webhookEvents.id })
          .from(webhookEvents)
          .where(
            and(eq(webhookEvents.provider, e.provider), eq(webhookEvents.dedupeKey, e.dedupeKey)),
          );
        return { id: existing?.id ?? id, duplicate: true };
      },

      async finish(id, status, error, at) {
        await db
          .update(webhookEvents)
          .set({
            processingStatus: status,
            error,
            processedAt: at,
            attempts: sql`${webhookEvents.attempts} + 1`,
          })
          .where(eq(webhookEvents.id, id));
      },

      async retryable({ before, maxAttempts, limit }) {
        return db
          .select({ id: webhookEvents.id, reference: webhookEvents.reference })
          .from(webhookEvents)
          .where(
            and(
              eq(webhookEvents.eventType, 'charge.success'),
              inArray(webhookEvents.processingStatus, ['PENDING', 'FAILED']),
              lt(webhookEvents.attempts, maxAttempts),
              lt(webhookEvents.receivedAt, before),
            ),
          )
          .orderBy(asc(webhookEvents.receivedAt))
          .limit(limit);
      },
    },

    idempotency: {
      async begin(k) {
        const inserted = await db
          .insert(idempotencyKeys)
          .values({
            actorId: k.actorId,
            key: k.key,
            method: k.method,
            path: k.path,
            requestHash: k.requestHash,
            expiresAt: k.expiresAt,
          })
          .onConflictDoNothing({ target: [idempotencyKeys.actorId, idempotencyKeys.key] })
          .returning({ key: idempotencyKeys.key });
        if (inserted.length > 0) return { state: 'new' };
        const [row] = await db
          .select()
          .from(idempotencyKeys)
          .where(and(eq(idempotencyKeys.actorId, k.actorId), eq(idempotencyKeys.key, k.key)));
        if (!row) return { state: 'in_progress' };
        if (row.requestHash !== k.requestHash || row.method !== k.method || row.path !== k.path)
          return { state: 'mismatch' };
        if (row.status === 'IN_PROGRESS') return { state: 'in_progress' };
        return { state: 'replay', status: row.responseStatus ?? 200, body: row.responseBody };
      },

      async complete(actorId, key, status, body) {
        await db
          .update(idempotencyKeys)
          .set({ status: 'COMPLETED', responseStatus: status, responseBody: body })
          .where(and(eq(idempotencyKeys.actorId, actorId), eq(idempotencyKeys.key, key)));
      },

      async release(actorId, key) {
        await db
          .delete(idempotencyKeys)
          .where(
            and(
              eq(idempotencyKeys.actorId, actorId),
              eq(idempotencyKeys.key, key),
              eq(idempotencyKeys.status, 'IN_PROGRESS'),
            ),
          );
      },
    },
  };
}

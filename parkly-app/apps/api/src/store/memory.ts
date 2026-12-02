import type { RoleGrant } from '@parkly/domain/authz';
import { compareForQueue } from '@parkly/domain/incident';
import { randomUUID } from 'node:crypto';
import type { CorporateBookingItem, CorporateCostCenterSummary } from '@parkly/contracts';
import { pseudonymise } from '../lib/pseudonym.js';
import {
  DsrAlreadyOpenError,
  DuplicatePlateError,
  MemberExistsError,
  OperatorExistsError,
  SlugTakenError,
  StaleVersionError,
  VehicleInUseError,
  type AuditRow,
  type DataRequestRow,
  type CorporateAccountRow,
  type CorporateBillingSuspensionReason,
  type CorporateBookingRow,
  type CorporateBrandingRow,
  type CorporateCostCenterRow,
  type CorporateDomainRow,
  type CorporateFleetDriverRow,
  type CorporateMemberRow,
  type FileRow,
  type IncidentNoteRow,
  type IncidentRow,
  type KybDocumentRow,
  type LotPhotoRow,
  type LiveLotRow,
  type LotRow,
  type MemberRow,
  type OpeningHourRow,
  type PermitRow,
  type RatePlanRow,
  type SlotRow,
  type PayoutAccountRow,
  type OperatorRow,
  type ConsentType,
  type LotKeyRow,
  type BookingRow,
  type RefundRequestRow,
  type Store,
  type SupportBookingRow,
  type UserRow,
  type VehicleRow,
  type VerificationRow,
} from './types.js';
import { MemoryAttend } from './memory-attend.js';
import { MemoryBookings } from './memory-bookings.js';
import { MemoryNotifications } from './memory-notifications.js';
import { MemoryReceipts } from './memory-receipts.js';
import { MemorySettlements } from './memory-settlements.js';
import { MemoryReconciliation } from './memory-reconciliation.js';
import { MemoryReports } from './memory-reports.js';
import { MemoryPasses } from './memory-passes.js';

type Device = Parameters<Store['devices']['upsert']>[0] & { revokedAt: Date | null };
type Consent = { userId: string; type: ConsentType; version: string; granted: boolean; at: number };

const isOpenDsr = (r: { status: DataRequestRow['status'] }) =>
  r.status === 'OPEN' || r.status === 'IN_PROGRESS';

/** A brand-new corporate tenant defaults to a shorter cycle than legacy calendar-month billing. */
const NEW_TENANT_DEFAULT_CYCLE_DAYS = 14;

/** Mirrors `resolveBillingPeriod` in drizzle-corporate.ts (duplicated to keep this store DB-free). */
function resolveBillingPeriod(
  account: Pick<CorporateAccountRow, 'billingCycleDays' | 'billingAnchorAt'>,
  at: Date = new Date(),
): { periodKey: string; periodStart: Date; periodEnd: Date } {
  if (account.billingCycleDays <= 0) {
    return {
      periodKey: at.toISOString().slice(0, 7),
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

/** In-memory Store for route tests. Mirrors the DB constraints the API relies on. */
export class MemoryStore implements Store {
  readonly userRows = new Map<
    string,
    UserRow & {
      phoneHash?: Buffer | null;
      emailHash?: Buffer | null;
      phoneEnc?: string | null;
      emailEnc?: string | null;
    }
  >();
  readonly roleRows: (RoleGrant & { userId: string })[] = [];
  readonly consentRows: Consent[] = [];
  readonly vehicleRows: (VehicleRow & { deleted: boolean; seq: number })[] = [];
  readonly deviceRows: Device[] = [];
  readonly dsrRows: DataRequestRow[] = [];
  readonly erasureLogRows: { userId: string; dsrId: string | null; erasedAt: Date }[] = [];
  readonly auditRows: AuditRow[] = [];
  readonly revokedSessionUsers: string[] = [];
  readonly fileRows = new Map<string, FileRow>();
  readonly operatorRows = new Map<string, OperatorRow>();
  readonly kybDocRows: KybDocumentRow[] = [];
  readonly payoutRows = new Map<string, PayoutAccountRow>();
  readonly lotRows = new Map<string, LotRow>();
  readonly hourRows = new Map<string, OpeningHourRow[]>();
  readonly photoRows: LotPhotoRow[] = [];
  readonly permitRows: PermitRow[] = [];
  readonly corporateAccountRows = new Map<string, CorporateAccountRow>();
  readonly corporateBrandingRows = new Map<string, CorporateBrandingRow>();
  readonly corporateDomainRows = new Map<string, CorporateDomainRow>();
  readonly corporateFleetDriverRows = new Map<string, CorporateFleetDriverRow>();
  readonly corporateMemberRows = new Map<string, CorporateMemberRow>();
  readonly corporateCostCenterRows = new Map<string, CorporateCostCenterRow>();
  readonly corporateBookingRows = new Map<string, CorporateBookingRow>();
  readonly ratePlanRows: (RatePlanRow & { effectiveFrom?: Date })[] = [];
  readonly verificationRows: VerificationRow[] = [];
  readonly flagRows = new Map<string, boolean>();
  readonly flagUpdatedAt = new Map<string, Date>();
  readonly slotRows: SlotRow[] = [];
  readonly memberRows: (MemberRow & {
    inviteePhoneHash: Buffer | null;
    inviteeEmailHash: Buffer | null;
    inviteTokenHash: Buffer | null;
  })[] = [];
  readonly settingRows = new Map<string, unknown>([
    ['legal.terms_version', '2026-10-01'],
    ['legal.privacy_version', '2026-10-01'],
    ['legal.operator_agreement_version', '2026-10-01'],
    ['fees.commission_bps_default', 1200],
  ]);
  private seq = 0;
  /** Bookings, payments, webhooks and idempotency keys (Sprint 4). */
  readonly booking = new MemoryBookings(this.lotRows, this.slotRows);
  readonly bookings: Store['bookings'] = this.booking.bookings;
  readonly payments: Store['payments'] = this.booking.payments;
  readonly webhooks: Store['webhooks'] = this.booking.webhooks;
  readonly idempotency: Store['idempotency'] = this.booking.idempotency;
  readonly lotKeyRows: LotKeyRow[] = [];
  readonly lotKeys: Store['lotKeys'] = {
    active: async (lotId) => {
      const k = this.lotKeyRows.find((r) => r.lotId === lotId && r.status === 'ACTIVE');
      return k ? { ...k } : null;
    },
    createActive: async (row) => {
      const existing = this.lotKeyRows.find((r) => r.lotId === row.lotId && r.status === 'ACTIVE');
      if (existing) return { ...existing };
      const created = { ...row, status: 'ACTIVE' as const };
      this.lotKeyRows.push(created);
      return { ...created };
    },
    forManifest: (lotId) => this.attending.forManifest(lotId),
  };
  /** Attendant devices, manifest and sync (Sprint 5). */
  readonly attending = new MemoryAttend({
    bookings: this.booking,
    lotRows: this.lotRows,
    slotRows: this.slotRows,
    userRows: this.userRows,
    lotKeyRows: this.lotKeyRows,
  });
  readonly attend: Store['attend'] = this.attending.attend;
  /** Notification outbox (Sprint 6, ADR 0020). */
  readonly outbox = new MemoryNotifications({
    bookingRows: () => this.booking.bookingRows,
    lotRows: this.lotRows,
  });
  readonly notifications: Store['notifications'] = this.outbox.notifications;
  /** Stored receipts (Sprint 6, gap review L-5). */
  readonly receiptStore = new MemoryReceipts();
  readonly receipts: Store['receipts'] = this.receiptStore.receipts;
  /** Provider payouts (S7 task 3). */
  readonly settlementStore = new MemorySettlements();
  readonly settlements: Store['settlements'] = this.settlementStore.settlements;
  /** Reconciliation runs & items (S7 task 4). */
  readonly reconciliationStore = new MemoryReconciliation(() => this.booking.ledgerRows);
  readonly reconciliation: Store['reconciliation'] = this.reconciliationStore.reconciliation;
  /** Revenue and monthly reports (S7 task 5). */
  readonly reportsStore = new MemoryReports({
    bookings: this.booking,
    settlementStore: this.settlementStore,
    lotRows: this.lotRows,
    operatorRows: this.operatorRows,
    userRows: this.userRows,
    memberRows: this.memberRows,
    payoutRows: this.payoutRows,
  });
  readonly reports: Store['reports'] = this.reportsStore.reports;
  /** S9: Monthly passes, capacity blackouts, and Tier 2 KYC driver verifications. */
  readonly passStore = new MemoryPasses({
    userRows: this.userRows,
    lotRows: this.lotRows,
    slotRows: this.slotRows,
    bookings: this.booking,
  });
  readonly driverVerifications: Store['driverVerifications'] = this.passStore.driverVerifications;
  readonly lotBlocks: Store['lotBlocks'] = this.passStore.lotBlocks;
  readonly passes: Store['passes'] = this.passStore.passes;
  get driverVerificationRows() {
    return this.passStore.driverVerificationRows;
  }
  get passRows() {
    return this.passStore.passRows;
  }
  get waitlistRows() {
    return this.passStore.waitlistRows;
  }
  get blockRows() {
    return this.passStore.blockRows;
  }

  /** FR-ADM-003: mirrors drizzle-refund-requests. */
  readonly refundRequestRows: RefundRequestRow[] = [];
  readonly refundRequests: Store['refundRequests'] = {
    create: async (input, at) => {
      const row: RefundRequestRow = {
        id: randomUUID(),
        ...input,
        status: 'PENDING_APPROVAL',
        decidedBy: null,
        decidedAt: null,
        decisionNote: null,
        createdAt: at,
      };
      this.refundRequestRows.push(row);
      return { ...row };
    },
    find: async (id) => {
      const r = this.refundRequestRows.find((x) => x.id === id);
      return r ? { ...r } : null;
    },
    list: async ({ status, bookingId, limit }) =>
      this.refundRequestRows
        .filter(
          (r) => (!status || r.status === status) && (!bookingId || r.bookingId === bookingId),
        )
        .sort((x, y) => y.createdAt.getTime() - x.createdAt.getTime())
        .slice(0, limit)
        .map((r) => ({ ...r })),
    decide: async (id, { status, decidedBy, note }, at) => {
      const r = this.refundRequestRows.find((x) => x.id === id);
      if (!r || r.status !== 'PENDING_APPROVAL') return null;
      // As the database check: the approver is never the person who asked.
      if (decidedBy === r.requestedBy) throw new Error('refund_requests_four_eyes_check');
      Object.assign(r, { status, decidedBy, decidedAt: at, decisionNote: note });
      return { ...r };
    },
    fail: async (id) => {
      const r = this.refundRequestRows.find((x) => x.id === id);
      if (r?.status === 'APPROVED') r.status = 'FAILED';
    },
  };

  /** FR-INC-001, FR-INC-004: mirrors drizzle-incidents. */
  readonly incidentRows: IncidentRow[] = [];
  readonly incidentNoteRows: IncidentNoteRow[] = [];
  readonly incidents: Store['incidents'] = {
    create: async (input, at) => {
      const row: IncidentRow = {
        id: randomUUID(),
        ...input,
        lotName: this.lotRows.get(input.lotId)?.name ?? 'Car park',
        bookingCode: this.booking.bookingRows.find((b) => b.id === input.bookingId)?.code ?? null,
        status: 'OPEN',
        assigneeId: null,
        resolution: null,
        triagedAt: null,
        resolvedAt: null,
        closedAt: null,
        createdAt: at,
      };
      this.incidentRows.push(row);
      return { ...row };
    },
    find: async (id) => {
      const r = this.incidentRows.find((x) => x.id === id);
      return r ? { ...r } : null;
    },
    list: async ({ status, lotId, severity, limit }) =>
      this.incidentRows
        .filter(
          (r) =>
            (!status || r.status === status) &&
            (!lotId || r.lotId === lotId) &&
            (!severity || r.severity === severity),
        )
        .sort(compareForQueue)
        .slice(0, limit)
        .map((r) => ({ ...r })),
    transition: async (id, change, at) => {
      const r = this.incidentRows.find((x) => x.id === id);
      if (!r || r.status !== change.from) return null;
      r.status = change.to;
      if (change.to === 'TRIAGED') {
        r.triagedAt = at;
        if (change.assigneeId) r.assigneeId = change.assigneeId;
      }
      if (change.to === 'RESOLVED') {
        r.resolvedAt = at;
        if (change.resolution !== undefined) r.resolution = change.resolution;
      }
      if (change.to === 'CLOSED') r.closedAt = at;
      if (change.to === 'OPEN') r.resolvedAt = null;
      return { ...r };
    },
    addNote: async (input, at) => {
      const row: IncidentNoteRow = { id: randomUUID(), ...input, createdAt: at };
      this.incidentNoteRows.push(row);
      return { ...row };
    },
    notes: async (incidentId) =>
      this.incidentNoteRows
        .filter((n) => n.incidentId === incidentId)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .map((n) => ({ ...n })),
    countForLot: async (lotId, since) =>
      this.incidentRows.filter((r) => r.lotId === lotId && r.createdAt >= since).length,
    lotsOverThreshold: async (since, minCount) => {
      const counts = new Map<string, number>();
      for (const r of this.incidentRows)
        if (r.createdAt >= since) counts.set(r.lotId, (counts.get(r.lotId) ?? 0) + 1);
      return [...counts]
        .filter(([, n]) => n >= minCount)
        .map(([lotId, incidentCount]) => {
          const lot = this.lotRows.get(lotId);
          const op = lot ? this.operatorRows.get(lot.operatorId) : undefined;
          return {
            lotId,
            lotName: lot?.name ?? 'Car park',
            operatorName: op?.tradingName ?? 'Operator',
            incidentCount,
          };
        })
        .sort((a, b) => b.incidentCount - a.incidentCount || a.lotName.localeCompare(b.lotName));
    },
  };

  /** FR-ADM-002: mirrors drizzle-support. */
  readonly support: Store['support'] = {
    search: async (filter, limit) => {
      const paidFor = filter.paymentId
        ? this.booking.paymentRows.find((p) => p.id === filter.paymentId)?.bookingId
        : undefined;
      const driverIds = filter.phoneHash
        ? new Set(
            [...this.userRows.values()]
              .filter((u) => u.phoneHash && u.phoneHash.equals(filter.phoneHash as Buffer))
              .map((u) => u.id),
          )
        : new Set<string>();
      return this.booking.bookingRows
        .filter(
          (b) =>
            (filter.code !== undefined && b.code === filter.code) ||
            (filter.plateNorm !== undefined && b.plateNorm === filter.plateNorm) ||
            driverIds.has(b.driverId) ||
            (paidFor !== undefined && b.id === paidFor),
        )
        .sort((x, y) => y.startAt.getTime() - x.startAt.getTime())
        .slice(0, limit)
        .map((b) => this.supportRow(b));
    },
    find: async (bookingId) => {
      const b = this.booking.bookingRows.find((r) => r.id === bookingId);
      return b ? this.supportRow(b) : null;
    },
    history: async (bookingId) =>
      this.booking.historyRows
        .filter((h) => h.bookingId === bookingId)
        .map((h) => ({
          from: h.from,
          to: h.to,
          actor: h.actor,
          reason: h.reason,
          at: h.at ?? null,
        })),
  };

  private supportRow(b: BookingRow): SupportBookingRow {
    const lot = this.lotRows.get(b.lotId);
    const op = lot ? this.operatorRows.get(lot.operatorId) : undefined;
    const u = this.userRows.get(b.driverId);
    return {
      id: b.id,
      code: b.code,
      status: b.status,
      lotId: b.lotId,
      lotName: lot?.name ?? 'Car park',
      operatorName: op?.tradingName ?? 'Operator',
      startAt: b.startAt,
      endAt: b.endAt,
      plateNorm: b.plateNorm,
      totalKobo: b.totalKobo,
      driverId: b.driverId,
      driverFirstName: u?.firstName ?? null,
      driverPhoneLast4: u?.phoneLast4 ?? null,
      driverHasEmail: Boolean(u?.emailEnc),
      createdAt: b.createdAt,
    };
  }

  constructor() {
    this.booking.onOverstayPaid = async (bookingId) => {
      await this.attend.markOverstayPaid(bookingId, new Date());
    };
    this.booking.overstayDue = (bookingId) => {
      const status = this.attending.sessionRows.find(
        (s) => s.bookingId === bookingId,
      )?.overstayStatus;
      return status === 'DUE' || status === 'UNPAID';
    };
  }

  /** Test helper: what the on_auth_user_created trigger does. */
  seedUser(
    id: string,
    opts: {
      roles?: RoleGrant[];
      firstName?: string;
      phoneLast4?: string;
      isVerifiedDriver?: boolean;
    } = {},
  ) {
    this.userRows.set(id, {
      id,
      firstName: opts.firstName ?? null,
      lastName: null,
      phoneLast4: opts.phoneLast4 ?? null,
      status: 'ACTIVE',
      marketingOptIn: false,
      isVerifiedDriver: opts.isVerifiedDriver ?? false,
      verifiedAt: opts.isVerifiedDriver ? new Date() : null,
    });
    for (const g of opts.roles ?? []) this.roleRows.push({ ...g, userId: id });
  }

  users: Store['users'] = {
    find: async (id) => this.copy(this.userRows.get(id)),
    ensure: async (id, init) => {
      const existing = this.userRows.get(id);
      if (existing) return { user: { ...existing }, created: false };
      // Mirrors fn_on_auth_user_created: only phone sign-ups become drivers.
      this.seedUser(id, {
        roles: init.phoneLast4 ? [{ role: 'DRIVER', operatorId: null }] : [],
        ...(init.phoneLast4 ? { phoneLast4: init.phoneLast4 } : {}),
      });
      return { user: { ...this.mustUser(id) }, created: true };
    },
    setContact: async (id, contact) => {
      const u = this.userRows.get(id);
      if (u) Object.assign(u, contact);
    },
    contact: async (id) => {
      const u = this.userRows.get(id);
      return u ? { phoneEnc: u.phoneEnc ?? null, emailEnc: u.emailEnc ?? null } : null;
    },
    updateProfile: async (id, patch) => {
      const u = this.userRows.get(id);
      if (!u) throw new Error('no user');
      Object.assign(u, patch);
      return { ...u };
    },
    setStatus: async (id, status) => {
      const u = this.userRows.get(id);
      if (u) u.status = status;
    },
    setMarketingOptIn: async (id, value) => {
      const u = this.userRows.get(id);
      if (u) u.marketingOptIn = value;
    },
    roles: async (id) =>
      this.roleRows
        .filter((r) => r.userId === id)
        .map(({ role, operatorId }) => ({ role, operatorId })),
    addDriverRole: async (id) => {
      if (!this.roleRows.some((r) => r.userId === id && r.role === 'DRIVER'))
        this.roleRows.push({ userId: id, role: 'DRIVER', operatorId: null });
    },
  };

  consents: Store['consents'] = {
    add: async (e) => {
      this.consentRows.push({ ...e, at: ++this.seq });
    },
    latest: async (userId) => {
      const out: Partial<Record<ConsentType, { version: string; granted: boolean }>> = {};
      for (const c of this.consentRows
        .filter((r) => r.userId === userId)
        .sort((a, b) => a.at - b.at)) {
        out[c.type] = { version: c.version, granted: c.granted };
      }
      return out;
    },
  };

  vehicles: Store['vehicles'] = {
    list: async (userId) =>
      this.vehicleRows
        .filter((v) => v.userId === userId && !v.deleted)
        .sort((a, b) => a.seq - b.seq)
        .map(strip),
    find: async (userId, id) => {
      const v = this.vehicleRows.find((r) => r.id === id && r.userId === userId && !r.deleted);
      return v ? strip(v) : null;
    },
    create: async (row) => {
      if (
        this.vehicleRows.some(
          (v) => v.userId === row.userId && v.plateNorm === row.plateNorm && !v.deleted,
        )
      ) {
        throw new DuplicatePlateError();
      }
      if (row.isDefault) this.clearDefault(row.userId);
      const v = { ...row, id: randomUUID(), deleted: false, seq: ++this.seq };
      this.vehicleRows.push(v);
      return strip(v);
    },
    update: async (userId, id, patch) => {
      const v = this.vehicleRows.find((r) => r.id === id && r.userId === userId && !r.deleted);
      if (!v) throw new Error('no vehicle');
      Object.assign(v, patch);
      return strip(v);
    },
    setDefault: async (userId, id) => {
      this.clearDefault(userId);
      const v = this.vehicleRows.find((r) => r.id === id && r.userId === userId && !r.deleted);
      if (v) v.isDefault = true;
    },
    remove: async (userId, id) => {
      const v = this.vehicleRows.find((r) => r.id === id && r.userId === userId && !r.deleted);
      if (!v) return;
      const inUseByPass = this.passStore.passRows.some(
        (p) => p.vehicleId === id && (p.status === 'ACTIVE' || p.status === 'HELD'),
      );
      const inUseByCheckedInBooking = this.booking.bookingRows.some(
        (b) => b.vehicleId === id && b.status === 'CHECKED_IN',
      );
      if (inUseByPass || inUseByCheckedInBooking) throw new VehicleInUseError();
      v.deleted = true;
      if (v.isDefault) {
        v.isDefault = false;
        const next = this.vehicleRows
          .filter((r) => r.userId === userId && !r.deleted)
          .sort((a, b) => a.seq - b.seq)[0];
        if (next) next.isDefault = true;
      }
    },
  };

  devices: Store['devices'] = {
    upsert: async (row) => {
      const existing = this.deviceRows.find(
        (d) => d.userId === row.userId && d.clientDeviceId === row.clientDeviceId,
      );
      if (existing) Object.assign(existing, row, { revokedAt: null });
      else this.deviceRows.push({ ...row, revokedAt: null });
      // Postgres keeps driver and attendant devices in one table, keyed by
      // (user, device): signing in again must not touch a blocked attendant phone.
      const phone = this.attending.deviceRows.find(
        (d) => d.userId === row.userId && d.clientDeviceId === row.clientDeviceId,
      );
      if (phone && !phone.lotId) phone.revokedAt = null;
    },
    revokeBySession: async (userId, sessionId) => {
      for (const d of this.deviceRows)
        if (d.userId === userId && d.authSessionId === sessionId) d.revokedAt = new Date();
    },
    pushTokens: async (userId) =>
      this.deviceRows
        .filter((d) => d.userId === userId && !d.revokedAt && d.pushTokenEnc)
        .map((d) => d.pushTokenEnc as string),
    revokeAll: async (userId) => {
      for (const d of this.deviceRows) if (d.userId === userId) d.revokedAt = new Date();
      for (const d of this.attending.deviceRows) if (d.userId === userId) d.revokedAt = new Date();
    },
  };

  sessions: Store['sessions'] = {
    revokeAll: async (userId) => {
      this.revokedSessionUsers.push(userId);
    },
  };

  private newDsr(userId: string, type: DataRequestRow['type'], dueAt: Date): { id: string } {
    if (this.dsrRows.some((r) => r.userId === userId && r.type === type && isOpenDsr(r)))
      throw new DsrAlreadyOpenError();
    const row: DataRequestRow = {
      id: randomUUID(),
      userId,
      type,
      status: 'OPEN',
      dueAt,
      completedAt: null,
      exportStoragePath: null,
      createdAt: new Date(),
    };
    this.dsrRows.push(row);
    return { id: row.id };
  }

  /** FR-AUTH-007, NFR-PRIV-001: mirrors drizzle-dsar. */
  dataRequests: Store['dataRequests'] = {
    createDeletion: async (userId, dueAt) => this.newDsr(userId, 'DELETION', dueAt),
    createAccess: async (userId, dueAt) => this.newDsr(userId, 'ACCESS', dueAt),
    find: async (id) => {
      const r = this.dsrRows.find((x) => x.id === id);
      return r ? { ...r } : null;
    },
    listForUser: async (userId) =>
      this.dsrRows
        .filter((r) => r.userId === userId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .map((r) => ({ ...r })),
    cancelDeletion: async (userId, at) => {
      const r = this.dsrRows.find(
        (x) => x.userId === userId && x.type === 'DELETION' && isOpenDsr(x),
      );
      if (!r) return false;
      Object.assign(r, { status: 'CANCELLED', completedAt: at });
      return true;
    },
    dueDeletions: async (now, limit) =>
      this.dsrRows
        .filter((r) => r.type === 'DELETION' && isOpenDsr(r) && r.dueAt <= now)
        .sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime())
        .slice(0, limit)
        .map((r) => ({ ...r })),
    complete: async (id, at, exportStoragePath) => {
      const r = this.dsrRows.find((x) => x.id === id);
      if (!r || !isOpenDsr(r)) return false;
      Object.assign(r, {
        status: 'COMPLETED',
        completedAt: at,
        ...(exportStoragePath ? { exportStoragePath } : {}),
      });
      return true;
    },
    listAdmin: async ({ status, type, limit }) =>
      this.dsrRows
        .filter((r) => (!status || r.status === status) && (!type || r.type === type))
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .slice(0, limit)
        .map((r) => ({
          ...r,
          userFirstName: this.userRows.get(r.userId)?.firstName ?? null,
          userStatus: this.userRows.get(r.userId)?.status ?? 'ACTIVE',
        })),
    expiredExports: async (before, limit) =>
      this.dsrRows
        .filter((r) => r.exportStoragePath && r.completedAt && r.completedAt < before)
        .slice(0, limit)
        .map((r) => ({ id: r.id, path: r.exportStoragePath as string })),
    clearExport: async (id) => {
      const r = this.dsrRows.find((x) => x.id === id);
      if (r) r.exportStoragePath = null;
    },
    obligations: async (userId, now) => {
      const mine = this.booking.bookingRows.filter((b) => b.driverId === userId);
      const activeBookings = mine.filter(
        (b) => b.status === 'CHECKED_IN' || (b.status === 'CONFIRMED' && b.endAt > now),
      ).length;
      const unpaidOverstays = this.attending.sessionRows.filter(
        (s) =>
          mine.some((b) => b.id === s.bookingId) &&
          (s.overstayStatus === 'DUE' || s.overstayStatus === 'UNPAID'),
      ).length;
      return { activeBookings, unpaidOverstays };
    },
  };

  erasure: Store['erasure'] = {
    eraseUser: async (userId, dsrId, at) => {
      const user = this.userRows.get(userId);
      if (!user || user.status === 'DELETED') return null;
      const salt = randomUUID();
      const mine = this.booking.bookingRows.filter((b) => b.driverId === userId);
      const own = this.vehicleRows.filter((v) => v.userId === userId);
      const plates = new Set([...own.map((v) => v.plateNorm), ...mine.map((b) => b.plateNorm)]);
      for (const plate of plates) {
        const p = pseudonymise(plate, salt);
        for (const b of mine) if (b.plateNorm === plate) b.plateNorm = p;
        for (const s of this.attending.sessionRows)
          if (mine.some((b) => b.id === s.bookingId) && s.plateNorm === plate) s.plateNorm = p;
      }
      const usedVehicles = new Set(mine.map((b) => b.vehicleId));
      for (const v of own) {
        if (!usedVehicles.has(v.id)) continue;
        const p = pseudonymise(v.plateNorm, salt);
        Object.assign(v, {
          plateRaw: p,
          plateNorm: p,
          make: null,
          model: null,
          colour: null,
          isDefault: false,
        });
      }
      for (let i = this.vehicleRows.length - 1; i >= 0; i--) {
        const v = this.vehicleRows[i];
        if (v && v.userId === userId && !usedVehicles.has(v.id)) this.vehicleRows.splice(i, 1);
      }
      for (let i = this.deviceRows.length - 1; i >= 0; i--)
        if (this.deviceRows[i]?.userId === userId) this.deviceRows.splice(i, 1);
      for (let i = this.roleRows.length - 1; i >= 0; i--)
        if (this.roleRows[i]?.userId === userId) this.roleRows.splice(i, 1);
      const before = this.outbox.rows.length;
      for (let i = this.outbox.rows.length - 1; i >= 0; i--)
        if (this.outbox.rows[i]?.userId === userId) this.outbox.rows.splice(i, 1);
      Object.assign(user, {
        phoneHash: null,
        phoneLast4: null,
        emailHash: null,
        phoneEnc: null,
        emailEnc: null,
        firstName: null,
        lastName: null,
        marketingOptIn: false,
        isVerifiedDriver: false,
        verifiedAt: null,
        status: 'DELETED',
      });
      for (let i = this.passStore.driverVerificationRows.length - 1; i >= 0; i--) {
        if (this.passStore.driverVerificationRows[i]?.userId === userId) {
          this.passStore.driverVerificationRows.splice(i, 1);
        }
      }
      for (let i = this.passStore.waitlistRows.length - 1; i >= 0; i--) {
        if (this.passStore.waitlistRows[i]?.driverId === userId) {
          this.passStore.waitlistRows.splice(i, 1);
        }
      }
      for (const p of this.passStore.passRows) {
        if (p.driverId === userId) {
          p.plateNorm = pseudonymise(p.plateNorm, salt);
        }
      }
      const dsr = this.dsrRows.find((r) => r.id === dsrId);
      if (dsr) Object.assign(dsr, { status: 'COMPLETED', completedAt: at });
      if (!this.erasureLogRows.some((r) => r.userId === userId))
        this.erasureLogRows.push({ userId, dsrId, erasedAt: at });
      return {
        vehicles: own.length,
        bookings: mine.length,
        notifications: before - this.outbox.rows.length,
      };
    },
    reapplyErasures: async (at) => {
      let reappliedUsers = 0;
      for (const entry of this.erasureLogRows) {
        const u = this.userRows.get(entry.userId);
        if (u && u.status !== 'DELETED') {
          await this.erasure.eraseUser(entry.userId, entry.dsrId ?? '', at);
          reappliedUsers += 1;
        }
      }
      return { reappliedUsers };
    },
  };

  retention: Store['retention'] = {
    purgeIdempotencyKeys: async (before, limit) => {
      let n = 0;
      for (const [k, row] of this.booking.idempotencyRows) {
        if (n >= limit) break;
        if (row.expiresAt < before) {
          this.booking.idempotencyRows.delete(k);
          n += 1;
        }
      }
      return n;
    },
    purgeNotifications: async (before, limit) => {
      let n = 0;
      for (let i = this.outbox.rows.length - 1; i >= 0 && n < limit; i--) {
        const r = this.outbox.rows[i];
        const created = r?.sentAt ?? r?.nextAttemptAt ?? new Date(0);
        if (r && r.status !== 'PENDING' && created < before) {
          this.outbox.rows.splice(i, 1);
          n += 1;
        }
      }
      return n;
    },
  };

  files: Store['files'] = {
    create: async (row) => {
      const file: FileRow = { ...row, status: 'PENDING', rejectionReason: null, verifiedAt: null };
      this.fileRows.set(row.id, file);
      return { ...file };
    },
    find: async (id) => this.copy(this.fileRows.get(id)),
    markVerified: async (id, stored, at) => {
      Object.assign(this.mustFile(id), { ...stored, status: 'VERIFIED', verifiedAt: at });
    },
    markRejected: async (id, reason) => {
      Object.assign(this.mustFile(id), { status: 'REJECTED', rejectionReason: reason });
    },
  };

  kybDocuments: Store['kybDocuments'] = {
    create: async (row) => {
      const doc: KybDocumentRow = {
        ...row,
        id: randomUUID(),
        status: 'SUBMITTED',
        rejectionReason: null,
        createdAt: new Date(Date.UTC(2026, 9, 15) + ++this.seq),
      };
      this.kybDocRows.push(doc);
      return { ...doc };
    },
    list: async (operatorId) =>
      this.kybDocRows
        .filter((d) => d.operatorId === operatorId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .map((d) => {
          const f = this.mustFile(d.fileId);
          return { ...d, mime: f.mime, sizeBytes: f.sizeBytes, fileStatus: f.status };
        }),
    find: async (operatorId, id) =>
      this.copy(this.kybDocRows.find((d) => d.operatorId === operatorId && d.id === id)),
    remove: async (operatorId, id) => {
      const i = this.kybDocRows.findIndex((d) => d.operatorId === operatorId && d.id === id);
      if (i < 0) return;
      const [doc] = this.kybDocRows.splice(i, 1);
      if (doc)
        Object.assign(this.mustFile(doc.fileId), {
          status: 'REJECTED',
          rejectionReason: 'DELETED',
        });
    },
  };

  payoutAccounts: Store['payoutAccounts'] = {
    upsert: async (row) => {
      const account: PayoutAccountRow = {
        ...row,
        status: 'VERIFIED',
        providerSubaccountCode: null,
      };
      this.payoutRows.set(row.operatorId, account);
      return { ...account };
    },
    find: async (operatorId) => this.copy(this.payoutRows.get(operatorId)),
    setSubaccount: async (operatorId, code) => {
      const p = this.payoutRows.get(operatorId);
      if (p) p.providerSubaccountCode = code;
    },
    activeSubaccounts: async () =>
      [...this.payoutRows.values()].flatMap((p) =>
        p.status === 'ACTIVE' && p.providerSubaccountCode
          ? [{ operatorId: p.operatorId, subaccountCode: p.providerSubaccountCode }]
          : [],
      ),
  };

  lots: Store['lots'] = {
    create: async ({ createdBy: _createdBy, ...row }) => {
      if ([...this.lotRows.values()].some((l) => l.slug === row.slug)) throw new SlugTakenError();
      const lot: LotRow = {
        ...row,
        location: { ...row.location },
        id: randomUUID(),
        status: 'DRAFT',
        statusReason: null,
        selfCheckinEnabled: false,
        holdCapPercent: row.holdCapPercent ?? 30,
        freeHoldMinutes: row.freeHoldMinutes ?? 60,
        maxHoldMinutes: row.maxHoldMinutes ?? 180,
        requiresVerifiedDriver: row.requiresVerifiedDriver ?? false,
        version: 1,
        createdAt: new Date(Date.UTC(2026, 9, 15) + ++this.seq),
      };
      this.lotRows.set(lot.id, lot);
      return { ...lot };
    },
    find: async (operatorId, id) => {
      const lot = this.lotRows.get(id);
      return lot && lot.operatorId === operatorId ? { ...lot } : null;
    },
    findById: async (id) => this.copy(this.lotRows.get(id)),
    listByStatus: async (status) =>
      [...this.lotRows.values()]
        .filter((l) => l.status === status)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .map((l) => ({
          ...l,
          photoCount: this.photoRows.filter((p) => p.lotId === l.id).length,
          operatorName: this.operatorRows.get(l.operatorId)?.legalName ?? '',
          pendingPriceCount: this.ratePlanRows.filter(
            (p) => p.lotId === l.id && p.status === 'PENDING_APPROVAL',
          ).length,
        })),
    list: async (operatorId) =>
      [...this.lotRows.values()]
        .filter((l) => l.operatorId === operatorId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .map((l) => ({ ...l, photoCount: this.photoRows.filter((p) => p.lotId === l.id).length })),
    update: async (operatorId, id, version, patch) => {
      const lot = this.lotRows.get(id);
      if (!lot || lot.operatorId !== operatorId) throw new Error(`no lot ${id}`);
      if (lot.version !== version) throw new StaleVersionError();
      Object.assign(lot, patch, { version: lot.version + 1 });
      return { ...lot };
    },
    setSelfCheckin: async (operatorId, id, enabled) => {
      const lot = this.lotRows.get(id);
      if (!lot || lot.operatorId !== operatorId) return null;
      lot.selfCheckinEnabled = enabled;
      return { ...lot, location: { ...lot.location } };
    },
    setStatus: async (operatorId, id, from, to, reason) => {
      const lot = this.lotRows.get(id);
      if (!lot || lot.operatorId !== operatorId || lot.status !== from)
        throw new StaleVersionError();
      Object.assign(lot, { status: to, statusReason: reason, version: lot.version + 1 });
      return { ...lot };
    },
    openingHoursFor: async (lotIds) =>
      lotIds.flatMap((lotId) => (this.hourRows.get(lotId) ?? []).map((h) => ({ ...h, lotId }))),
    searchLive: async ({ lat, lng, radiusM, today, limit }) =>
      [...this.lotRows.values()]
        .map((l) => ({ lot: this.live(l, today), distanceM: haversineM(l.location, { lat, lng }) }))
        .filter(
          (r): r is { lot: LiveLotRow; distanceM: number } => !!r.lot && r.distanceM <= radiusM,
        )
        .sort((a, b) => a.distanceM - b.distanceM)
        .slice(0, limit)
        .map(({ lot, distanceM }) => ({ ...lot, distanceM: Math.round(distanceM) })),
    searchLiveByName: async (text, today, limit) =>
      [...this.lotRows.values()]
        .filter((l) => l.name.toLowerCase().includes(text.toLowerCase()))
        .map((l) => this.live(l, today))
        .filter((l): l is LiveLotRow => !!l)
        .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
        .slice(0, limit),
    findLive: async (idOrSlug, today) => {
      const lot = [...this.lotRows.values()].find((l) => l.id === idOrSlug || l.slug === idOrSlug);
      return lot ? this.live(lot, today) : null;
    },
    openingHours: async (lotId) =>
      [...(this.hourRows.get(lotId) ?? [])].sort((a, b) => a.weekday - b.weekday),
    setOpeningHours: async (lotId, days) => {
      this.hourRows.set(
        lotId,
        days.map((d) => ({ ...d })),
      );
    },
  };

  permits: Store['permits'] = {
    create: async ({ submittedBy: _by, ...row }) => {
      const permit: PermitRow = {
        ...row,
        id: randomUUID(),
        issuer: 'LASPA',
        status: 'SUBMITTED',
        rejectionReason: null,
        reviewNote: null,
        lastReminderDays: null,
        createdAt: new Date(Date.UTC(2026, 9, 15) + ++this.seq),
      };
      this.permitRows.push(permit);
      return { ...permit };
    },
    latest: async (lotId) =>
      this.copy(
        this.permitRows
          .filter((p) => p.lotId === lotId)
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0],
      ),
    find: async (id) => this.copy(this.permitRows.find((p) => p.id === id)),
    currentApproved: async (lotId, today) =>
      this.copy(
        this.permitRows
          .filter((p) => p.lotId === lotId && p.status === 'APPROVED' && p.expiresAt > today)
          .sort((a, b) => b.expiresAt.localeCompare(a.expiresAt))[0],
      ),
    approve: async (id, { note }) =>
      this.decide(this.permitRows, id, { status: 'APPROVED', reviewNote: note }),
    reject: async (id, { reason }) =>
      this.decide(this.permitRows, id, { status: 'REJECTED', rejectionReason: reason }),
    dueForExpiryCheck: async (today, limit) =>
      this.permitRows
        .filter((p) => {
          if (p.status !== 'APPROVED') return false;
          const daysLeft = Math.round(
            (Date.parse(`${p.expiresAt}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 864e5,
          );
          if (daysLeft <= 0) return true;
          if (daysLeft > 30) return false;
          const bucket = daysLeft <= 1 ? 1 : daysLeft <= 7 ? 7 : daysLeft <= 14 ? 14 : 30;
          return p.lastReminderDays === null || p.lastReminderDays > bucket;
        })
        .sort((a, b) => a.expiresAt.localeCompare(b.expiresAt) || a.id.localeCompare(b.id))
        .slice(0, limit)
        .map((p) => ({ ...p })),
    markReminded: async (id, days) => {
      const p = this.permitRows.find((r) => r.id === id);
      if (p && (p.lastReminderDays === null || p.lastReminderDays > days))
        p.lastReminderDays = days;
    },
    expire: async (id) => {
      const p = this.permitRows.find((r) => r.id === id);
      if (p?.status !== 'APPROVED') return false;
      p.status = 'EXPIRED';
      return true;
    },
  };

  ratePlans: Store['ratePlans'] = {
    submit: async ({ submittedBy: _by, ...row }) => {
      const pending = this.ratePlanRows.find(
        (p) =>
          p.lotId === row.lotId && p.product === row.product && p.status === 'PENDING_APPROVAL',
      );
      const overstay = {
        overstayRateKobo: row.overstayRateKobo ?? null,
        overstayGraceMin: row.overstayGraceMin ?? null,
      };
      if (pending) {
        Object.assign(pending, row, overstay);
        return { ...pending };
      }
      const plan: RatePlanRow = {
        ...row,
        ...overstay,
        id: randomUUID(),
        status: 'PENDING_APPROVAL',
        rejectionReason: null,
        createdAt: new Date(Date.UTC(2026, 9, 15) + ++this.seq),
      };
      this.ratePlanRows.push(plan);
      return { ...plan };
    },
    current: async (lotId) => {
      const order = ['HOURLY', 'DAILY', 'MONTHLY'];
      return this.ratePlanRows
        .filter(
          (p) => p.lotId === lotId && (p.status === 'ACTIVE' || p.status === 'PENDING_APPROVAL'),
        )
        .sort(
          (a, b) =>
            order.indexOf(a.product) - order.indexOf(b.product) ||
            a.createdAt.getTime() - b.createdAt.getTime(),
        )
        .map(({ effectiveFrom: _e, ...p }) => p);
    },
    latestRejected: async (lotId) => {
      const newest = new Map<string, RatePlanRow & { effectiveFrom?: Date }>();
      for (const p of this.ratePlanRows)
        if (p.lotId === lotId && p.status === 'REJECTED') {
          const seen = newest.get(p.product);
          if (!seen || p.createdAt.getTime() > seen.createdAt.getTime()) newest.set(p.product, p);
        }
      return [...newest.values()].map(({ effectiveFrom: _e, ...p }) => p);
    },
    activeFor: async (lotIds) =>
      this.ratePlanRows
        .filter((p) => lotIds.includes(p.lotId) && p.status === 'ACTIVE')
        .map(({ effectiveFrom: _e, ...p }) => p),
    find: async (id) => {
      const plan = this.ratePlanRows.find((p) => p.id === id);
      if (!plan) return null;
      const { effectiveFrom: _e, ...row } = plan;
      return row;
    },
    approve: async (id, { at }) => {
      const plan = this.ratePlanRows.find((p) => p.id === id);
      if (plan?.status !== 'PENDING_APPROVAL') throw new StaleVersionError();
      for (const p of this.ratePlanRows)
        if (p.lotId === plan.lotId && p.product === plan.product && p.status === 'ACTIVE')
          p.status = 'RETIRED';
      Object.assign(plan, { status: 'ACTIVE', effectiveFrom: at });
      const { effectiveFrom: _e, ...row } = plan;
      return row;
    },
    reject: async (id, { reason }) => {
      const plan = this.ratePlanRows.find((p) => p.id === id);
      if (plan?.status !== 'PENDING_APPROVAL') throw new StaleVersionError();
      Object.assign(plan, { status: 'REJECTED', rejectionReason: reason });
      const { effectiveFrom: _e, ...row } = plan;
      return row;
    },
  };

  lotPhotos: Store['lotPhotos'] = {
    create: async (row) => {
      const photo: LotPhotoRow = {
        ...row,
        id: randomUUID(),
        publicFileId: null,
        status: 'PENDING',
        createdAt: new Date(Date.UTC(2026, 9, 15) + ++this.seq),
      };
      this.photoRows.push(photo);
      return { ...photo };
    },
    list: async (lotId) =>
      this.photoRows
        .filter((p) => p.lotId === lotId)
        .sort((a, b) => a.sort - b.sort || a.createdAt.getTime() - b.createdAt.getTime())
        .map((p) => ({ ...p, sizeBytes: this.mustFile(p.fileId).sizeBytes })),
    find: async (lotId, id) =>
      this.copy(this.photoRows.find((p) => p.lotId === lotId && p.id === id)),
    findById: async (id) => this.copy(this.photoRows.find((p) => p.id === id)),
    publicFor: async (lotIds) =>
      this.photoRows
        .filter((p) => lotIds.includes(p.lotId) && p.status === 'APPROVED' && p.publicFileId)
        .sort((a, b) => a.sort - b.sort || a.createdAt.getTime() - b.createdAt.getTime())
        .map((p) => ({
          lotId: p.lotId,
          path: this.mustFile(p.publicFileId as string).path,
          sort: p.sort,
        })),
    review: async (id, decision) => {
      const photo = this.photoRows.find((p) => p.id === id);
      if (photo?.status !== 'PENDING') throw new StaleVersionError();
      Object.assign(photo, decision);
      return { ...photo };
    },
    remove: async (lotId, id) => {
      const i = this.photoRows.findIndex((p) => p.lotId === lotId && p.id === id);
      if (i < 0) return;
      const [photo] = this.photoRows.splice(i, 1);
      if (photo)
        Object.assign(this.mustFile(photo.fileId), {
          status: 'REJECTED',
          rejectionReason: 'DELETED',
        });
    },
  };

  verifications: Store['verifications'] = {
    create: async (row) => {
      const record: VerificationRow = {
        ...row,
        items: row.items.map((i) => ({ ...i })),
        id: randomUUID(),
        status: 'SUBMITTED',
        rejectionReason: null,
        createdAt: new Date(Date.UTC(2026, 9, 15) + ++this.seq),
      };
      this.verificationRows.push(record);
      return this.copyVerification(record);
    },
    latest: async (lotId) => {
      const record = this.verificationRows
        .filter((v) => v.lotId === lotId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
      return record ? this.copyVerification(record) : null;
    },
    find: async (id) => {
      const record = this.verificationRows.find((v) => v.id === id);
      return record ? this.copyVerification(record) : null;
    },
    currentApproved: async (lotId, today) => {
      const record = this.verificationRows
        .filter((v) => v.lotId === lotId && v.status === 'APPROVED' && v.validUntil > today)
        .sort((a, b) => b.inspectedAt.getTime() - a.inspectedAt.getTime())[0];
      return record ? this.copyVerification(record) : null;
    },
    approve: async (id) => {
      const record = this.verificationRows.find((v) => v.id === id);
      if (!record || (record.status !== 'SUBMITTED' && record.status !== 'IN_REVIEW'))
        throw new StaleVersionError();
      record.status = 'APPROVED';
      const lot = this.lotRows.get(record.lotId);
      if (lot && record.capacityCounted < lot.capacityTotal)
        Object.assign(lot, {
          capacityTotal: record.capacityCounted,
          capacityBookable: Math.min(lot.capacityBookable, record.capacityCounted),
          version: lot.version + 1,
        });
      return this.copyVerification(record);
    },
    reject: async (id, { reason }) => {
      const record = this.verificationRows.find((v) => v.id === id);
      if (!record || (record.status !== 'SUBMITTED' && record.status !== 'IN_REVIEW'))
        throw new StaleVersionError();
      Object.assign(record, { status: 'REJECTED', rejectionReason: reason });
      return this.copyVerification(record);
    },
  };

  members: Store['members'] = {
    list: async (operatorId) =>
      this.memberRows
        .filter((m) => m.operatorId === operatorId && m.status !== 'REMOVED')
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .map((m) => {
          const u = m.userId ? this.userRows.get(m.userId) : undefined;
          return {
            ...this.member(m),
            firstName: u?.firstName ?? null,
            lastName: u?.lastName ?? null,
          };
        }),
    find: async (operatorId, id) => {
      const m = this.memberRows.find((r) => r.operatorId === operatorId && r.id === id);
      return m ? this.member(m) : null;
    },
    findByContact: async (operatorId, { phoneHash, emailHash }, now) => {
      const same = (a: Buffer | null | undefined, b: Buffer | null) => !!a && !!b && a.equals(b);
      const m = this.memberRows.find((r) => {
        if (r.operatorId !== operatorId) return false;
        if (r.status === 'ACTIVE' && r.userId) {
          const u = this.userRows.get(r.userId);
          return same(u?.phoneHash, phoneHash) || same(u?.emailHash, emailHash);
        }
        return (
          r.status === 'INVITED' &&
          (r.inviteExpiresAt?.getTime() ?? 0) > now.getTime() &&
          (same(r.inviteePhoneHash, phoneHash) || same(r.inviteeEmailHash, emailHash))
        );
      });
      return m ? this.member(m) : null;
    },
    invite: async (row) => {
      const m = {
        ...row,
        lotIds: [...row.lotIds],
        id: randomUUID(),
        userId: null,
        status: 'INVITED' as const,
        acceptedAt: null,
        createdAt: new Date(Date.UTC(2026, 9, 15) + ++this.seq),
      };
      this.memberRows.push(m);
      return this.member(m);
    },
    findByToken: async (tokenHash) => {
      const m = this.memberRows.find((r) => r.inviteTokenHash?.equals(tokenHash));
      return m
        ? {
            ...this.member(m),
            inviteePhoneHash: m.inviteePhoneHash,
            inviteeEmailHash: m.inviteeEmailHash,
          }
        : null;
    },
    accept: async (id, userId, at) => {
      const m = this.memberRows.find((r) => r.id === id);
      if (m?.status !== 'INVITED') throw new StaleVersionError();
      if (
        this.memberRows.some(
          (r) => r.operatorId === m.operatorId && r.userId === userId && r.status !== 'REMOVED',
        )
      )
        throw new MemberExistsError();
      Object.assign(m, { status: 'ACTIVE', userId, acceptedAt: at, inviteTokenHash: null });
      const role = m.role === 'MANAGER' ? 'OPERATOR_MANAGER' : 'OPERATOR_ATTENDANT';
      if (
        !this.roleRows.some(
          (r) => r.userId === userId && r.role === role && r.operatorId === m.operatorId,
        )
      )
        this.roleRows.push({ userId, role, operatorId: m.operatorId });
      return this.member(m);
    },
    remove: async (operatorId, id) => {
      const m = this.memberRows.find((r) => r.operatorId === operatorId && r.id === id);
      if (!m || m.status === 'REMOVED') throw new StaleVersionError();
      const wasActive = m.status === 'ACTIVE';
      Object.assign(m, { status: 'REMOVED', inviteTokenHash: null });
      if (wasActive && m.userId) {
        const role =
          m.role === 'OWNER'
            ? 'OPERATOR_OWNER'
            : m.role === 'MANAGER'
              ? 'OPERATOR_MANAGER'
              : 'OPERATOR_ATTENDANT';
        const i = this.roleRows.findIndex(
          (r) => r.userId === m.userId && r.role === role && r.operatorId === operatorId,
        );
        if (i >= 0) this.roleRows.splice(i, 1);
      }
      return this.member(m);
    },
    attendantLotIds: async (userId) =>
      this.memberRows
        .filter((m) => m.userId === userId && m.role === 'ATTENDANT' && m.status === 'ACTIVE')
        .flatMap((m) =>
          m.lotIds.length > 0
            ? m.lotIds
            : [...this.lotRows.values()]
                .filter((l) => l.operatorId === m.operatorId)
                .map((l) => l.id),
        ),
  };

  inventory: Store['inventory'] = {
    slots: async (lotIds, from, to) =>
      this.slotRows
        .filter(
          (r) =>
            lotIds.includes(r.lotId) &&
            r.slotStart.getTime() >= from.getTime() &&
            r.slotStart.getTime() < to.getTime(),
        )
        .map((r) => ({ ...r })),
  };

  flags: Store['flags'] = {
    enabled: async (key) => this.flagRows.get(key) ?? false,
    list: async () =>
      [...this.flagRows].map(([key, enabled]) => ({
        key,
        enabled,
        updatedAt: this.flagUpdatedAt.get(key) ?? new Date(0),
      })),
    put: async (key, enabled, _by, at) => {
      const before = this.flagRows.get(key) ?? false;
      this.flagRows.set(key, enabled);
      this.flagUpdatedAt.set(key, at);
      return { before };
    },
  };

  audit: Store['audit'] = {
    write: async (entry) => {
      // Strictly increasing timestamps keep cursor tests deterministic.
      this.auditRows.push({
        ...entry,
        id: randomUUID(),
        createdAt: new Date(Date.UTC(2026, 9, 15) + ++this.seq),
      });
    },
    list: async (q) =>
      this.auditRows
        .filter(
          (r) =>
            (!q.entityType || r.entityType === q.entityType) &&
            (!q.entityId || r.entityId === q.entityId) &&
            (!q.actorUserId || r.actorUserId === q.actorUserId) &&
            (!q.before || r.createdAt.getTime() < q.before.createdAt.getTime()),
        )
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .slice(0, q.limit),
  };

  operators: Store['operators'] = {
    create: async ({ ownerUserId, commissionBps, ...details }) => {
      if (await this.operators.ownedBy(ownerUserId)) throw new OperatorExistsError();
      const row: OperatorRow = {
        ...details,
        id: randomUUID(),
        status: 'ONBOARDING',
        kybStatus: 'NOT_STARTED',
        kybSubmittedAt: null,
        kybRejectionReason: null,
        commissionBps,
        createdAt: new Date(Date.UTC(2026, 9, 15) + ++this.seq),
      };
      this.operatorRows.set(row.id, row);
      this.roleRows.push({ userId: ownerUserId, role: 'OPERATOR_OWNER', operatorId: row.id });
      this.memberRows.push({
        id: randomUUID(),
        operatorId: row.id,
        userId: ownerUserId,
        role: 'OWNER',
        lotIds: [],
        status: 'ACTIVE',
        inviteeName: null,
        inviteExpiresAt: null,
        invitedBy: null,
        acceptedAt: row.createdAt,
        createdAt: row.createdAt,
        inviteePhoneHash: null,
        inviteeEmailHash: null,
        inviteTokenHash: null,
      });
      return { ...row };
    },
    find: async (id) => this.copy(this.operatorRows.get(id)),
    update: async (id, patch) => {
      const row = this.operatorRows.get(id);
      if (!row) throw new Error(`no operator ${id}`);
      Object.assign(row, patch);
      return { ...row };
    },
    submitKyb: async (id, at) => {
      const row = this.operatorRows.get(id);
      if (!row) throw new Error(`no operator ${id}`);
      row.kybStatus = 'SUBMITTED';
      row.kybSubmittedAt = at;
      row.kybRejectionReason = null;
      return { ...row };
    },
    list: async ({ kybStatus }) =>
      [...this.operatorRows.values()]
        .filter((o) => !kybStatus || o.kybStatus === kybStatus)
        .sort(
          (a, b) =>
            (a.kybSubmittedAt?.getTime() ?? Infinity) - (b.kybSubmittedAt?.getTime() ?? Infinity) ||
            a.createdAt.getTime() - b.createdAt.getTime(),
        )
        .map((o) => ({ ...o })),
    approveKyb: async (id) => {
      const row = this.operatorRows.get(id);
      const payout = this.payoutRows.get(id);
      if (!row || row.kybStatus !== 'SUBMITTED') throw new StaleVersionError();
      if (!payout?.providerSubaccountCode) throw new Error('subaccount code not saved');
      Object.assign(row, { kybStatus: 'APPROVED', status: 'ACTIVE', kybRejectionReason: null });
      for (const d of this.kybDocRows) if (d.operatorId === id) d.status = 'APPROVED';
      Object.assign(payout, { status: 'ACTIVE', pendingAccountNumberEnc: null });
      return { ...row };
    },
    setCommission: async (id, commissionBps) => {
      const row = this.operatorRows.get(id);
      if (!row) return null;
      row.commissionBps = commissionBps;
      return { ...row };
    },
    rejectKyb: async (id, { reason }) => {
      const row = this.operatorRows.get(id);
      if (!row || row.kybStatus !== 'SUBMITTED') throw new StaleVersionError();
      Object.assign(row, { kybStatus: 'REJECTED', kybRejectionReason: reason });
      return { ...row };
    },
    ownedBy: async (userId) =>
      this.roleRows.find((r) => r.userId === userId && r.role === 'OPERATOR_OWNER')?.operatorId ??
      null,
    members: async (operatorId) =>
      this.roleRows
        .filter((r) => r.operatorId === operatorId)
        .map((r) => ({
          userId: r.userId,
          role: r.role,
          firstName: this.userRows.get(r.userId)?.firstName ?? null,
        })),
  };

  readonly settingUpdatedAt = new Map<string, Date>();
  settings: Store['settings'] = {
    get: async <T>(key: string) => this.settingRows.get(key) as T | undefined,
    saved: async (keys) =>
      keys
        .filter((k) => this.settingRows.has(k))
        .map((key) => ({
          key,
          value: this.settingRows.get(key),
          updatedAt: this.settingUpdatedAt.get(key) ?? new Date(0),
        })),
    put: async (key, value, _by, at) => {
      const before = this.settingRows.get(key);
      this.settingRows.set(key, value);
      this.settingUpdatedAt.set(key, at);
      return { before };
    },
  };

  corporate: Store['corporate'] = {
    findById: async (id) => {
      const account = this.corporateAccountRows.get(id);
      return account ? { ...account } : null;
    },
    findBySlug: async (slug) => {
      const account = Array.from(this.corporateAccountRows.values()).find(
        (a) => a.slug === slug && a.isActive,
      );
      if (!account) return null;
      const branding = this.corporateBrandingRows.get(account.id) ?? null;
      const domains = Array.from(this.corporateDomainRows.values()).filter(
        (d) => d.corporateId === account.id,
      );
      return {
        account: { ...account },
        branding: branding ? { ...branding } : null,
        domains: domains.map((d) => ({ ...d })),
      };
    },
    findBySubdomain: async (subdomain) => {
      const domain = Array.from(this.corporateDomainRows.values()).find(
        (d) => d.subdomain.toLowerCase() === subdomain.toLowerCase(),
      );
      if (!domain) return null;
      const account = this.corporateAccountRows.get(domain.corporateId);
      if (!account || !account.isActive) return null;
      const branding = this.corporateBrandingRows.get(account.id) ?? null;
      const domains = Array.from(this.corporateDomainRows.values()).filter(
        (d) => d.corporateId === account.id,
      );
      return {
        account: { ...account },
        branding: branding ? { ...branding } : null,
        domains: domains.map((d) => ({ ...d })),
      };
    },
    findByDomain: async (customDomain) => {
      const domain = Array.from(this.corporateDomainRows.values()).find(
        (d) => d.customDomain?.toLowerCase() === customDomain.toLowerCase(),
      );
      if (!domain) return null;
      const account = this.corporateAccountRows.get(domain.corporateId);
      if (!account || !account.isActive) return null;
      const branding = this.corporateBrandingRows.get(account.id) ?? null;
      const domains = Array.from(this.corporateDomainRows.values()).filter(
        (d) => d.corporateId === account.id,
      );
      return {
        account: { ...account },
        branding: branding ? { ...branding } : null,
        domains: domains.map((d) => ({ ...d })),
      };
    },
    createAccount: async (data) => {
      const id = data.id ?? randomUUID();
      const now = new Date();
      const row: CorporateAccountRow = {
        id,
        slug: data.slug,
        legalName: data.legalName,
        cacRcNumber: data.cacRcNumber,
        industry: data.industry,
        headOfficeAddress: data.headOfficeAddress,
        primaryContactName: data.primaryContactName,
        primaryContactEmail: data.primaryContactEmail,
        primaryContactPhone: data.primaryContactPhone,
        billingTier: data.billingTier ?? 'STANDARD',
        isActive: true,
        billingCycleDays: data.billingCycleDays ?? NEW_TENANT_DEFAULT_CYCLE_DAYS,
        billingAnchorAt: now,
        paymentTermsDays: data.paymentTermsDays ?? 7,
        creditLimitKobo: data.creditLimitKobo ?? null,
        billingSuspendedAt: null,
        billingSuspendedReason: null,
        createdAt: now,
        updatedAt: now,
      };
      this.corporateAccountRows.set(id, row);
      return { ...row };
    },
    setBranding: async (corporateId, branding) => {
      const now = new Date();
      const row: CorporateBrandingRow = {
        corporateId,
        logoUrl: branding.logoUrl,
        primaryColor: branding.primaryColor ?? '#E31837',
        secondaryColor: branding.secondaryColor ?? '#1E1E1E',
        portalTitle: branding.portalTitle,
        welcomeMessage: branding.welcomeMessage ?? null,
        updatedAt: now,
      };
      this.corporateBrandingRows.set(corporateId, row);
      return { ...row };
    },
    addDomain: async (corporateId, domain) => {
      const id = domain.id ?? randomUUID();
      const now = new Date();
      const row: CorporateDomainRow = {
        id,
        corporateId,
        subdomain: domain.subdomain,
        customDomain: domain.customDomain ?? null,
        emailDomain: domain.emailDomain,
        isVerified: domain.isVerified ?? false,
        createdAt: now,
      };
      this.corporateDomainRows.set(id, row);
      return { ...row };
    },
    addMember: async (data) => {
      const id = data.id ?? randomUUID();
      const now = new Date();
      const row: CorporateMemberRow = {
        id,
        corporateId: data.corporateId,
        userId: data.userId,
        role: data.role ?? 'EMPLOYEE',
        costCenterId: data.costCenterId ?? null,
        workEmail: data.workEmail ?? null,
        isActive: true,
        createdAt: now,
      };
      this.corporateMemberRows.set(id, row);
      return { ...row };
    },
    listMembers: async (corporateId) => {
      return Array.from(this.corporateMemberRows.values())
        .filter((m) => m.corporateId === corporateId && m.isActive)
        .map((m) => ({ ...m }));
    },
    listMembersWithDetails: async (corporateId) => {
      const members = Array.from(this.corporateMemberRows.values())
        .filter((m) => m.corporateId === corporateId && m.isActive)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

      return members.map((m) => {
        const user = this.userRows.get(m.userId);
        const driverName = user
          ? [user.firstName, user.lastName].filter(Boolean).join(' ').trim()
          : '';
        const costCenter = m.costCenterId
          ? this.corporateCostCenterRows.get(m.costCenterId)
          : undefined;
        return {
          id: m.id,
          userId: m.userId,
          driverName:
            driverName || (m.workEmail ? m.workEmail.split('@')[0] : null) || 'Corporate Staff',
          workEmail: m.workEmail,
          role: m.role,
          costCenterName: costCenter?.name ?? null,
          isActive: m.isActive,
          createdAt: m.createdAt.toISOString(),
        };
      });
    },
    findMember: async (corporateId, userId) => {
      const member = Array.from(this.corporateMemberRows.values()).find(
        (m) => m.corporateId === corporateId && m.userId === userId && m.isActive,
      );
      return member ? { ...member } : null;
    },
    findTenantsForUser: async (userId, email) => {
      const results: Array<{ slug: string; name: string; role: string }> = [];
      const seen = new Set<string>();

      // 1. Direct active memberships
      const members = Array.from(this.corporateMemberRows.values()).filter(
        (m) => m.userId === userId && m.isActive,
      );
      for (const m of members) {
        const acc = this.corporateAccountRows.get(m.corporateId);
        if (acc && acc.isActive && !seen.has(acc.slug)) {
          seen.add(acc.slug);
          results.push({ slug: acc.slug, name: acc.legalName, role: m.role });
        }
      }

      // 2. Email domain auto-linking (e.g. oluwaseun.adeleye@sellytichq.com or @sellyticshq.com)
      if (email && email.includes('@')) {
        const emailDomain = email.split('@')[1]?.toLowerCase().trim();
        const baseDomain = emailDomain?.replace(/\.(com|ng|io|org|co)$/, '');
        if (emailDomain) {
          for (const d of this.corporateDomainRows.values()) {
            const matchesDomain =
              d.emailDomain.toLowerCase() === emailDomain ||
              d.emailDomain.toLowerCase().replace(/s(?=hq)/, '') ===
                emailDomain.replace(/s(?=hq)/, '') ||
              d.customDomain?.toLowerCase() === emailDomain;
            if (matchesDomain) {
              const acc = this.corporateAccountRows.get(d.corporateId);
              if (acc && acc.isActive && !seen.has(acc.slug)) {
                seen.add(acc.slug);
                const isContact = acc.primaryContactEmail.toLowerCase() === email.toLowerCase();
                const role = isContact ? 'CORP_ADMIN' : 'EMPLOYEE';
                // Auto link membership
                const existing = Array.from(this.corporateMemberRows.values()).find(
                  (m) => m.corporateId === acc.id && m.userId === userId,
                );
                if (!existing) {
                  const mId = `mem-${userId.slice(0, 8)}-${acc.slug}`;
                  this.corporateMemberRows.set(mId, {
                    id: mId,
                    corporateId: acc.id,
                    userId,
                    role,
                    costCenterId: null,
                    workEmail: email,
                    isActive: true,
                    createdAt: new Date(),
                  });
                }
                results.push({ slug: acc.slug, name: acc.legalName, role });
              }
            }
          }

          // Fallback: match corporateAccount directly
          for (const acc of this.corporateAccountRows.values()) {
            if (!acc.isActive || seen.has(acc.slug)) continue;
            const contactDomain = acc.primaryContactEmail?.split('@')[1]?.toLowerCase().trim();
            const isMatch =
              acc.primaryContactEmail?.toLowerCase() === email.toLowerCase() ||
              contactDomain === emailDomain ||
              acc.slug.toLowerCase() === baseDomain ||
              acc.slug.toLowerCase().replace(/s(?=hq)/, '') ===
                (baseDomain || '').replace(/s(?=hq)/, '');

            if (isMatch) {
              seen.add(acc.slug);
              const isContact = acc.primaryContactEmail?.toLowerCase() === email.toLowerCase();
              const role = isContact ? 'CORP_ADMIN' : 'EMPLOYEE';
              const mId = `mem-${userId.slice(0, 8)}-${acc.slug}`;
              this.corporateMemberRows.set(mId, {
                id: mId,
                corporateId: acc.id,
                userId,
                role,
                costCenterId: null,
                workEmail: email,
                isActive: true,
                createdAt: new Date(),
              });
              results.push({ slug: acc.slug, name: acc.legalName, role });
            }
          }
        }
      }
      return results;
    },
    updateAccount: async (id, data) => {
      const existing = this.corporateAccountRows.get(id);
      if (!existing) throw new Error(`Corporate account ${id} not found`);
      const updated: CorporateAccountRow = {
        ...existing,
        ...data,
        updatedAt: new Date(),
      };
      this.corporateAccountRows.set(id, updated);
      return { ...updated };
    },
    updateBranding: async (corporateId, branding) => {
      const existing = this.corporateBrandingRows.get(corporateId);
      const now = new Date();
      const updated: CorporateBrandingRow = existing
        ? {
            ...existing,
            ...branding,
            updatedAt: now,
          }
        : {
            corporateId,
            logoUrl: branding.logoUrl ?? `https://avatar.vercel.sh/${corporateId}.png`,
            primaryColor: branding.primaryColor ?? '#E31837',
            secondaryColor: branding.secondaryColor ?? '#1E1E1E',
            portalTitle: branding.portalTitle ?? 'Corporate Portal',
            welcomeMessage: branding.welcomeMessage ?? null,
            updatedAt: now,
          };
      this.corporateBrandingRows.set(corporateId, updated);
      return { ...updated };
    },
    updateEmailDomain: async (corporateId, emailDomain) => {
      for (const [id, d] of this.corporateDomainRows.entries()) {
        if (d.corporateId === corporateId) {
          const updated = { ...d, emailDomain };
          this.corporateDomainRows.set(id, updated);
          return { ...updated };
        }
      }
      return null;
    },
    listFleetDrivers: async (corporateId) => {
      return Array.from(this.corporateFleetDriverRows.values())
        .filter((d) => d.corporateId === corporateId && d.isActive)
        .map((d) => ({ ...d }));
    },
    createFleetDriver: async (data) => {
      const id = data.id ?? randomUUID();
      const now = new Date();
      const row: CorporateFleetDriverRow = {
        id,
        corporateId: data.corporateId,
        driverName: data.driverName,
        phone: data.phone,
        vehiclePlate: data.vehiclePlate ?? null,
        joinCode: data.joinCode,
        approvalStatus: 'PENDING_APPROVAL',
        userId: null,
        isActive: true,
        createdAt: now,
        updatedAt: now,
      };
      this.corporateFleetDriverRows.set(id, row);
      return { ...row };
    },
    findFleetDriverByCode: async (joinCode) => {
      const driver = Array.from(this.corporateFleetDriverRows.values()).find(
        (d) => d.joinCode.toUpperCase() === joinCode.toUpperCase() && d.isActive,
      );
      if (!driver) return null;
      const corporate = this.corporateAccountRows.get(driver.corporateId);
      if (!corporate) return null;
      return {
        ...driver,
        corporate: { ...corporate },
      };
    },
    updateFleetDriverStatus: async (driverId, status, userId) => {
      const existing = this.corporateFleetDriverRows.get(driverId);
      if (!existing) throw new Error(`Fleet driver ${driverId} not found`);
      const updated: CorporateFleetDriverRow = {
        ...existing,
        approvalStatus: status,
        userId: userId !== undefined ? userId : existing.userId,
        updatedAt: new Date(),
      };
      this.corporateFleetDriverRows.set(driverId, updated);
      return { ...updated };
    },
    updateFleetDriver: async (corporateId, driverId, patch) => {
      const existing = this.corporateFleetDriverRows.get(driverId);
      if (!existing || existing.corporateId !== corporateId) {
        throw new Error(`Fleet driver ${driverId} not found`);
      }
      const updated: CorporateFleetDriverRow = {
        ...existing,
        ...(patch.driverName !== undefined && { driverName: patch.driverName }),
        ...(patch.phone !== undefined && { phone: patch.phone }),
        ...(patch.vehiclePlate !== undefined && { vehiclePlate: patch.vehiclePlate }),
        ...(patch.approvalStatus !== undefined && { approvalStatus: patch.approvalStatus }),
        ...(patch.isActive !== undefined && { isActive: patch.isActive }),
        ...(patch.userId !== undefined && { userId: patch.userId }),
        updatedAt: new Date(),
      };
      this.corporateFleetDriverRows.set(driverId, updated);
      return { ...updated };
    },
    recordBooking: async (data) => {
      const account = this.corporateAccountRows.get(data.corporateId);
      if (!account) throw new Error(`Corporate account ${data.corporateId} not found`);
      const period = data.billingPeriod ?? resolveBillingPeriod(account).periodKey;
      const serviceFee = data.serviceFeeKobo ?? 0;
      const vat = data.vatKobo ?? Math.round(data.amountKobo * 0.075);
      const row: CorporateBookingRow = {
        id: data.id ?? randomUUID(),
        corporateId: data.corporateId,
        bookingId: data.bookingId,
        driverUserId: data.driverUserId,
        costCenterId: data.costCenterId ?? null,
        workEmail: data.workEmail ?? null,
        companyName: data.companyName ?? null,
        amountKobo: data.amountKobo,
        serviceFeeKobo: serviceFee,
        vatKobo: vat,
        billingPeriod: period,
        status: data.status ?? 'ACCRUED',
        invoicedAt: null,
        createdAt: new Date(),
      };
      this.corporateBookingRows.set(row.id, row);
      return { ...row };
    },
    findBookingAttribution: async (bookingId) => {
      const row = Array.from(this.corporateBookingRows.values()).find(
        (b) => b.bookingId === bookingId,
      );
      return row ? { corporateId: row.corporateId } : null;
    },
    chargeOverstayToEmployer: async (bookingId, overstayAmountKobo) => {
      const row = Array.from(this.corporateBookingRows.values()).find(
        (b) => b.bookingId === bookingId,
      );
      if (!row) return null;
      row.amountKobo += overstayAmountKobo;
      row.vatKobo += Math.round(overstayAmountKobo * 0.075);
      row.status = 'ACCRUED';
      return { ...row };
    },
    listBookings: async (corporateId, options) => {
      let items = Array.from(this.corporateBookingRows.values()).filter(
        (b) => b.corporateId === corporateId,
      );
      if (options?.status) {
        items = items.filter((b) => b.status === options.status);
      }
      if (options?.billingPeriod) {
        items = items.filter((b) => b.billingPeriod === options.billingPeriod);
      }
      items.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      const offset = options?.offset ?? 0;
      const limit = options?.limit ?? 50;
      const sliced = items.slice(offset, offset + limit);

      const results: CorporateBookingItem[] = [];
      for (const r of sliced) {
        const booking = await this.bookings.find(r.bookingId);
        const lot = booking ? this.lotRows.get(booking.lotId) : undefined;
        const user = this.userRows.get(r.driverUserId);
        const driverName = user
          ? [user.firstName, user.lastName].filter(Boolean).join(' ').trim()
          : r.workEmail
            ? r.workEmail.split('@')[0]
            : 'Corporate Driver';
        const costCenter = r.costCenterId
          ? this.corporateCostCenterRows.get(r.costCenterId)
          : undefined;

        results.push({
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
          status: r.status,
          createdAt: r.createdAt.toISOString(),
          bookingCode: booking?.code,
          lotName: lot?.name ?? 'Parkly Lot',
          product: booking?.product,
          startsAt: booking?.startAt?.toISOString(),
          endsAt: booking?.endAt?.toISOString(),
          driverName: driverName || 'Corporate Driver',
          vehiclePlate: booking?.plateNorm,
          costCenterName: costCenter?.name ?? 'General Operations',
        });
      }
      return results;
    },
    getFinanceSummary: async (corporateId, billingPeriod) => {
      const account = this.corporateAccountRows.get(corporateId);
      const fallback = { billingCycleDays: 0, billingAnchorAt: new Date() };
      const period = billingPeriod ?? resolveBillingPeriod(account ?? fallback).periodKey;
      const bookings = Array.from(this.corporateBookingRows.values()).filter(
        (b) => b.corporateId === corporateId && b.billingPeriod === period,
      );

      let subtotalKobo = 0;
      let serviceFeeKobo = 0;
      let vatKobo = 0;
      const uniqueDrivers = new Set<string>();
      const spendByCostCenter = new Map<string, { spend: number; count: number }>();

      for (const b of bookings) {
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

      const allCostCenters = Array.from(this.corporateCostCenterRows.values()).filter(
        (c) => c.corporateId === corporateId && c.isActive,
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

      return {
        billingPeriod: period,
        totalSpendKobo: subtotalKobo + vatKobo,
        subtotalKobo,
        serviceFeeKobo,
        vatKobo,
        totalBookings: bookings.length,
        activeDrivers: uniqueDrivers.size,
        costCenterBreakdown,
      };
    },
    listTenantBillingSummaries: async (billingPeriod) => {
      const accounts = Array.from(this.corporateAccountRows.values()).filter((a) => a.isActive);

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
      const emptyBucket = (): Bucket => ({
        accruedCount: 0,
        accruedAmountKobo: 0,
        invoicedCount: 0,
        invoicedAmountKobo: 0,
        paidCount: 0,
        paidAmountKobo: 0,
        drivers: new Set<string>(),
        lastBookingAt: null,
      });

      const allBookings = Array.from(this.corporateBookingRows.values());

      return accounts
        .map((a) => {
          const period = billingPeriod ?? resolveBillingPeriod(a).periodKey;
          const bucket = emptyBucket();
          let outstandingKobo = 0;

          for (const b of allBookings) {
            if (b.corporateId !== a.id) continue;
            if (b.status === 'ACCRUED' || b.status === 'INVOICED') {
              outstandingKobo += b.amountKobo + b.vatKobo;
            }
            if (b.billingPeriod !== period) continue;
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

          return {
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
          };
        })
        .sort((a, b) => b.accruedAmountKobo - a.accruedAmountKobo);
    },
    markBookingsInvoiced: async (corporateId, billingPeriod) => {
      let count = 0;
      let amountKobo = 0;
      for (const b of this.corporateBookingRows.values()) {
        if (
          b.corporateId === corporateId &&
          b.billingPeriod === billingPeriod &&
          b.status === 'ACCRUED'
        ) {
          b.status = 'INVOICED';
          b.invoicedAt = new Date();
          count += 1;
          amountKobo += b.amountKobo + b.vatKobo;
        }
      }
      return { count, amountKobo };
    },
    markBookingsPaid: async (corporateId, billingPeriod) => {
      let count = 0;
      let amountKobo = 0;
      for (const b of this.corporateBookingRows.values()) {
        if (
          b.corporateId === corporateId &&
          b.billingPeriod === billingPeriod &&
          b.status === 'INVOICED'
        ) {
          b.status = 'PAID';
          count += 1;
          amountKobo += b.amountKobo + b.vatKobo;
        }
      }
      return { count, amountKobo };
    },
    findUnattributedMemberBookings: async (corporateId) => {
      const members = Array.from(this.corporateMemberRows.values()).filter(
        (m) => m.corporateId === corporateId && m.isActive,
      );
      if (members.length === 0) return [];
      const memberByUser = new Map(members.map((m) => [m.userId, m]));
      const attributedBookingIds = new Set(
        Array.from(this.corporateBookingRows.values()).map((cb) => cb.bookingId),
      );
      const billable = new Set(['CONFIRMED', 'CHECKED_IN', 'COMPLETED']);

      return this.booking.bookingRows
        .filter(
          (b) =>
            memberByUser.has(b.driverId) &&
            billable.has(b.status) &&
            !attributedBookingIds.has(b.id),
        )
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .map((b) => {
          const member = memberByUser.get(b.driverId);
          const user = this.userRows.get(b.driverId);
          const driverFullName = user
            ? [user.firstName, user.lastName].filter(Boolean).join(' ').trim()
            : '';
          const lot = this.lotRows.get(b.lotId);
          return {
            bookingId: b.id,
            driverUserId: b.driverId,
            driverName: driverFullName || 'Corporate Driver',
            workEmail: member?.workEmail ?? null,
            vehiclePlate: b.plateNorm,
            lotName: lot?.name,
            bookingCode: b.code,
            startsAt: b.startAt.toISOString(),
            endsAt: b.endAt.toISOString(),
            priceKobo: b.priceKobo,
            serviceFeeKobo: b.serviceFeeKobo,
            status: b.status,
            createdAt: b.createdAt.toISOString(),
          };
        });
    },
    backfillMemberBookings: async (corporateId, companyName) => {
      const members = Array.from(this.corporateMemberRows.values()).filter(
        (m) => m.corporateId === corporateId && m.isActive,
      );
      const costCenterByUser = new Map(members.map((m) => [m.userId, m.costCenterId]));
      const account = this.corporateAccountRows.get(corporateId);
      if (!account) throw new Error(`Corporate account ${corporateId} not found`);
      const unattributed = await this.corporate.findUnattributedMemberBookings(corporateId);

      let count = 0;
      let amountKobo = 0;
      for (const b of unattributed) {
        const billingPeriod = resolveBillingPeriod(account, new Date(b.createdAt)).periodKey;
        const vatKobo = Math.round(b.priceKobo * 0.075);
        await this.corporate.recordBooking({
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
      }
      return { count, amountKobo };
    },
    updateBillingSettings: async (corporateId, patch) => {
      const existing = this.corporateAccountRows.get(corporateId);
      if (!existing) throw new Error(`Corporate account ${corporateId} not found`);
      const updated: CorporateAccountRow = {
        ...existing,
        ...(patch.billingCycleDays !== undefined && {
          billingCycleDays: patch.billingCycleDays,
          billingAnchorAt: new Date(),
        }),
        ...(patch.paymentTermsDays !== undefined && { paymentTermsDays: patch.paymentTermsDays }),
        ...(patch.creditLimitKobo !== undefined && { creditLimitKobo: patch.creditLimitKobo }),
        updatedAt: new Date(),
      };
      this.corporateAccountRows.set(corporateId, updated);
      return { ...updated };
    },
    suspendBilling: async (corporateId, reason = 'MANUAL') => {
      const existing = this.corporateAccountRows.get(corporateId);
      if (!existing) throw new Error(`Corporate account ${corporateId} not found`);
      const updated: CorporateAccountRow = {
        ...existing,
        billingSuspendedAt: new Date(),
        billingSuspendedReason: reason,
        updatedAt: new Date(),
      };
      this.corporateAccountRows.set(corporateId, updated);
      return { ...updated };
    },
    reactivateBilling: async (corporateId) => {
      const existing = this.corporateAccountRows.get(corporateId);
      if (!existing) throw new Error(`Corporate account ${corporateId} not found`);
      const updated: CorporateAccountRow = {
        ...existing,
        billingSuspendedAt: null,
        billingSuspendedReason: null,
        updatedAt: new Date(),
      };
      this.corporateAccountRows.set(corporateId, updated);
      return { ...updated };
    },
    getBillingEligibility: async (corporateId, incomingAmountKobo, at = new Date()) => {
      const account = this.corporateAccountRows.get(corporateId);
      if (!account) throw new Error(`Corporate account ${corporateId} not found`);
      const { periodKey, periodStart, periodEnd } = resolveBillingPeriod(account, at);

      const outstandingKobo = Array.from(this.corporateBookingRows.values())
        .filter(
          (b) =>
            b.corporateId === corporateId && (b.status === 'ACCRUED' || b.status === 'INVOICED'),
        )
        .reduce((sum, b) => sum + b.amountKobo + b.vatKobo, 0);

      if (account.billingSuspendedAt) {
        return {
          eligible: false,
          reason: account.billingSuspendedReason ?? ('MANUAL' as CorporateBillingSuspensionReason),
          outstandingKobo,
          limitKobo: account.creditLimitKobo,
          periodKey,
          periodStart,
          periodEnd,
        };
      }

      const termsMs = account.paymentTermsDays * 24 * 60 * 60 * 1000;
      const isOverdue = Array.from(this.corporateBookingRows.values()).some(
        (b) =>
          b.corporateId === corporateId &&
          b.status === 'INVOICED' &&
          b.invoicedAt &&
          at.getTime() - b.invoicedAt.getTime() > termsMs,
      );
      if (isOverdue) {
        const updated: CorporateAccountRow = {
          ...account,
          billingSuspendedAt: at,
          billingSuspendedReason: 'OVERDUE_INVOICE',
        };
        this.corporateAccountRows.set(corporateId, updated);
        return {
          eligible: false,
          reason: 'OVERDUE_INVOICE' as CorporateBillingSuspensionReason,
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
          reason: 'CREDIT_LIMIT_EXCEEDED' as CorporateBillingSuspensionReason,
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
    },
  };

  private mustFile(id: string) {
    const f = this.fileRows.get(id);
    if (!f) throw new Error(`no file ${id}`);
    return f;
  }

  private mustUser(id: string) {
    const u = this.userRows.get(id);
    if (!u) throw new Error(`no user ${id}`);
    return u;
  }

  private clearDefault(userId: string) {
    for (const v of this.vehicleRows) if (v.userId === userId) v.isDefault = false;
  }

  private copy<T extends object>(row: T | undefined): T | null {
    return row ? { ...row } : null;
  }

  /** The listing gate, as the SQL in DrizzleStore applies it. */
  private live(l: LotRow, today: string): LiveLotRow | null {
    const op = this.operatorRows.get(l.operatorId);
    const listable =
      l.status === 'LIVE' &&
      op?.status === 'ACTIVE' &&
      op.kybStatus === 'APPROVED' &&
      this.permitRows.some(
        (p) => p.lotId === l.id && p.status === 'APPROVED' && p.expiresAt > today,
      ) &&
      this.verificationRows.some(
        (v) => v.lotId === l.id && v.status === 'APPROVED' && v.validUntil > today,
      );
    return listable && op
      ? {
          ...l,
          location: { ...l.location },
          operatorName: op.tradingName,
          commissionBps: op.commissionBps,
        }
      : null;
  }

  private member(m: MemberRow): MemberRow {
    return {
      id: m.id,
      operatorId: m.operatorId,
      userId: m.userId,
      role: m.role,
      lotIds: [...m.lotIds],
      status: m.status,
      inviteeName: m.inviteeName,
      inviteExpiresAt: m.inviteExpiresAt,
      invitedBy: m.invitedBy,
      acceptedAt: m.acceptedAt,
      createdAt: m.createdAt,
    };
  }

  private copyVerification(v: VerificationRow): VerificationRow {
    return { ...v, gps: v.gps && { ...v.gps }, items: v.items.map((i) => ({ ...i })) };
  }

  /** Review from SUBMITTED / IN_REVIEW only, like the conditional UPDATE in Postgres. */
  private decide<T extends { id: string; status: string }>(
    rows: T[],
    id: string,
    patch: Partial<T>,
  ): T {
    const row = rows.find((r) => r.id === id);
    if (!row || (row.status !== 'SUBMITTED' && row.status !== 'IN_REVIEW'))
      throw new StaleVersionError();
    Object.assign(row, patch);
    return { ...row };
  }
}

/** Great-circle distance in metres; PostGIS geography distance in DrizzleStore. */
function haversineM(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_008.8 * Math.asin(Math.sqrt(h));
}

function strip(v: VehicleRow & { deleted: boolean; seq: number }): VehicleRow {
  const { deleted: _d, seq: _s, ...rest } = v;
  return rest;
}

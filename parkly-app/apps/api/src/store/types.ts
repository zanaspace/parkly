import type {
  CorporateBookingItem,
  CorporateBookingStatus,
  CorporateFinanceSummary,
  CorporateMemberDetail,
  CorporateTenantBillingSummary,
  CorporateUnattributedBooking,
  MonthlyStatement,
  OperatorEarningsReport,
  PlatformEarningsReport,
} from '@parkly/contracts';
import type { RoleGrant } from '@parkly/domain/authz';
import type { IncidentCategory, IncidentSeverity, IncidentStatus } from '@parkly/domain/incident';
import type { BookingStatus, ConfirmDecision, PaymentStatus } from '@parkly/domain/booking';
import type { PassStatus } from '@parkly/domain/pass';
import type { VerificationMethod, VerificationStatus } from '@parkly/domain/verification';
import type { Bucket, VerifiedCharge } from '../providers/index.js';

/**
 * Everything the API reads or writes in Postgres goes through this interface.
 * Production: DrizzleStore. Route tests: MemoryStore (same behaviour, no DB).
 * Scoping rules live in the callers' `can()` checks and in each method's
 * userId/operatorId parameters (doc 05 §5.2 rule 2).
 */

export type UserStatus = 'ACTIVE' | 'LOCKED' | 'SUSPENDED' | 'PENDING_DELETION' | 'DELETED';
export type ConsentType = 'TERMS' | 'PRIVACY' | 'MARKETING' | 'LOCATION' | 'OPERATOR_AGREEMENT';
export type Platform = 'ANDROID' | 'IOS' | 'WEB' | 'PWA';

/** A stored receipt (FR-BOOK-009); `content` is the frozen receipt body. */
export type ReceiptRow = {
  bookingId: string;
  operatorId: string;
  number: string;
  revision: number;
  issuedAt: Date;
  revisedAt: Date;
  content: unknown;
};

export type NotificationStatus = 'PENDING' | 'SENT' | 'FAILED' | 'SKIPPED';

/** One queued notification (ADR 0020). `payload` is the event the templates render. */
export type NotificationRow = {
  id: string;
  userId: string;
  bookingId: string | null;
  eventKey: string;
  dedupeKey: string;
  payload: unknown;
  status: NotificationStatus;
  channelsDone: string[];
  attempts: number;
  nextAttemptAt: Date;
  lastError: string | null;
  sentAt: Date | null;
};

/** A booking due a reminder or a no-show notice that hasn't been queued yet. */
export type ReminderCandidate = {
  kind: 'START' | 'END' | 'NO_SHOW';
  bookingId: string;
  driverId: string;
  bookingCode: string;
  lotName: string;
  startAt: Date;
  endAt: Date;
};

export type UserRow = {
  id: string;
  firstName: string | null;
  lastName: string | null;
  phoneLast4: string | null;
  status: UserStatus;
  marketingOptIn: boolean;
  isVerifiedDriver?: boolean;
  verifiedAt?: Date | null;
};

export type DriverVerificationRow = {
  id: string;
  userId: string;
  method: VerificationMethod;
  status: VerificationStatus;
  provider: 'DOJAH' | 'FAKE';
  providerReference: string;
  idNumberEnc: string;
  idNumberHash: Buffer;
  maskedIdNumber: string;
  verifiedName: string | null;
  dateOfBirthEnc: string | null;
  rejectionReason: string | null;
  verifiedAt: Date | null;
  createdAt: Date;
};

export type CapacityBlockRow = {
  id: string;
  lotId: string;
  startsAt: Date;
  endsAt: Date;
  blockedBays: number;
  reason: string;
  createdBy: string | null;
  createdAt: Date;
};

export type PassRow = {
  id: string;
  code: string;
  driverId: string;
  vehicleId: string;
  plateNorm: string;
  lotId: string;
  periodStart: string;
  periodEnd: string;
  startsAt: Date;
  endsAt: Date;
  status: PassStatus;
  holdExpiresAt: Date | null;
  priceKobo: number;
  serviceFeeKobo: number;
  totalKobo: number;
  commissionBps: number;
  ratePlanId: string;
  pricingBreakdown: unknown;
  swapsUsed: number;
  lastReminderDays: number | null;
  renewedFromPassId: string | null;
  source: 'MOBILE' | 'WEB' | 'ADMIN';
  createdAt: Date;
};

export type NewPass = Omit<
  PassRow,
  'status' | 'totalKobo' | 'swapsUsed' | 'lastReminderDays' | 'createdAt'
> & {
  holdExpiresAt: Date;
};

export type PassWaitlistRow = {
  id: string;
  lotId: string;
  driverId: string;
  desiredStartDate: string;
  status: 'WAITING' | 'NOTIFIED' | 'CONVERTED' | 'EXPIRED';
  notifiedAt: Date | null;
  createdAt: Date;
};

export type VehicleRow = {
  id: string;
  userId: string;
  plateRaw: string;
  plateNorm: string;
  make: string | null;
  model: string | null;
  colour: string | null;
  isDefault: boolean;
};

export type FileRow = {
  id: string;
  bucket: Bucket;
  path: string;
  dataClass: 'C1' | 'C2' | 'C3' | 'C4';
  retentionPolicy: string;
  ownerEntityType: string;
  ownerEntityId: string;
  uploadedBy: string | null;
  status: 'PENDING' | 'VERIFIED' | 'REJECTED';
  mime: string;
  sizeBytes: number;
  sha256: Buffer;
  rejectionReason: string | null;
  verifiedAt: Date | null;
  /** Set by the caller from its clock: the upload window is measured from it. */
  createdAt: Date;
};

export type OperatorType = 'HOTEL' | 'OFFICE' | 'COMMERCIAL_LOT' | 'EVENT_CENTRE' | 'OTHER';

/** `*Enc` fields hold app-level ciphertext (FieldCrypto); the store never sees plaintext. */
export type OperatorDetails = {
  legalName: string;
  tradingName: string;
  type: OperatorType;
  cacNumberEnc: string | null;
  tinEnc: string | null;
  addressLine: string | null;
  contactEmail: string | null;
  contactPhoneEnc: string | null;
};

export type OperatorRow = OperatorDetails & {
  id: string;
  status: 'ONBOARDING' | 'ACTIVE' | 'SUSPENDED' | 'OFFBOARDED';
  kybStatus: 'NOT_STARTED' | 'SUBMITTED' | 'APPROVED' | 'REJECTED';
  kybSubmittedAt: Date | null;
  kybRejectionReason: string | null;
  commissionBps: number;
  createdAt: Date;
};

export type KybDocumentType = 'CAC_CERT' | 'DIRECTOR_ID' | 'UTILITY_BILL' | 'OTHER';
export type ReviewStatus = 'SUBMITTED' | 'IN_REVIEW' | 'APPROVED' | 'REJECTED';

export type KybDocumentRow = {
  id: string;
  operatorId: string;
  type: KybDocumentType;
  fileId: string;
  status: ReviewStatus;
  rejectionReason: string | null;
  createdAt: Date;
};

/** Doc 06 §3.5: masked number + resolved name; the full number only until the subaccount exists. */
export type PayoutAccountRow = {
  operatorId: string;
  bankCode: string;
  bankName: string;
  accountNumberLast4: string;
  accountName: string;
  pendingAccountNumberEnc: string | null;
  nameMismatch: boolean;
  providerSubaccountCode: string | null;
  status: 'PENDING' | 'VERIFIED' | 'ACTIVE' | 'DISABLED';
  verifiedAt: Date | null;
};

export type LotStatus =
  'DRAFT' | 'PENDING_VERIFICATION' | 'LIVE' | 'PAUSED' | 'SUSPENDED' | 'ARCHIVED';

export type LotFields = {
  type: OperatorType;
  name: string;
  description: string | null;
  addressLine: string;
  area: string | null;
  lga: string | null;
  location: { lat: number; lng: number };
  entranceNotes: string | null;
  capacityTotal: number;
  capacityBookable: number;
  amenities: string[];
  vehicleTypes: string[];
  holdCapPercent?: number;
  freeHoldMinutes?: number;
  maxHoldMinutes?: number;
  requiresVerifiedDriver?: boolean;
};

export type LotRow = LotFields & {
  id: string;
  operatorId: string;
  slug: string;
  status: LotStatus;
  statusReason: string | null;
  /** Drivers may check themselves in with the entrance QR (ADR 0016). */
  selfCheckinEnabled: boolean;
  holdCapPercent: number;
  freeHoldMinutes: number;
  maxHoldMinutes: number;
  requiresVerifiedDriver?: boolean;
  version: number;
  createdAt: Date;
};

/**
 * A lot drivers may see (doc 00 non-negotiable 2): LIVE, operator active with
 * KYB approved, an APPROVED permit and an APPROVED verification both still
 * valid on the Lagos date given.
 */
export type LiveLotRow = LotRow & { operatorName: string; commissionBps: number };

/** `HH:MM` in Africa/Lagos; both null when `is24h`. */
export type OpeningHourRow = {
  weekday: number;
  is24h: boolean;
  opensAt: string | null;
  closesAt: string | null;
};

export type LotPhotoRow = {
  id: string;
  lotId: string;
  fileId: string;
  /** The copy in `lot-photos-public`, made when the photo is approved. */
  publicFileId: string | null;
  sort: number;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  createdAt: Date;
};

export type PermitRow = {
  id: string;
  lotId: string;
  issuer: string;
  permitNumber: string;
  /** YYYY-MM-DD, Lagos calendar days. */
  issuedAt: string;
  expiresAt: string;
  documentFileId: string | null;
  status: 'SUBMITTED' | 'IN_REVIEW' | 'APPROVED' | 'REJECTED' | 'EXPIRED';
  rejectionReason: string | null;
  /** How ops checked it with LASPA (internal). */
  reviewNote: string | null;
  /** The last expiry reminder sent (30/14/7/1 days before), FR-LOT-007. */
  lastReminderDays: number | null;
  createdAt: Date;
};

export type VerificationItemName =
  | 'LASPA_PERMIT'
  | 'GUARD_PRESENCE'
  | 'LIGHTING'
  | 'CCTV'
  | 'ACCESS_CONTROL'
  | 'CAPACITY_COUNT'
  | 'OWNER_IDENTITY'
  | 'ENTRANCE_SIGNAGE'
  | 'FIRE_SAFETY';

export type VerificationItemRow = {
  item: VerificationItemName;
  result: 'PASS' | 'FAIL' | 'NA';
  comment: string | null;
};

export type VerificationRow = {
  id: string;
  lotId: string;
  inspectorUserId: string;
  inspectedAt: Date;
  status: 'SUBMITTED' | 'IN_REVIEW' | 'APPROVED' | 'REJECTED';
  capacityCounted: number;
  gps: { lat: number; lng: number } | null;
  notes: string | null;
  /** YYYY-MM-DD, Lagos calendar day. */
  validUntil: string;
  rejectionReason: string | null;
  items: VerificationItemRow[];
  createdAt: Date;
};

/** Who decided and when; a rejection carries the reason the operator sees. */
export type Review = { reviewerId: string; at: Date };

export type Product = 'HOURLY' | 'DAILY' | 'MONTHLY';

export type RatePlanPrices = {
  hourlyRateKobo: number | null;
  minMinutes: number;
  dailyCapKobo: number | null;
  dailyRateKobo: number | null;
  monthlyRateKobo: number | null;
  /** Hourly plans: overstay price per 15 minutes (ADR 0016); null = hourly ÷ 4. */
  overstayRateKobo?: number | null;
  /** Hourly plans: grace after the end; null = the platform's. */
  overstayGraceMin?: number | null;
};

export type RatePlanRow = RatePlanPrices & {
  id: string;
  lotId: string;
  product: Product;
  status: 'DRAFT' | 'PENDING_APPROVAL' | 'ACTIVE' | 'RETIRED' | 'REJECTED';
  rejectionReason: string | null;
  createdAt: Date;
};

export type MemberRow = {
  id: string;
  operatorId: string;
  /** Null until the invite is accepted. */
  userId: string | null;
  role: 'OWNER' | 'MANAGER' | 'ATTENDANT';
  /** Attendants: lots they work; empty = every lot of the operator. */
  lotIds: string[];
  status: 'INVITED' | 'ACTIVE' | 'REMOVED';
  inviteeName: string | null;
  inviteExpiresAt: Date | null;
  invitedBy: string | null;
  acceptedAt: Date | null;
  createdAt: Date;
};

/** One lot_slot_inventory row (doc 02 §2.5). */
export type SlotRow = {
  lotId: string;
  slotStart: Date;
  capacity: number;
  booked: number;
  held: number;
  passReserved: number;
  blocked: number;
};

export type BookingRow = {
  id: string;
  code: string;
  driverId: string;
  vehicleId: string;
  plateNorm: string;
  lotId: string;
  product: 'HOURLY' | 'DAILY';
  bookingType?: 'RESERVE' | 'PARK_NOW';
  startAt: Date;
  endAt: Date;
  status: BookingStatus;
  holdExpiresAt: Date | null;
  /** When a PARK_NOW confirmed hold began (ADR 0024). */
  holdStartedAt?: Date | null;
  /** Accrued holding fee collected at checkout (ADR 0024). */
  holdingFeeKobo?: number;
  priceKobo: number;
  serviceFeeKobo: number;
  totalKobo: number;
  commissionBps: number;
  ratePlanId: string;
  /** The domain quote lines, as priced when booked. */
  pricingBreakdown: unknown;
  source: 'MOBILE' | 'WEB' | 'ADMIN';
  createdAt: Date;
};

export type NewBooking = Omit<
  BookingRow,
  | 'status'
  | 'totalKobo'
  | 'createdAt'
  | 'holdExpiresAt'
  | 'bookingType'
  | 'holdStartedAt'
  | 'holdingFeeKobo'
> & {
  holdExpiresAt: Date;
  bookingType?: 'RESERVE' | 'PARK_NOW';
  holdStartedAt?: Date | null;
  holdingFeeKobo?: number;
};

export type BookingExtensionRow = {
  id: string;
  bookingId: string;
  /** EXTEND: [booking end, new end). EARLY_START: [new start, booking start) (ADR 0023). */
  kind: 'EXTEND' | 'EARLY_START';
  startAt: Date;
  newEndAt: Date;
  addedMinutes: number;
  priceKobo: number;
  platformAmountKobo: number;
  operatorAmountKobo: number;
  paymentId: string | null;
  status: BookingStatus;
  createdAt: Date;
};

export type PaymentRow = {
  /** Also the provider reference. */
  id: string;
  kind?: 'BOOKING' | 'EXTENSION' | 'OVERSTAY' | 'PASS';
  bookingId: string | null;
  passId?: string | null;
  payerUserId: string;
  provider: 'PAYSTACK' | 'FLUTTERWAVE' | 'FAKE';
  status: PaymentStatus;
  amountKobo: number;
  platformAmountKobo: number;
  operatorAmountKobo: number;
  operatorId: string;
  subaccountCode: string | null;
  authorizationUrl: string | null;
  paidAt: Date | null;
  failureCode: string | null;
  channel?: string | null;
  cardLast4?: string | null;
  cardBrand?: string | null;
  feesKobo?: number | null;
  createdAt: Date;
};

export type NewPayment = Pick<
  PaymentRow,
  | 'id'
  | 'payerUserId'
  | 'provider'
  | 'amountKobo'
  | 'platformAmountKobo'
  | 'operatorAmountKobo'
  | 'operatorId'
  | 'subaccountCode'
> & { kind?: 'BOOKING' | 'EXTENSION' | 'OVERSTAY' | 'PASS' };

export type SettleResult = {
  decision: ConfirmDecision;
  booking: BookingRow;
  payment: PaymentRow;
  /** A refund row created by this settlement; the caller asks the provider for it. */
  refund: { id: string; amountKobo: number } | null;
};

export type RefundRow = {
  id: string;
  paymentId: string;
  amountKobo: number;
  reason:
    | 'DRIVER_CANCEL'
    | 'HOLD_EXPIRED'
    | 'LOT_UNAVAILABLE'
    | 'OPS_GOODWILL'
    | 'DUPLICATE'
    | 'PERMIT_SUSPENSION'
    | 'OTHER';
  status: 'PENDING' | 'SUCCEEDED' | 'FAILED';
  providerRefundId: string | null;
  requestedBy: string | null;
  approvedBy: string | null;
  note: string | null;
  createdAt: Date;
};

export type IdempotencyBegin =
  | { state: 'new' }
  | { state: 'replay'; status: number; body: unknown }
  | { state: 'in_progress' }
  | { state: 'mismatch' };

/** An attendant phone (the `devices` row with operator and lot set). */
export type AttendDeviceRow = {
  id: string;
  userId: string;
  clientDeviceId: string;
  operatorId: string;
  lotId: string;
  approvedAt: Date | null;
  revokedAt: Date | null;
  lastSeenAt: Date;
};

export type ManifestRow = {
  id: string;
  code: string;
  plateNorm: string;
  startAt: Date;
  endAt: Date;
  status: BookingStatus;
  checkedInAt: Date | null;
  checkedOutAt: Date | null;
  driverVerified?: boolean | null;
};

export type AttendEventInput =
  | {
      type: 'CHECK_IN';
      clientEventId: string;
      deviceTime: Date;
      bookingId?: string;
      passId?: string;
      /** SELF: the driver scanned the entrance QR (ADR 0016). */
      method: 'QR' | 'CODE' | 'PLATE' | 'SELF';
      plateSeen: string | null;
      overrideReason: string | null;
    }
  | {
      type: 'CHECK_OUT';
      clientEventId: string;
      deviceTime: Date;
      bookingId?: string;
      passId?: string;
      /** SELF: the driver scanned the entrance QR (ADR 0016). */
      method: 'QR' | 'CODE' | 'PLATE' | 'SELF';
    }
  | { type: 'WALK_IN'; clientEventId: string; deviceTime: Date; delta: 1 | -1 }
  | {
      type: 'ISSUE';
      clientEventId: string;
      deviceTime: Date;
      note: string;
      bookingId: string | null;
      passId?: string | null;
    };

export type AttendEventResult = {
  clientEventId: string;
  result: 'APPLIED' | 'DUPLICATE' | 'CONFLICT' | 'REJECTED';
  reason: string | null;
};

export type StaySummary = {
  checkInAt: Date | null;
  checkOutAt: Date | null;
  overstayMinutes: number;
  overstayAmountKobo: number;
  overstayStatus: 'NONE' | 'DUE' | 'PAID' | 'UNPAID' | 'WAIVED';
};

/** A provider payout as stored (S7 task 3, doc 02 §2.7). */
export type SettlementRow = {
  id: string;
  provider: 'PAYSTACK' | 'FAKE';
  providerSettlementId: string;
  /** Null for Parkly's main account. */
  operatorId: string | null;
  subaccountCode: string | null;
  status: 'PENDING' | 'SETTLED' | 'FAILED' | 'NEEDS_REVIEW';
  amountKobo: number | null;
  grossKobo: number | null;
  feesKobo: number | null;
  settledAt: Date | null;
  raw: Record<string, unknown>;
  reviewReason: string | null;
  ledgerJournalId: string | null;
  postedAt: Date | null;
};

export type SettlementRecord = Omit<SettlementRow, 'id' | 'ledgerJournalId' | 'postedAt'>;

/** Daily reconciliation run per payment provider (doc 02 §2.7). */
export type ReconciliationRunStatus =
  'RUNNING' | 'COMPLETED' | 'COMPLETED_WITH_EXCEPTIONS' | 'FAILED';

export type ReconciliationResult =
  | 'MATCHED'
  | 'MISSING_INTERNAL'
  | 'MISSING_PROVIDER'
  | 'AMOUNT_MISMATCH'
  | 'STATUS_MISMATCH'
  | 'AUTO_FIXED'
  | 'LEDGER_MISSING'
  | 'LEDGER_MISMATCH'
  | 'SETTLEMENT_REVIEW';

export type ReconciliationRunRow = {
  id: string;
  businessDate: string;
  provider: 'PAYSTACK' | 'FLUTTERWAVE' | 'FAKE';
  status: ReconciliationRunStatus;
  totalInternal: number;
  totalProvider: number;
  matchedCount: number;
  mismatchedCount: number;
  startedAt: Date;
  finishedAt: Date | null;
  error: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export type ReconciliationRunRecord = Omit<ReconciliationRunRow, 'id' | 'createdAt' | 'updatedAt'>;

export type ReconciliationItemRow = {
  id: string;
  runId: string;
  paymentId: string | null;
  providerReference: string;
  result: ReconciliationResult;
  details: Record<string, unknown>;
  resolvedBy: string | null;
  resolvedAt: Date | null;
  resolutionNotes: string | null;
  createdAt: Date;
};

export type ReconciliationItemRecord = Omit<
  ReconciliationItemRow,
  'id' | 'runId' | 'resolvedBy' | 'resolvedAt' | 'resolutionNotes' | 'createdAt'
>;

/** FR-OPS-002: filters for an operator's bookings. Times are UTC instants; `to` is exclusive. */
export type OperatorBookingFilter = {
  operatorId: string;
  lotId?: string;
  from: Date;
  to: Date;
  statuses: BookingStatus[];
  /** Keyset: rows strictly after this one in (startAt desc, id desc) order. */
  after?: { startAt: Date; id: string };
  limit: number;
};

/** One booking as the operator sees it (driver: first name and plate only). */
export type OperatorBookingRow = {
  id: string;
  code: string;
  lotId: string;
  lotName: string;
  status: BookingStatus;
  product: 'HOURLY' | 'DAILY';
  startAt: Date;
  endAt: Date;
  plateNorm: string;
  driverFirstName: string | null;
  priceKobo: number;
  totalKobo: number;
  checkInAt: Date | null;
  checkOutAt: Date | null;
  overstayStatus: StaySummary['overstayStatus'];
  overstayAmountKobo: number;
  sessionFlags: string[];
};

export type AttendBatch = {
  id: string;
  deviceId: string;
  lotId: string;
  attendantId: string;
  deviceSentAt: Date;
  receivedAt: Date;
  /**
   * From a phone a manager blocked: every event is kept as REJECTED
   * (DEVICE_REVOKED) for ops to review, and none is applied (gap review G-6).
   */
  quarantine?: boolean;
};

export type AuditEntry = {
  actorUserId: string | null;
  actorRole: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  before?: unknown;
  after?: unknown;
  ipHash: Buffer | null;
  userAgent: string | null;
  requestId: string | null;
};

export type AuditRow = AuditEntry & { id: string; createdAt: Date };

/** A booking for support search (FR-ADM-002): masked driver fields only. */
export type SupportBookingRow = {
  id: string;
  code: string;
  status: BookingStatus;
  lotId: string;
  lotName: string;
  operatorName: string;
  startAt: Date;
  endAt: Date;
  plateNorm: string | null;
  totalKobo: number;
  driverId: string;
  driverFirstName: string | null;
  driverPhoneLast4: string | null;
  driverHasEmail: boolean;
  createdAt: Date;
};

/** One booking status change, for the support timeline. */
export type BookingHistoryRow = {
  from: string | null;
  to: string;
  actor: string;
  reason: string | null;
  at: Date | null;
};

export type Store = {
  users: {
    find(id: string): Promise<UserRow | null>;
    /** Creates the profile if the auth trigger has not (e.g. staff invited before Sprint 1). */
    ensure(
      id: string,
      init: { phoneLast4: string | null },
    ): Promise<{ user: UserRow; created: boolean }>;
    /** Lookup hashes and the encrypted contact copy, from the signed-in identity. */
    setContact(
      id: string,
      contact: {
        phoneHash: Buffer | null;
        emailHash: Buffer | null;
        phoneEnc: string | null;
        emailEnc: string | null;
      },
    ): Promise<void>;
    /** The encrypted contact copy for sending notifications; null for an unknown user. */
    contact(id: string): Promise<{ phoneEnc: string | null; emailEnc: string | null } | null>;
    updateProfile(id: string, patch: { firstName?: string; lastName?: string }): Promise<UserRow>;
    setStatus(id: string, status: UserStatus): Promise<void>;
    setMarketingOptIn(id: string, value: boolean): Promise<void>;
    roles(id: string): Promise<RoleGrant[]>;
    /** Makes the user a driver (no-op if already). Self-service, like phone sign-up. */
    addDriverRole(id: string): Promise<void>;
  };
  consents: {
    add(entry: {
      userId: string;
      type: ConsentType;
      version: string;
      granted: boolean;
      ipHash: Buffer | null;
    }): Promise<void>;
    /** Latest decision per type. */
    latest(
      userId: string,
    ): Promise<Partial<Record<ConsentType, { version: string; granted: boolean }>>>;
  };
  vehicles: {
    list(userId: string): Promise<VehicleRow[]>;
    find(userId: string, id: string): Promise<VehicleRow | null>;
    /** Throws DuplicatePlateError when the normalised plate is already active for this user. */
    create(row: Omit<VehicleRow, 'id'>): Promise<VehicleRow>;
    update(
      userId: string,
      id: string,
      patch: Partial<Pick<VehicleRow, 'make' | 'model' | 'colour'>>,
    ): Promise<VehicleRow>;
    /** Makes this vehicle the only default for the user (atomic). */
    setDefault(userId: string, id: string): Promise<void>;
    /** Soft-deletes; if it was the default, the oldest remaining vehicle becomes default. */
    remove(userId: string, id: string): Promise<void>;
  };
  devices: {
    upsert(row: {
      userId: string;
      clientDeviceId: string;
      platform: Platform;
      appVersion: string | null;
      authSessionId: string | null;
      pushTokenEnc?: string | null;
    }): Promise<void>;
    revokeBySession(userId: string, authSessionId: string): Promise<void>;
    revokeAll(userId: string): Promise<void>;
    /** Encrypted push tokens on the user's signed-in (not revoked) devices. */
    pushTokens(userId: string): Promise<string[]>;
  };
  sessions: {
    /** Ends every Supabase Auth session the user has; access tokens still expire within 15 min. */
    revokeAll(userId: string): Promise<void>;
  };
  dataRequests: {
    /** Throws DsrAlreadyOpenError if one is open. */
    createDeletion(userId: string, dueAt: Date): Promise<{ id: string }>;
    /** Doc 06 section 11: a request to see one's data. Throws DsrAlreadyOpenError if one is open. */
    createAccess(userId: string, dueAt: Date): Promise<{ id: string }>;
    find(id: string): Promise<DataRequestRow | null>;
    /** The person's own requests, newest first. */
    listForUser(userId: string): Promise<DataRequestRow[]>;
    /** Inside the grace period: OPEN deletion → CANCELLED. False when there was none open. */
    cancelDeletion(userId: string, at: Date): Promise<boolean>;
    /** Open deletions whose 30 days are up, oldest first. */
    dueDeletions(now: Date, limit: number): Promise<DataRequestRow[]>;
    /** OPEN → COMPLETED, once. False when it was already closed. */
    complete(id: string, at: Date, exportStoragePath?: string): Promise<boolean>;
    /** Compliance queue, newest first, with who asked (first name only). */
    listAdmin(filter: {
      status?: DataRequestRow['status'];
      type?: DataRequestRow['type'];
      limit: number;
    }): Promise<(DataRequestRow & { userFirstName: string | null; userStatus: UserStatus })[]>;
    /** Completed access requests whose export file is older than `before`. */
    expiredExports(before: Date, limit: number): Promise<{ id: string; path: string }[]>;
    /** The export file was deleted; keep the request, forget the path. */
    clearExport(id: string): Promise<void>;
    /** What stops an account being closed today (doc 06 section 6.1 step 2). */
    obligations(
      userId: string,
      now: Date,
    ): Promise<{ activeBookings: number; unpaidOverstays: number }>;
  };
  /** Doc 06 section 6.1: closing an account for good. */
  erasure: {
    /**
     * In one transaction: anonymises the user, removes their devices, vehicles
     * (kept scrubbed where a booking points at one), notifications and roles,
     * replaces plates on bookings and sessions with a one-way pseudonym, completes
     * the request and appends to erasure_log. Safe to repeat. Null when the user
     * was already erased.
     */
    eraseUser(
      userId: string,
      dsrId: string,
      at: Date,
    ): Promise<{ vehicles: number; bookings: number; notifications: number } | null>;
    /** Doc 06 §7: re-applies erasures from `erasure_log` after a backup restore. */
    reapplyErasures(at: Date): Promise<{ reappliedUsers: number }>;
  };
  /** Doc 06 section 4: purging data kept past its time. Each returns how many rows it removed. */
  retention: {
    purgeIdempotencyKeys(before: Date, limit: number): Promise<number>;
    purgeNotifications(before: Date, limit: number): Promise<number>;
  };
  files: {
    create(row: Omit<FileRow, 'status' | 'rejectionReason' | 'verifiedAt'>): Promise<FileRow>;
    find(id: string): Promise<FileRow | null>;
    /** The stored object passed the checks; mime/size/sha256 describe it as stored (e.g. after re-encoding). */
    markVerified(
      id: string,
      stored: { mime: string; sizeBytes: number; sha256: Buffer },
      at: Date,
    ): Promise<void>;
    markRejected(id: string, reason: string): Promise<void>;
  };
  kybDocuments: {
    create(row: {
      operatorId: string;
      type: KybDocumentType;
      fileId: string;
    }): Promise<KybDocumentRow>;
    /** Newest first, with the stored file's type, size and check status. */
    list(
      operatorId: string,
    ): Promise<
      (KybDocumentRow & { mime: string; sizeBytes: number; fileStatus: FileRow['status'] })[]
    >;
    find(operatorId: string, id: string): Promise<KybDocumentRow | null>;
    /** Deletes the document and marks its file REJECTED (DELETED) so retention can sweep it. */
    remove(operatorId: string, id: string): Promise<void>;
  };
  payoutAccounts: {
    /** One per operator: replaces the previous account (status VERIFIED, no subaccount yet). */
    upsert(
      row: Omit<PayoutAccountRow, 'status' | 'providerSubaccountCode'>,
    ): Promise<PayoutAccountRow>;
    find(operatorId: string): Promise<PayoutAccountRow | null>;
    /** Saved straight after the provider creates it, so a retried approval reuses it. */
    setSubaccount(operatorId: string, code: string): Promise<void>;
    /** S7 task 3: every operator whose payouts go to a provider subaccount. */
    activeSubaccounts(): Promise<{ operatorId: string; subaccountCode: string }[]>;
  };
  lots: {
    /** DRAFT, version 1. Throws SlugTakenError when the slug is in use. */
    create(
      row: LotFields & { operatorId: string; slug: string; createdBy: string },
    ): Promise<LotRow>;
    /** Scoped: another operator's lot is not found. */
    find(operatorId: string, id: string): Promise<LotRow | null>;
    /** Unscoped, for Parkly staff. */
    findById(id: string): Promise<LotRow | null>;
    list(operatorId: string): Promise<(LotRow & { photoCount: number })[]>;
    /** Admin queue across operators, oldest first. */
    listByStatus(
      status: LotStatus,
    ): Promise<
      (LotRow & { photoCount: number; operatorName: string; pendingPriceCount: number })[]
    >;
    /** Optimistic concurrency: throws StaleVersionError unless `version` is current; bumps it. */
    update(
      operatorId: string,
      id: string,
      version: number,
      patch: Partial<LotFields>,
    ): Promise<LotRow>;
    /**
     * Moves the lot only if it is still in `from` (StaleVersionError otherwise);
     * bumps the version. The verified badge follows LIVE.
     */
    setStatus(
      operatorId: string,
      id: string,
      from: LotStatus,
      to: LotStatus,
      reason: string | null,
    ): Promise<LotRow>;
    /** The owner's self check-in switch (ADR 0016); null if the lot is not this operator's. */
    setSelfCheckin(operatorId: string, id: string, enabled: boolean): Promise<LotRow | null>;
    openingHours(lotId: string): Promise<OpeningHourRow[]>;
    openingHoursFor(lotIds: string[]): Promise<(OpeningHourRow & { lotId: string })[]>;
    /** Listable lots within `radiusM` of the point, nearest first. */
    searchLive(q: {
      lat: number;
      lng: number;
      radiusM: number;
      today: string;
      limit: number;
    }): Promise<(LiveLotRow & { distanceM: number })[]>;
    /** Listable lots whose name contains `text` (any case), by name. */
    searchLiveByName(text: string, today: string, limit: number): Promise<LiveLotRow[]>;
    /** A listable lot by id or slug; null when missing or not listable. */
    findLive(idOrSlug: string, today: string): Promise<LiveLotRow | null>;
    /** Replaces the whole week (days left out are closed). */
    setOpeningHours(lotId: string, days: OpeningHourRow[]): Promise<void>;
  };
  permits: {
    create(row: {
      lotId: string;
      permitNumber: string;
      issuedAt: string;
      expiresAt: string;
      documentFileId: string;
      submittedBy: string;
    }): Promise<PermitRow>;
    /** The most recently submitted permit for the lot. */
    latest(lotId: string): Promise<PermitRow | null>;
    find(id: string): Promise<PermitRow | null>;
    /** The APPROVED permit still valid on `today` with the latest expiry. */
    currentApproved(lotId: string, today: string): Promise<PermitRow | null>;
    /** From SUBMITTED or IN_REVIEW only (StaleVersionError otherwise). */
    approve(id: string, review: Review & { note: string }): Promise<PermitRow>;
    reject(id: string, review: Review & { reason: string }): Promise<PermitRow>;
    /**
     * APPROVED permits the daily job must act on (FR-LOT-007): expired on or
     * before `today` (Lagos date), or due a 30/14/7/1-day reminder not yet sent.
     * Soonest expiry first.
     */
    dueForExpiryCheck(today: string, limit: number): Promise<PermitRow[]>;
    /** Records the reminder; never moves backwards (30 → 14 → 7 → 1). */
    markReminded(id: string, days: number): Promise<void>;
    /** APPROVED → EXPIRED; false if it was not APPROVED any more. */
    expire(id: string): Promise<boolean>;
  };
  ratePlans: {
    /** PENDING_APPROVAL; replaces this product's pending change if there is one. */
    submit(
      row: RatePlanPrices & { lotId: string; product: Product; submittedBy: string },
    ): Promise<RatePlanRow>;
    /** ACTIVE and PENDING_APPROVAL plans, HOURLY → DAILY → MONTHLY. */
    current(lotId: string): Promise<RatePlanRow[]>;
    /** The newest REJECTED plan per product (the operator sees why). */
    latestRejected(lotId: string): Promise<RatePlanRow[]>;
    find(id: string): Promise<RatePlanRow | null>;
    /** ACTIVE plans of these lots. */
    activeFor(lotIds: string[]): Promise<RatePlanRow[]>;
    /**
     * PENDING_APPROVAL → ACTIVE from `at` (new bookings only), retiring the
     * product's previous ACTIVE plan in the same transaction. StaleVersionError
     * if it is no longer pending.
     */
    approve(id: string, review: Review): Promise<RatePlanRow>;
    reject(id: string, review: Review & { reason: string }): Promise<RatePlanRow>;
  };
  lotPhotos: {
    create(row: { lotId: string; fileId: string; sort: number }): Promise<LotPhotoRow>;
    /** In display order, with the stored file size. */
    list(lotId: string): Promise<(LotPhotoRow & { sizeBytes: number })[]>;
    find(lotId: string, id: string): Promise<LotPhotoRow | null>;
    findById(id: string): Promise<LotPhotoRow | null>;
    /** Approved photos with their public copy, in display order. */
    publicFor(lotIds: string[]): Promise<{ lotId: string; path: string; sort: number }[]>;
    /** From PENDING only (StaleVersionError otherwise); approval records the public copy. */
    review(
      id: string,
      decision: { status: 'APPROVED'; publicFileId: string } | { status: 'REJECTED' },
      review: Review,
    ): Promise<LotPhotoRow>;
    /** Deletes the photo and marks its file REJECTED (DELETED). */
    remove(lotId: string, id: string): Promise<void>;
  };
  verifications: {
    /** SUBMITTED, with its checklist items. */
    create(
      row: Omit<VerificationRow, 'id' | 'status' | 'rejectionReason' | 'createdAt'>,
    ): Promise<VerificationRow>;
    /** The most recent visit for the lot. */
    latest(lotId: string): Promise<VerificationRow | null>;
    /** The APPROVED visit still valid on `today` with the latest inspection. */
    currentApproved(lotId: string, today: string): Promise<VerificationRow | null>;
    find(id: string): Promise<VerificationRow | null>;
    /**
     * SUBMITTED/IN_REVIEW → APPROVED. In the same transaction a lower count on
     * site replaces the lot's total (and caps what is bookable) — doc 03 §4.1.
     */
    approve(id: string, review: Review): Promise<VerificationRow>;
    reject(id: string, review: Review & { reason: string }): Promise<VerificationRow>;
  };
  members: {
    /** Active members and open invites, oldest first, with the member's profile name. */
    list(
      operatorId: string,
    ): Promise<(MemberRow & { firstName: string | null; lastName: string | null })[]>;
    find(operatorId: string, id: string): Promise<MemberRow | null>;
    /** An ACTIVE member whose user has this phone/email hash, or an unexpired INVITED row for it. */
    findByContact(
      operatorId: string,
      contact: { phoneHash: Buffer | null; emailHash: Buffer | null },
      now: Date,
    ): Promise<MemberRow | null>;
    invite(row: {
      operatorId: string;
      role: 'MANAGER' | 'ATTENDANT';
      lotIds: string[];
      inviteeName: string;
      inviteePhoneHash: Buffer | null;
      inviteeEmailHash: Buffer | null;
      inviteTokenHash: Buffer;
      inviteExpiresAt: Date;
      invitedBy: string;
    }): Promise<MemberRow>;
    findByToken(
      tokenHash: Buffer,
    ): Promise<
      (MemberRow & { inviteePhoneHash: Buffer | null; inviteeEmailHash: Buffer | null }) | null
    >;
    /**
     * INVITED → ACTIVE plus the matching role grant, in one transaction; the
     * token is cleared. MemberExistsError if the user is already an active
     * member; StaleVersionError if the invite is no longer open.
     */
    accept(id: string, userId: string, at: Date): Promise<MemberRow>;
    /** → REMOVED; an active member also loses the role grant. StaleVersionError if already removed. */
    remove(operatorId: string, id: string, at: Date): Promise<MemberRow>;
    /** Lots an attendant may work: their explicit list, or every lot of the operator when empty. */
    attendantLotIds(userId: string): Promise<string[]>;
  };
  bookings: {
    /**
     * `fn_hold_booking` plus the booking's INITIATED payment, in one
     * transaction. Throws BookingHoldError (full, same car, lot not bookable,
     * bad window) or BookingCodeTakenError (retry with a new code).
     */
    hold(
      booking: NewBooking,
      payment: NewPayment,
      at: Date,
    ): Promise<{ booking: BookingRow; payment: PaymentRow }>;
    find(id: string): Promise<BookingRow | null>;
    /** Support looks a booking up by its PK-XXXXXX code. */
    findByCode(code: string): Promise<BookingRow | null>;
    /** Recent bookings across the platform (for admin views), latest first. */
    listRecent(limit?: number): Promise<BookingRow[]>;
    /** Upcoming: live and not yet ended, soonest first. Past: the rest, latest first. */
    listForDriver(
      driverId: string,
      which: 'upcoming' | 'past',
      now: Date,
      limit: number,
    ): Promise<BookingRow[]>;
    /** Active/upcoming bookings for a lot (CONFIRMED or CHECKED_IN or hold, ending after `now`). */
    listUpcomingForLot(lotId: string, now: Date): Promise<BookingRow[]>;
    /** Active PARK_NOW holds for a lot (ADR 0024). */
    activeHoldsCount(lotId: string, now: Date): Promise<number>;
    /**
     * Ends an unpaid hold now (checkout could not start): EXPIRED with the
     * space given back and a SYSTEM history row. No-op unless PENDING_PAYMENT.
     * A payment that never reached the provider (INITIATED) becomes FAILED; one
     * the driver may still complete stays PENDING, so late money is refunded.
     */
    releaseHold(id: string, reason: string, at: Date): Promise<void>;
    holdExtension(
      extension: {
        id: string;
        bookingId: string;
        newEndAt: Date;
        priceKobo: number;
        platformAmountKobo: number;
        operatorAmountKobo: number;
        /** The unpaid hold gives its space back after this (fn_expire_holds). */
        holdExpiresAt: Date;
      },
      payment: NewPayment | null,
      at: Date,
    ): Promise<{ extension: BookingExtensionRow; payment: PaymentRow | null }>;
    /**
     * ADR 0023 stage 2: holds [newStartAt, booking start) for a paid booking whose
     * car is not in (fn_hold_early_start). Same rules as holdExtension: one pending
     * per booking, expiring hold, no clash with the same car's other bookings.
     */
    holdEarlyStart(
      earlyStart: {
        id: string;
        bookingId: string;
        newStartAt: Date;
        priceKobo: number;
        platformAmountKobo: number;
        operatorAmountKobo: number;
        holdExpiresAt: Date;
      },
      payment: NewPayment | null,
      at: Date,
    ): Promise<{ extension: BookingExtensionRow; payment: PaymentRow | null }>;
    /**
     * Gives a pending extension's held space back and closes it (checkout could
     * not start). False when it was not pending. An INITIATED payment becomes FAILED.
     */
    releaseExtension(id: string, status: 'EXPIRED' | 'CANCELLED', at: Date): Promise<boolean>;
    confirmExtension(extensionId: string, paymentId: string | null, at: Date): Promise<BookingRow>;
    findExtension(id: string): Promise<BookingExtensionRow | null>;
    cancel(
      bookingId: string,
      actor: 'DRIVER' | 'ADMIN' | 'SYSTEM',
      actorId: string,
      reason: string,
      refund: {
        amountKobo: number;
        reason:
          | 'DRIVER_CANCEL'
          | 'HOLD_EXPIRED'
          | 'LOT_UNAVAILABLE'
          | 'OPS_GOODWILL'
          | 'DUPLICATE'
          | 'PERMIT_SUSPENSION'
          | 'OTHER';
        refundPriceKobo: number;
        refundServiceFeeKobo: number;
      } | null,
      at: Date,
    ): Promise<{
      booking: BookingRow;
      /** One refund row per paid charge it is split across, newest first (gap review P-8). */
      refunds: { id: string; paymentId: string; amountKobo: number }[];
    }>;
  };
  payments: {
    find(id: string): Promise<PaymentRow | null>;
    latestForBooking(bookingId: string): Promise<PaymentRow | null>;
    listForBooking(bookingId: string): Promise<PaymentRow[]>;
    refundsForBooking(bookingId: string): Promise<RefundRow[]>;
    /**
     * FR-ADM-003: a staff refund without cancelling, split across the booking's
     * booking and extension charges (newest first) with its reversal journal,
     * like a cancellation refund. Throws RefundExceedsError past what's left.
     */
    refundBooking(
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
    ): Promise<{ id: string; paymentId: string; amountKobo: number }[]>;
    create(
      payment: NewPayment & {
        bookingId: string;
        kind: 'BOOKING' | 'EXTENSION' | 'OVERSTAY' | 'PASS';
      },
      at: Date,
    ): Promise<PaymentRow>;
    /** INITIATED → PENDING with the provider's checkout link. */
    checkoutStarted(
      id: string,
      checkout: { authorizationUrl: string; accessCode: string },
      at: Date,
    ): Promise<PaymentRow>;
    /**
     * Applies a verified charge (doc 02 §7.5): locks the payment and its
     * booking, decides with `confirmDecision`, then confirms (slots, history,
     * ledger), fails, refunds or does nothing. Safe to call any number of times.
     */
    settle(id: string, charge: VerifiedCharge, at: Date): Promise<SettleResult>;
    /** Records the provider's id for a refund we asked for. */
    refundRequested(refundId: string, providerRefundId: string): Promise<void>;
    /** Refunds the provider never accepted (no provider id), created before `before`. */
    refundsToRetry(q: {
      before: Date;
      limit: number;
    }): Promise<{ id: string; paymentId: string; amountKobo: number }[]>;
    /**
     * The provider's final word on a refund (refund.processed / refund.failed).
     * Matched by provider id, else the oldest pending refund of that payment.
     * A processed refund moves the payment to PARTIALLY_REFUNDED or REFUNDED.
     * False when no refund matched.
     */
    refundOutcome(o: {
      providerRefundId: string | null;
      paymentId: string;
      status: 'SUCCEEDED' | 'FAILED';
      at: Date;
    }): Promise<boolean>;
    /** Checkouts still open (PENDING) that were started in [from, to): the job asks the provider. */
    unsettled(window: { from: Date; to: Date; limit: number }): Promise<string[]>;
    /**
     * Payments created in [from, to) for daily reconciliation (doc 02 §2.7):
     * created time, as Paystack filters its transactions, so a checkout started
     * before midnight and paid after it falls on the same day on both sides.
     */
    forReconciliation(params: {
      provider: 'PAYSTACK' | 'FLUTTERWAVE' | 'FAKE';
      from: Date;
      to: Date;
    }): Promise<PaymentRow[]>;
  };
  webhooks: {
    /** Stores a provider event once; a repeat of the same dedupe key is `duplicate`. */
    record(event: {
      provider: 'PAYSTACK' | 'FLUTTERWAVE' | 'FAKE';
      dedupeKey: string;
      eventType: string;
      reference: string | null;
      payload: unknown;
      at: Date;
    }): Promise<{ id: string; duplicate: boolean }>;
    finish(
      id: string,
      status: 'PROCESSED' | 'FAILED' | 'IGNORED',
      error: string | null,
      at: Date,
    ): Promise<void>;
    /** charge.success events left PENDING or FAILED, received before `before`, under `maxAttempts`. */
    retryable(q: {
      before: Date;
      maxAttempts: number;
      limit: number;
    }): Promise<{ id: string; reference: string | null }[]>;
  };
  settlements: {
    /**
     * Saves the provider's record by (provider, providerSettlementId), in one
     * transaction with the row locked. A SETTLED row with an amount is posted
     * to the ledger once (doc 02 §2.7). A posted row is never posted again: if
     * the provider later reports it differently it becomes NEEDS_REVIEW.
     */
    record(
      s: SettlementRecord,
      at: Date,
    ): Promise<{ outcome: 'NEW' | 'UPDATED' | 'UNCHANGED'; posted: boolean }>;
    find(
      provider: SettlementRow['provider'],
      providerSettlementId: string,
    ): Promise<SettlementRow | null>;
    /** Payouts held for review and still open (reconciliation review item 7). */
    needingReview(limit: number): Promise<SettlementRow[]>;
  };
  reconciliation: {
    /**
     * Review item 7: per payment, what its ledger journals took in from the
     * provider (sum of DEBIT lines on PROVIDER_CLEARING:<provider>). Payments
     * with no such line are absent from the map.
     */
    clearingDebits(
      provider: 'PAYSTACK' | 'FLUTTERWAVE' | 'FAKE',
      paymentIds: string[],
    ): Promise<Map<string, number>>;
    /**
     * Upserts a reconciliation run record for (provider, businessDate).
     */
    saveRun(run: ReconciliationRunRecord): Promise<ReconciliationRunRow>;
    findRun(
      provider: 'PAYSTACK' | 'FLUTTERWAVE' | 'FAKE',
      businessDate: string,
    ): Promise<ReconciliationRunRow | null>;
    findRunById(id: string): Promise<ReconciliationRunRow | null>;
    saveItems(runId: string, items: ReconciliationItemRecord[]): Promise<void>;
    /**
     * Saves a day's run and its exceptions in one transaction (review fix 2).
     * Re-running a day replaces its unresolved items; items finance already
     * resolved are kept, and the same exception is not added again.
     */
    recordRun(
      run: ReconciliationRunRecord,
      items: ReconciliationItemRecord[],
    ): Promise<ReconciliationRunRow>;
    listRuns(query: {
      before?: { createdAt: Date; id: string };
      limit: number;
    }): Promise<ReconciliationRunRow[]>;
    listItems(query: {
      runId: string;
      result?: ReconciliationResult;
      unresolvedOnly?: boolean;
      before?: { createdAt: Date; id: string };
      limit: number;
    }): Promise<ReconciliationItemRow[]>;
    findItem(id: string): Promise<ReconciliationItemRow | null>;
    /** Null when the item doesn't exist or is already resolved (never overwritten). */
    resolveItem(
      id: string,
      resolution: { resolvedBy: string; resolvedAt: Date; notes: string },
    ): Promise<ReconciliationItemRow | null>;
  };
  receipts: {
    /**
     * Saves `content` as the booking's receipt. The first time it takes the
     * operator's next number at revision 1; when the content differs from the
     * stored one, the next revision under the same number; otherwise it is left
     * as it was. `changed` says whether anything was written.
     */
    issue(input: {
      bookingId: string;
      operatorId: string;
      content: unknown;
      at: Date;
    }): Promise<ReceiptRow & { changed: boolean }>;
    find(bookingId: string): Promise<ReceiptRow | null>;
  };
  notifications: {
    /** Queues an event once per dedupe key; false when that key was already queued. */
    enqueue(row: {
      userId: string;
      bookingId: string | null;
      eventKey: string;
      dedupeKey: string;
      payload: unknown;
      notBefore: Date;
    }): Promise<boolean>;
    /**
     * Leases up to `limit` due PENDING rows until `leaseUntil`, oldest first,
     * skipping rows another run holds, and counts the attempt.
     */
    claimDue(now: Date, limit: number, leaseUntil: Date): Promise<NotificationRow[]>;
    /** Records the outcome of an attempt. */
    finish(
      id: string,
      outcome: {
        status: NotificationStatus;
        channelsDone: string[];
        nextAttemptAt: Date;
        lastError: string | null;
        sentAt: Date | null;
      },
    ): Promise<void>;
    /**
     * Confirmed bookings starting within `startWithinMin`, confirmed or
     * checked-in bookings ending within `endWithinMin`, and no-shows that
     * started within the last `noShowSinceMin`, not yet notified.
     */
    dueReminders(
      now: Date,
      windows: { startWithinMin: number; endWithinMin: number; noShowSinceMin: number },
    ): Promise<ReminderCandidate[]>;
  };
  attend: {
    /** This user's attendant phone, by the id the PWA generated. */
    device(userId: string, clientDeviceId: string): Promise<AttendDeviceRow | null>;
    /**
     * Registers (or re-points) this phone to a lot. Never clears a manager's
     * block. `approve` is for owners and managers, whose phones need no approval.
     */
    registerDevice(input: {
      userId: string;
      clientDeviceId: string;
      operatorId: string;
      lotId: string;
      approve: boolean;
      at: Date;
    }): Promise<AttendDeviceRow>;
    /** FR-OPS-002: the operator's bookings, newest start first, keyset-paged. */
    operatorBookings(filter: OperatorBookingFilter): Promise<OperatorBookingRow[]>;
    operatorDevices(
      operatorId: string,
    ): Promise<(AttendDeviceRow & { lotName: string; attendantName: string | null })[]>;
    /** Approve or block one of this operator's phones; null if it is not theirs. */
    decideDevice(input: {
      operatorId: string;
      deviceId: string;
      decision: 'approve' | 'revoke';
      by: string;
      at: Date;
    }): Promise<AttendDeviceRow | null>;
    /** Paid bookings (and cancelled ones, to show red) overlapping [from, to). */
    manifest(lotId: string, from: Date, to: Date): Promise<ManifestRow[]>;
    walkIns(lotId: string): Promise<number>;
    /**
     * Applies one sync batch (doc 01 §5.3) with the shared event plan, one
     * event at a time under row locks. A repeated batch or event changes
     * nothing and answers DUPLICATE. Returns each event's verdict and the
     * sessions whose check-out was applied (for the overstay check).
     */
    applyBatch(
      batch: AttendBatch,
      events: AttendEventInput[],
    ): Promise<{ results: AttendEventResult[]; checkedOut: string[] }>;
    /** Session times and the booking's end and lot, for the overstay check. */
    session(id: string): Promise<{
      id: string;
      bookingId: string;
      lotId: string;
      endAt: Date;
      commissionBps: number;
      checkOutAt: Date | null;
    } | null>;
    setOverstay(sessionId: string, minutes: number, amountKobo: number): Promise<void>;
    sessionByBooking(bookingId: string): Promise<{
      id: string;
      bookingId: string;
      lotId: string;
      overstayMinutes: number;
      overstayAmountKobo: number;
      overstayStatus: 'NONE' | 'DUE' | 'PAID' | 'UNPAID' | 'WAIVED';
      checkInAt: Date | null;
      checkOutAt: Date | null;
    } | null>;
    markOverstayPaid(bookingId: string, at: Date): Promise<void>;
    /**
     * The driver's overstay still unpaid 24 hours after check-out (UNPAID), if
     * any: it blocks new bookings (FR-BOOK-008, gap review L-4).
     */
    unpaidOverstay(driverId: string): Promise<{
      bookingId: string;
      bookingCode: string;
      lotId: string;
      amountKobo: number;
    } | null>;
    /** DUE or UNPAID → WAIVED (ops goodwill); false when there was nothing to waive. */
    waiveOverstay(bookingId: string, at: Date): Promise<boolean>;
    /** Parked (checked in, not out) and expected (paid, due within 24 h, not in) per lot. */
    occupancy(
      lotIds: string[],
      now: Date,
    ): Promise<Map<string, { parked: number; expected: number }>>;
    /** FR-OPS-001: start times of paid bookings starting in [from, to) that have not arrived. */
    arrivals(lotIds: string[], from: Date, to: Date): Promise<{ lotId: string; startAt: Date }[]>;
    /** Stay times and recorded overstay for these bookings (driver timer, ADR 0016). */
    sessionsForBookings(bookingIds: string[]): Promise<Map<string, StaySummary>>;
  };
  lotKeys: {
    /** The lot's ACTIVE QR signing key, if it has one yet. */
    active(lotId: string): Promise<LotKeyRow | null>;
    /**
     * Saves a new ACTIVE key. If another request saved one first (one ACTIVE
     * per lot), returns that one instead, so every ticket uses the same key.
     */
    createActive(row: Omit<LotKeyRow, 'status'>): Promise<LotKeyRow>;
    /** ACTIVE and RETIRING keys (for the manifest), and REVOKED kids. */
    forManifest(lotId: string): Promise<{ valid: LotKeyRow[]; revokedKids: string[] }>;
  };
  idempotency: {
    /** Claims (actor, key) for this request, or says how a repeat should be answered. */
    begin(key: {
      actorId: string;
      key: string;
      method: string;
      path: string;
      requestHash: string;
      expiresAt: Date;
    }): Promise<IdempotencyBegin>;
    complete(actorId: string, key: string, status: number, body: unknown): Promise<void>;
    /** Drops an IN_PROGRESS claim after an error so the client can retry the same key. */
    release(actorId: string, key: string): Promise<void>;
  };
  inventory: {
    /** Existing inventory rows for these lots with slot_start in [from, to). */
    slots(lotIds: string[], from: Date, to: Date): Promise<SlotRow[]>;
  };
  flags: {
    /** A missing flag is off. */
    enabled(key: string): Promise<boolean>;
    /** FR-ADM-005: every saved flag. */
    list(): Promise<{ key: string; enabled: boolean; updatedAt: Date }[]>;
    /** Saves (or adds) the flag; returns whether it was on before. */
    put(key: string, enabled: boolean, by: string, at: Date): Promise<{ before: boolean }>;
  };
  audit: {
    write(entry: AuditEntry): Promise<void>;
    list(query: {
      entityType?: string | undefined;
      entityId?: string | undefined;
      actorUserId?: string | undefined;
      before?: { createdAt: Date; id: string } | undefined;
      limit: number;
    }): Promise<AuditRow[]>;
  };
  operators: {
    /**
     * Creates the operator, the owner's ACTIVE membership and their
     * OPERATOR_OWNER role in one transaction. Throws OperatorExistsError if the
     * user already owns an operator (MVP: one per owner).
     */
    create(
      input: OperatorDetails & { ownerUserId: string; commissionBps: number },
    ): Promise<OperatorRow>;
    find(id: string): Promise<OperatorRow | null>;
    update(id: string, patch: Partial<OperatorDetails>): Promise<OperatorRow>;
    /** New commission rate; bookings already made keep theirs. Null when there's no such operator. */
    setCommission(id: string, commissionBps: number): Promise<OperatorRow | null>;
    /** KYB → SUBMITTED (callers check the gaps first). */
    submitKyb(id: string, at: Date): Promise<OperatorRow>;
    /** KYB review queue: oldest submission first. */
    list(filter: { kybStatus?: OperatorRow['kybStatus'] | undefined }): Promise<OperatorRow[]>;
    /**
     * SUBMITTED → APPROVED in one transaction: operator ACTIVE, documents
     * APPROVED, payout account ACTIVE with the full number erased. Needs the
     * subaccount code saved first. StaleVersionError if KYB is no longer SUBMITTED.
     */
    approveKyb(id: string, review: { reviewerId: string; at: Date }): Promise<OperatorRow>;
    /** SUBMITTED → REJECTED with a reason; the owner can edit and resubmit. */
    rejectKyb(
      id: string,
      review: { reviewerId: string; at: Date; reason: string },
    ): Promise<OperatorRow>;
    /** The operator this user owns, if any. */
    ownedBy(userId: string): Promise<string | null>;
    members(
      operatorId: string,
    ): Promise<{ userId: string; role: RoleGrant['role']; firstName: string | null }[]>;
  };
  settings: {
    get<T>(key: string): Promise<T | undefined>;
    /** The saved value and when it last changed, for each of these keys that has one. */
    saved(keys: readonly string[]): Promise<{ key: string; value: unknown; updatedAt: Date }[]>;
    /** Saves (or adds) a value; returns what it was before, undefined if nothing was saved. */
    put(key: string, value: unknown, by: string, at: Date): Promise<{ before: unknown }>;
  };
  /** FR-ADM-003: staff refunds waiting for a second finance admin. */
  refundRequests: {
    create(
      input: {
        bookingId: string;
        amountKobo: number;
        reason: RefundRow['reason'];
        note: string;
        requestedBy: string;
      },
      at: Date,
    ): Promise<RefundRequestRow>;
    find(id: string): Promise<RefundRequestRow | null>;
    list(filter: {
      status?: RefundRequestRow['status'];
      bookingId?: string;
      limit: number;
    }): Promise<RefundRequestRow[]>;
    /**
     * PENDING_APPROVAL → APPROVED or REJECTED, once: null when it was already
     * decided (someone else got there first).
     */
    decide(
      id: string,
      decision: { status: 'APPROVED' | 'REJECTED'; decidedBy: string; note: string | null },
      at: Date,
    ): Promise<RefundRequestRow | null>;
    /** APPROVED → FAILED when there was no longer enough left to refund. */
    fail(id: string, at: Date): Promise<void>;
  };
  /** FR-INC-001, FR-INC-004: incidents staff log and work. */
  incidents: {
    create(
      input: {
        lotId: string;
        bookingId: string | null;
        reporterUserId: string;
        reporterRole: string;
        category: IncidentCategory;
        severity: IncidentSeverity;
        description: string;
      },
      at: Date,
    ): Promise<IncidentRow>;
    find(id: string): Promise<IncidentRow | null>;
    /** Worst severity first, then oldest. */
    list(filter: {
      status?: IncidentStatus;
      lotId?: string;
      severity?: IncidentSeverity;
      limit: number;
    }): Promise<IncidentRow[]>;
    /**
     * Moves `from` → `to` once: null when the incident was no longer in `from`
     * (someone else got there first). Sets the matching time column.
     */
    transition(
      id: string,
      change: {
        from: IncidentStatus;
        to: IncidentStatus;
        assigneeId?: string;
        resolution?: string;
      },
      at: Date,
    ): Promise<IncidentRow | null>;
    addNote(
      input: { incidentId: string; authorId: string; body: string; internal: boolean },
      at: Date,
    ): Promise<IncidentNoteRow>;
    /** Oldest first. */
    notes(incidentId: string): Promise<IncidentNoteRow[]>;
    /** Incidents at the lot created at or after `since`. */
    countForLot(lotId: string, since: Date): Promise<number>;
    /** Lots with at least `minCount` incidents since `since`, most first. */
    lotsOverThreshold(
      since: Date,
      minCount: number,
    ): Promise<{ lotId: string; lotName: string; operatorName: string; incidentCount: number }[]>;
  };
  /** FR-ADM-002: support finds bookings and reads their history. */
  support: {
    /**
     * Bookings matching any of the given keys (code, plate, the driver's phone
     * blind index, or a payment id), newest first.
     */
    search(
      filter: { code?: string; plateNorm?: string; phoneHash?: Buffer; paymentId?: string },
      limit: number,
    ): Promise<SupportBookingRow[]>;
    find(bookingId: string): Promise<SupportBookingRow | null>;
    /** Status changes, oldest first. */
    history(bookingId: string): Promise<BookingHistoryRow[]>;
  };
  reports: {
    /** Operator earnings report across a Lagos date range with daily breakdown. */
    operatorEarnings(filter: {
      operatorId: string;
      from: string;
      to: string;
      lotId?: string;
    }): Promise<OperatorEarningsReport>;
    /** Operator monthly statement with financial summary, lot breakdown and settlements. */
    monthlyStatement(filter: {
      operatorId: string;
      month: string;
      lotId?: string;
    }): Promise<MonthlyStatement | null>;
    /** Active operators who had activity (or active payout account) in the month. */
    operatorsForMonthlyStatement(
      month: string,
    ): Promise<{ id: string; name: string; contactEmail: string }[]>;
    /** Admin: Parkly's revenue across every operator, from the ledger, per Lagos day and operator. */
    platformEarnings(filter: { from: string; to: string }): Promise<PlatformEarningsReport>;
  };
  /** FR-AUTH-009: Tier 2 KYC Driver Identity Verification records. */
  driverVerifications: {
    record(
      row: Omit<DriverVerificationRow, 'id' | 'createdAt'>,
      at: Date,
    ): Promise<DriverVerificationRow>;
    latest(userId: string): Promise<DriverVerificationRow | null>;
  };
  /** FR-LOT-008: Operator capacity blackouts. */
  lotBlocks: {
    list(lotId: string): Promise<CapacityBlockRow[]>;
    create(
      row: {
        lotId: string;
        startsAt: Date;
        endsAt: Date;
        blockedBays: number;
        reason: string;
        createdBy: string | null;
      },
      at: Date,
    ): Promise<CapacityBlockRow>;
    remove(lotId: string, blockId: string): Promise<boolean>;
  };
  /** FR-PASS-001..005: Monthly passes and waitlist. */
  passes: {
    hold(
      pass: NewPass,
      payment: NewPayment,
      maxSharePercent: number,
      at: Date,
    ): Promise<{ pass: PassRow; payment: PaymentRow }>;
    find(id: string): Promise<PassRow | null>;
    findByCode(code: string): Promise<PassRow | null>;
    paymentForPass(passId: string): Promise<PaymentRow | null>;
    listForDriver(
      driverId: string,
      which: 'active' | 'past',
      todayLagos: string,
      limit: number,
    ): Promise<PassRow[]>;
    listActiveForLot(lotId: string, todayLagos: string): Promise<PassRow[]>;
    manifestForLot(
      lotId: string,
      now: Date,
    ): Promise<
      {
        id: string;
        code: string;
        plateNorm: string;
        periodStart: string;
        periodEnd: string;
        status: PassStatus;
        checkedInAt: Date | null;
        driverVerified: boolean;
      }[]
    >;
    releaseHold(id: string, reason: string, at: Date): Promise<void>;
    settle(
      paymentId: string,
      charge: VerifiedCharge,
      at: Date,
    ): Promise<{
      decision: ConfirmDecision;
      pass: PassRow;
      payment: PaymentRow;
      refund: { id: string; amountKobo: number } | null;
    }>;
    swapVehicle(
      passId: string,
      vehicleId: string,
      plateNorm: string,
      todayLagos: string,
      at: Date,
    ): Promise<PassRow>;
    joinWaitlist(
      row: { lotId: string; driverId: string; desiredStartDate: string },
      at: Date,
    ): Promise<PassWaitlistRow>;
    sessionForPass(passId: string): Promise<{ inLot: boolean; checkedInAt: Date | null }>;
    sessionsForPasses(
      passIds: string[],
    ): Promise<Map<string, { inLot: boolean; checkedInAt: Date | null }>>;
    checkIn(
      passId: string,
      lotId: string,
      byUserId: string | null,
      method: 'QR' | 'CODE' | 'PLATE' | 'SELF',
      todayLagos: string,
      at: Date,
    ): Promise<{ result: 'APPLIED' | 'CONFLICT' | 'REJECTED'; reason: string | null }>;
    checkOut(
      passId: string,
      lotId: string,
      byUserId: string | null,
      method: 'QR' | 'CODE' | 'PLATE' | 'SELF',
      at: Date,
    ): Promise<{ result: 'APPLIED' | 'CONFLICT' | 'REJECTED'; reason: string | null }>;
    dueForExpiryOrReminder(todayLagos: string, limit: number): Promise<PassRow[]>;
    markReminded(id: string, days: 7 | 2): Promise<void>;
    expire(id: string, at: Date): Promise<boolean>;
  };
  corporate: {
    findById(id: string): Promise<CorporateAccountRow | null>;
    findBySlug(slug: string): Promise<CorporateTenantDetails | null>;
    findBySubdomain(subdomain: string): Promise<CorporateTenantDetails | null>;
    findByDomain(domain: string): Promise<CorporateTenantDetails | null>;
    createAccount(data: {
      id?: string;
      slug: string;
      legalName: string;
      cacRcNumber: string;
      industry: string;
      headOfficeAddress: string;
      primaryContactName: string;
      primaryContactEmail: string;
      primaryContactPhone: string;
      billingTier?: string;
      billingCycleDays?: number;
      paymentTermsDays?: number;
      creditLimitKobo?: number | null;
    }): Promise<CorporateAccountRow>;
    setBranding(
      corporateId: string,
      branding: {
        logoUrl: string;
        primaryColor?: string;
        secondaryColor?: string;
        portalTitle: string;
        welcomeMessage?: string | null;
      },
    ): Promise<CorporateBrandingRow>;
    addDomain(
      corporateId: string,
      domain: {
        id?: string;
        subdomain: string;
        customDomain?: string | null;
        emailDomain: string;
        isVerified?: boolean;
      },
    ): Promise<CorporateDomainRow>;
    addMember(data: {
      id?: string;
      corporateId: string;
      userId: string;
      role?: CorporateMemberRole;
      costCenterId?: string | null;
      workEmail?: string | null;
    }): Promise<CorporateMemberRow>;
    listMembers(corporateId: string): Promise<CorporateMemberRow[]>;
    /** Staff directory: active members with driver name and cost-center name resolved. */
    listMembersWithDetails(corporateId: string): Promise<CorporateMemberDetail[]>;
    findMember(corporateId: string, userId: string): Promise<CorporateMemberRow | null>;
    findTenantsForUser(
      userId: string,
      email?: string | null,
    ): Promise<Array<{ slug: string; name: string; role: string }>>;
    updateAccount(
      id: string,
      data: Partial<
        Pick<
          CorporateAccountRow,
          | 'legalName'
          | 'cacRcNumber'
          | 'industry'
          | 'headOfficeAddress'
          | 'primaryContactName'
          | 'primaryContactEmail'
          | 'primaryContactPhone'
        >
      >,
    ): Promise<CorporateAccountRow>;
    /** Updates a tenant's billing cycle length, payment terms and/or credit limit. */
    updateBillingSettings(
      corporateId: string,
      patch: {
        billingCycleDays?: number;
        paymentTermsDays?: number;
        creditLimitKobo?: number | null;
      },
    ): Promise<CorporateAccountRow>;
    /** Suspends corporate billing for a tenant (manual ops action or an auto-detected reason). */
    suspendBilling(
      corporateId: string,
      reason?: CorporateBillingSuspensionReason,
    ): Promise<CorporateAccountRow>;
    /** Clears a tenant's suspension, restoring normal corporate billing. */
    reactivateBilling(corporateId: string): Promise<CorporateAccountRow>;
    /**
     * Whether a tenant may be billed `incomingAmountKobo` more right now: false if suspended, if
     * an invoiced period is overdue past its payment terms (which also persists the suspension),
     * or if it would push total outstanding (ACCRUED+INVOICED) past the tenant's credit limit.
     */
    getBillingEligibility(
      corporateId: string,
      incomingAmountKobo: number,
      at?: Date,
    ): Promise<CorporateBillingEligibility>;
    updateBranding(
      corporateId: string,
      branding: Partial<{
        logoUrl: string;
        primaryColor: string;
        secondaryColor: string;
        portalTitle: string;
        welcomeMessage: string | null;
      }>,
    ): Promise<CorporateBrandingRow>;
    updateEmailDomain(corporateId: string, emailDomain: string): Promise<CorporateDomainRow | null>;
    listFleetDrivers(corporateId: string): Promise<CorporateFleetDriverRow[]>;
    createFleetDriver(data: {
      id?: string;
      corporateId: string;
      driverName: string;
      phone: string;
      vehiclePlate?: string | null;
      joinCode: string;
    }): Promise<CorporateFleetDriverRow>;
    findFleetDriverByCode(
      joinCode: string,
    ): Promise<(CorporateFleetDriverRow & { corporate: CorporateAccountRow }) | null>;
    updateFleetDriverStatus(
      driverId: string,
      status: 'PENDING_APPROVAL' | 'APPROVED' | 'SUSPENDED',
      userId?: string | null,
    ): Promise<CorporateFleetDriverRow>;
    updateFleetDriver(
      corporateId: string,
      driverId: string,
      patch: {
        driverName?: string;
        phone?: string;
        vehiclePlate?: string | null;
        approvalStatus?: 'PENDING_APPROVAL' | 'APPROVED' | 'SUSPENDED';
        isActive?: boolean;
        userId?: string | null;
      },
    ): Promise<CorporateFleetDriverRow>;
    recordBooking(data: {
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
    }): Promise<CorporateBookingRow>;
    /** Which tenant (if any) a booking is already attributed to, without mutating anything. */
    findBookingAttribution(bookingId: string): Promise<{ corporateId: string } | null>;
    /**
     * If this booking was already attributed to an employer, adds an overstay charge to that
     * same row (reopening it to ACCRUED if it had been invoiced or paid) and returns it; null if
     * the booking was never corporate-sponsored, so the caller falls back to billing the driver.
     */
    chargeOverstayToEmployer(
      bookingId: string,
      overstayAmountKobo: number,
    ): Promise<CorporateBookingRow | null>;
    listBookings(
      corporateId: string,
      options?: {
        limit?: number;
        offset?: number;
        status?: CorporateBookingStatus;
        billingPeriod?: string;
      },
    ): Promise<CorporateBookingItem[]>;
    getFinanceSummary(
      corporateId: string,
      billingPeriod?: string,
    ): Promise<CorporateFinanceSummary>;
    /** Every active tenant's accrual/invoiced/paid rollup for a billing period (admin console). */
    listTenantBillingSummaries(billingPeriod?: string): Promise<CorporateTenantBillingSummary[]>;
    /** Bulk-transitions a tenant's ACCRUED bookings for a period to INVOICED. */
    markBookingsInvoiced(
      corporateId: string,
      billingPeriod: string,
    ): Promise<{ count: number; amountKobo: number }>;
    /** Bulk-transitions a tenant's INVOICED bookings for a period to PAID. */
    markBookingsPaid(
      corporateId: string,
      billingPeriod: string,
    ): Promise<{ count: number; amountKobo: number }>;
    /** Completed/active bookings by this tenant's members with no corporate_bookings row yet. */
    findUnattributedMemberBookings(corporateId: string): Promise<CorporateUnattributedBooking[]>;
    /** Records a corporate_bookings row (ACCRUED) for every booking the above method found. */
    backfillMemberBookings(
      corporateId: string,
      companyName: string,
    ): Promise<{ count: number; amountKobo: number }>;
  };
};

export type CorporateBookingRow = {
  id: string;
  corporateId: string;
  bookingId: string;
  driverUserId: string;
  costCenterId: string | null;
  workEmail: string | null;
  companyName: string | null;
  amountKobo: number;
  serviceFeeKobo: number;
  vatKobo: number;
  billingPeriod: string;
  status: CorporateBookingStatus;
  invoicedAt: Date | null;
  createdAt: Date;
};

export type CorporateAccountRow = {
  id: string;
  slug: string;
  legalName: string;
  cacRcNumber: string;
  industry: string;
  headOfficeAddress: string;
  primaryContactName: string;
  primaryContactEmail: string;
  primaryContactPhone: string;
  billingTier: string;
  isActive: boolean;
  /** 0 = legacy calendar-month billing; a positive N = a rolling N-day cycle. */
  billingCycleDays: number;
  billingAnchorAt: Date;
  paymentTermsDays: number;
  creditLimitKobo: number | null;
  billingSuspendedAt: Date | null;
  billingSuspendedReason: CorporateBillingSuspensionReason | null;
  createdAt: Date;
  updatedAt: Date;
};

export type CorporateBillingSuspensionReason =
  'MANUAL' | 'OVERDUE_INVOICE' | 'CREDIT_LIMIT_EXCEEDED';

export type CorporateBillingEligibility = {
  eligible: boolean;
  reason: CorporateBillingSuspensionReason | null;
  outstandingKobo: number;
  limitKobo: number | null;
  periodKey: string;
  periodStart: Date;
  periodEnd: Date;
};

export type CorporateDomainRow = {
  id: string;
  corporateId: string;
  subdomain: string;
  customDomain: string | null;
  emailDomain: string;
  isVerified: boolean;
  createdAt: Date;
};

export type CorporateBrandingRow = {
  corporateId: string;
  logoUrl: string;
  primaryColor: string;
  secondaryColor: string;
  portalTitle: string;
  welcomeMessage: string | null;
  updatedAt: Date;
};

export type CorporateCostCenterRow = {
  id: string;
  corporateId: string;
  code: string;
  name: string;
  monthlyBudgetKobo: number | null;
  isActive: boolean;
  createdAt: Date;
};

export type CorporateMemberRole =
  'CORP_ADMIN' | 'HR_MANAGER' | 'FLEET_DISPATCHER' | 'SECURITY_GUARD' | 'EMPLOYEE';

export type CorporateMemberRow = {
  id: string;
  corporateId: string;
  userId: string;
  role: CorporateMemberRole;
  costCenterId: string | null;
  workEmail: string | null;
  isActive: boolean;
  createdAt: Date;
};

export type CorporateFleetDriverRow = {
  id: string;
  corporateId: string;
  driverName: string;
  phone: string;
  vehiclePlate: string | null;
  joinCode: string;
  approvalStatus: 'PENDING_APPROVAL' | 'APPROVED' | 'SUSPENDED';
  userId: string | null;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
};

export type CorporateTenantDetails = {
  account: CorporateAccountRow;
  branding: CorporateBrandingRow | null;
  domains: CorporateDomainRow[];
};

export class DuplicatePlateError extends Error {}
export class VehicleInUseError extends Error {}
export class DsrAlreadyOpenError extends Error {}
export class CapacityBlockError extends Error {
  constructor(
    readonly code: 'LOT_CAPACITY_BELOW_COMMITTED' | 'BOOKING_WINDOW_INVALID',
    readonly conflictingSlotStart?: Date,
  ) {
    super(code);
  }
}
export type PassHoldCode =
  'PASS_CAPACITY_UNAVAILABLE' | 'PASS_OVERLAP' | 'LOT_NOT_BOOKABLE' | 'PASS_NOT_OFFERED';
export class PassHoldError extends Error {
  constructor(readonly code: PassHoldCode) {
    super(code);
  }
}
export class PassSwapError extends Error {
  constructor(
    readonly code:
      'PASS_NOT_ACTIVE' | 'PASS_SWAP_LIMIT_REACHED' | 'VEHICLE_IN_USE' | 'SAME_VEHICLE',
  ) {
    super(code);
  }
}

export type DataRequestRow = {
  id: string;
  userId: string;
  type: 'ACCESS' | 'CORRECTION' | 'DELETION' | 'PORTABILITY' | 'OBJECTION';
  status: 'OPEN' | 'IN_PROGRESS' | 'COMPLETED' | 'REJECTED' | 'CANCELLED';
  dueAt: Date;
  completedAt: Date | null;
  exportStoragePath: string | null;
  createdAt: Date;
};
export class OperatorExistsError extends Error {}
export class SlugTakenError extends Error {}
export class MemberExistsError extends Error {}
export class StaleVersionError extends Error {}

export type BookingHoldCode =
  | 'BOOKING_SLOT_UNAVAILABLE'
  | 'BOOKING_OVERLAP_SAME_VEHICLE'
  | 'LOT_NOT_BOOKABLE'
  | 'BOOKING_WINDOW_INVALID'
  | 'BOOKING_NOT_EXTENDABLE'
  | 'BOOKING_NOT_CANCELLABLE'
  | 'EXTENSION_UNAVAILABLE';

/** A refund for more than is left on the booking's charges (FR-ADM-003). */
export class RefundExceedsError extends Error {}

/** FR-ADM-003 maker-checker: a staff refund over the threshold, waiting for a second finance admin. */
export type RefundRequestRow = {
  id: string;
  bookingId: string;
  amountKobo: number;
  reason: RefundRow['reason'];
  note: string;
  status: 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED' | 'FAILED';
  requestedBy: string;
  decidedBy: string | null;
  decidedAt: Date | null;
  decisionNote: string | null;
  createdAt: Date;
};

/** FR-INC-001: an incident with the names staff need; the reporter stays a role. */
export type IncidentRow = {
  id: string;
  lotId: string;
  lotName: string;
  bookingId: string | null;
  bookingCode: string | null;
  reporterUserId: string;
  reporterRole: string;
  category: IncidentCategory;
  severity: IncidentSeverity;
  description: string;
  status: IncidentStatus;
  assigneeId: string | null;
  resolution: string | null;
  triagedAt: Date | null;
  resolvedAt: Date | null;
  closedAt: Date | null;
  createdAt: Date;
};

export type IncidentNoteRow = {
  id: string;
  incidentId: string;
  authorId: string;
  body: string;
  internal: boolean;
  createdAt: Date;
};

/** `fn_hold_booking` refused; `code` is the problem+json code. */
export class BookingHoldError extends Error {
  constructor(readonly code: BookingHoldCode) {
    super(code);
  }
}
export class BookingCodeTakenError extends Error {}

/** A lot's Ed25519 QR signing key (ADR 0007); the private key is FieldCrypto ciphertext. */
export type LotKeyRow = {
  id: string;
  lotId: string;
  kid: string;
  publicKey: Buffer;
  privateKeyCiphertext: string;
  status: 'ACTIVE' | 'RETIRING' | 'REVOKED';
  activatedAt: Date;
};

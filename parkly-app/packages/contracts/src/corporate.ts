import { z } from 'zod';

export const CorporateBrandingSchema = z.object({
  logoUrl: z.string().url(),
  primaryColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
  secondaryColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
  portalTitle: z.string(),
  welcomeMessage: z.string().nullable(),
});
export type CorporateBranding = z.infer<typeof CorporateBrandingSchema>;

export const CorporateTenantResponseSchema = z.object({
  id: z.string(),
  slug: z.string(),
  legalName: z.string(),
  cacRcNumber: z.string().optional(),
  industry: z.string(),
  headOfficeAddress: z.string().optional(),
  primaryContactName: z.string().optional(),
  primaryContactEmail: z.string().optional(),
  primaryContactPhone: z.string().optional(),
  billingTier: z.string(),
  branding: CorporateBrandingSchema.nullable(),
  emailDomains: z.array(z.string()),
});
export type CorporateTenantResponse = z.infer<typeof CorporateTenantResponseSchema>;

export const ResolveCorporateDomainResponseSchema = z.object({
  corporateId: z.string(),
  slug: z.string(),
  subdomain: z.string(),
  customDomain: z.string().nullable(),
  isVerified: z.boolean(),
  legalName: z.string(),
});
export type ResolveCorporateDomainResponse = z.infer<typeof ResolveCorporateDomainResponseSchema>;

export const CreateCorporateTenantRequestSchema = z.object({
  legalName: z.string().min(2).max(200),
  cacRcNumber: z.string().min(3).max(50),
  slug: z
    .string()
    .min(2)
    .max(64)
    .regex(/^[a-z0-9-]+$/),
  industry: z.string().min(2).max(80),
  headOfficeAddress: z.string().min(3).max(500),
  primaryContactName: z.string().min(2).max(120),
  primaryContactEmail: z.string().email(),
  primaryContactPhone: z.string().min(7).max(30),
  emailDomain: z.string().min(3).max(254),
  branding: z.object({
    logoUrl: z.string().url().optional(),
    primaryColor: z
      .string()
      .regex(/^#[0-9A-Fa-f]{6}$/)
      .default('#E31837'),
    secondaryColor: z
      .string()
      .regex(/^#[0-9A-Fa-f]{6}$/)
      .default('#1E1E1E'),
    portalTitle: z.string().min(2).max(150),
    welcomeMessage: z.string().max(500).nullable().optional(),
  }),
  costCenter: z
    .object({
      code: z.string().min(2).max(50).default('CC-MAIN-01'),
      name: z.string().min(2).max(120).default('Headquarters Staff'),
      monthlyBudgetKobo: z.number().int().positive().optional(),
    })
    .optional(),
});
export type CreateCorporateTenantRequest = z.infer<typeof CreateCorporateTenantRequestSchema>;

export const UpdateCorporateProfileRequestSchema = z.object({
  legalName: z.string().min(2).max(200).optional(),
  cacRcNumber: z.string().min(3).max(50).optional(),
  industry: z.string().min(2).max(80).optional(),
  headOfficeAddress: z.string().min(3).max(500).optional(),
  primaryContactName: z.string().min(2).max(120).optional(),
  primaryContactEmail: z.string().email().optional(),
  primaryContactPhone: z.string().min(7).max(30).optional(),
  emailDomain: z.string().min(3).max(254).optional(),
  branding: z
    .object({
      logoUrl: z.string().url().optional(),
      primaryColor: z
        .string()
        .regex(/^#[0-9A-Fa-f]{6}$/)
        .optional(),
      secondaryColor: z
        .string()
        .regex(/^#[0-9A-Fa-f]{6}$/)
        .optional(),
      portalTitle: z.string().min(2).max(150).optional(),
      welcomeMessage: z.string().max(500).nullable().optional(),
    })
    .optional(),
});
export type UpdateCorporateProfileRequest = z.infer<typeof UpdateCorporateProfileRequestSchema>;

export const CorporateMemberRoleSchema = z.enum([
  'CORP_ADMIN',
  'HR_MANAGER',
  'FLEET_DISPATCHER',
  'SECURITY_GUARD',
  'EMPLOYEE',
]);
export type CorporateMemberRole = z.infer<typeof CorporateMemberRoleSchema>;

/**
 * A regular staff member linked to the tenant via work-email verification, CSV roster upload,
 * or email-domain auto-match (the mobile app's "dual-profile" flow) — distinct from the
 * join-code-based Field & Fleet Driver Directory, which is a separate roster.
 */
export const CorporateMemberDetailSchema = z.object({
  id: z.string(),
  userId: z.string(),
  driverName: z.string(),
  workEmail: z.string().nullable(),
  role: CorporateMemberRoleSchema,
  costCenterName: z.string().nullable(),
  isActive: z.boolean(),
  createdAt: z.string(),
});
export type CorporateMemberDetail = z.infer<typeof CorporateMemberDetailSchema>;

export const ListCorporateMembersResponseSchema = z.object({
  members: z.array(CorporateMemberDetailSchema),
  total: z.number().int(),
});
export type ListCorporateMembersResponse = z.infer<typeof ListCorporateMembersResponseSchema>;

export const CorporateFleetDriverSchema = z.object({
  id: z.string(),
  corporateId: z.string(),
  driverName: z.string(),
  phone: z.string(),
  vehiclePlate: z.string().nullable(),
  joinCode: z.string(),
  approvalStatus: z.enum(['PENDING_APPROVAL', 'APPROVED', 'SUSPENDED']),
  userId: z.string().nullable(),
  isActive: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type CorporateFleetDriver = z.infer<typeof CorporateFleetDriverSchema>;

export const CreateFleetDriverRequestSchema = z.object({
  driverName: z.string().min(2).max(120),
  phone: z.string().min(7).max(30),
  vehiclePlate: z.string().min(2).max(20).optional().nullable(),
});
export type CreateFleetDriverRequest = z.infer<typeof CreateFleetDriverRequestSchema>;

export const DriverJoinRequestSchema = z.object({
  phone: z.string().min(7).max(30),
  joinCode: z.string().min(4).max(20),
});
export type DriverJoinRequest = z.infer<typeof DriverJoinRequestSchema>;

export const DriverJoinResponseSchema = z.object({
  success: z.boolean(),
  message: z.string(),
  driver: CorporateFleetDriverSchema,
  corporate: z.object({
    id: z.string(),
    slug: z.string(),
    legalName: z.string(),
  }),
});
export type DriverJoinResponse = z.infer<typeof DriverJoinResponseSchema>;

export const UpdateFleetDriverStatusRequestSchema = z.object({
  approvalStatus: z.enum(['PENDING_APPROVAL', 'APPROVED', 'SUSPENDED']),
});
export type UpdateFleetDriverStatusRequest = z.infer<typeof UpdateFleetDriverStatusRequestSchema>;

export const UpdateFleetDriverRequestSchema = z.object({
  driverName: z.string().min(2).max(120).optional(),
  phone: z.string().min(7).max(30).optional(),
  vehiclePlate: z.string().min(2).max(20).optional().nullable(),
  approvalStatus: z.enum(['PENDING_APPROVAL', 'APPROVED', 'SUSPENDED']).optional(),
  isActive: z.boolean().optional(),
});
export type UpdateFleetDriverRequest = z.infer<typeof UpdateFleetDriverRequestSchema>;

export const CorporateDriverLoginRequestSchema = z.object({
  phone: z.string().trim().min(5).max(30),
  joinCode: z.string().trim().min(3).max(20),
});
export type CorporateDriverLoginRequest = z.infer<typeof CorporateDriverLoginRequestSchema>;

export const CorporateDriverLoginResponseSchema = z.object({
  token: z.string(),
  corporate: z.object({
    id: z.string(),
    slug: z.string(),
    legalName: z.string(),
  }),
  driver: CorporateFleetDriverSchema,
});
export type CorporateDriverLoginResponse = z.infer<typeof CorporateDriverLoginResponseSchema>;

export const CorporateBookingStatusSchema = z.enum(['ACCRUED', 'INVOICED', 'PAID']);
export type CorporateBookingStatus = z.infer<typeof CorporateBookingStatusSchema>;

export const CorporateBookingItemSchema = z.object({
  id: z.string(),
  corporateId: z.string(),
  bookingId: z.string(),
  driverUserId: z.string(),
  costCenterId: z.string().nullable().optional(),
  workEmail: z.string().nullable().optional(),
  companyName: z.string().nullable().optional(),
  amountKobo: z.number().int(),
  serviceFeeKobo: z.number().int(),
  vatKobo: z.number().int(),
  billingPeriod: z.string(),
  status: CorporateBookingStatusSchema,
  createdAt: z.string(),
  bookingCode: z.string().optional(),
  lotName: z.string().optional(),
  product: z.string().optional(),
  startsAt: z.string().optional(),
  endsAt: z.string().optional(),
  driverName: z.string().optional(),
  vehiclePlate: z.string().optional(),
  costCenterName: z.string().optional(),
});
export type CorporateBookingItem = z.infer<typeof CorporateBookingItemSchema>;

export const CorporateCostCenterSummarySchema = z.object({
  costCenterId: z.string().nullable(),
  name: z.string(),
  code: z.string(),
  totalSpendKobo: z.number().int(),
  bookingCount: z.number().int(),
  monthlyBudgetKobo: z.number().int().nullable().optional(),
});
export type CorporateCostCenterSummary = z.infer<typeof CorporateCostCenterSummarySchema>;

export const CorporateFinanceSummarySchema = z.object({
  billingPeriod: z.string(),
  totalSpendKobo: z.number().int(),
  subtotalKobo: z.number().int(),
  serviceFeeKobo: z.number().int(),
  vatKobo: z.number().int(),
  totalBookings: z.number().int(),
  activeDrivers: z.number().int(),
  costCenterBreakdown: z.array(CorporateCostCenterSummarySchema),
});
export type CorporateFinanceSummary = z.infer<typeof CorporateFinanceSummarySchema>;

/**
 * Internal (Parkly admin) rollup of one corporate tenant's billing-period activity, so ops and
 * finance can see what has accrued, who is driving usage, and what still needs invoicing
 * (Sprint CORP-05).
 */
export const CorporateBillingSuspensionReasonSchema = z.enum([
  'MANUAL',
  'OVERDUE_INVOICE',
  'CREDIT_LIMIT_EXCEEDED',
]);
export type CorporateBillingSuspensionReason = z.infer<
  typeof CorporateBillingSuspensionReasonSchema
>;

export const CorporateTenantBillingSummarySchema = z.object({
  corporateId: z.string(),
  slug: z.string(),
  legalName: z.string(),
  billingTier: z.string(),
  isActive: z.boolean(),
  billingPeriod: z.string(),
  accruedCount: z.number().int(),
  accruedAmountKobo: z.number().int(),
  invoicedCount: z.number().int(),
  invoicedAmountKobo: z.number().int(),
  paidCount: z.number().int(),
  paidAmountKobo: z.number().int(),
  activeDrivers: z.number().int(),
  lastBookingAt: z.string().nullable(),
  /** 0 = legacy calendar-month billing; a positive N = a rolling N-day cycle. */
  billingCycleDays: z.number().int(),
  paymentTermsDays: z.number().int(),
  creditLimitKobo: z.number().int().nullable(),
  /** Total ACCRUED+INVOICED exposure across every period, not just this one. */
  outstandingKobo: z.number().int(),
  isSuspended: z.boolean(),
  suspensionReason: CorporateBillingSuspensionReasonSchema.nullable(),
});
export type CorporateTenantBillingSummary = z.infer<typeof CorporateTenantBillingSummarySchema>;

export const UpdateCorporateBillingSettingsRequestSchema = z.object({
  billingCycleDays: z.number().int().min(0).max(365).optional(),
  paymentTermsDays: z.number().int().min(0).max(365).optional(),
  creditLimitKobo: z.number().int().positive().nullable().optional(),
});
export type UpdateCorporateBillingSettingsRequest = z.infer<
  typeof UpdateCorporateBillingSettingsRequestSchema
>;

export const SuspendCorporateBillingRequestSchema = z.object({
  reason: z.string().min(2).max(200).optional(),
});
export type SuspendCorporateBillingRequest = z.infer<typeof SuspendCorporateBillingRequestSchema>;

export const CorporateBillingSettingsResponseSchema = z.object({
  corporateId: z.string(),
  billingCycleDays: z.number().int(),
  paymentTermsDays: z.number().int(),
  creditLimitKobo: z.number().int().nullable(),
  isSuspended: z.boolean(),
  suspensionReason: CorporateBillingSuspensionReasonSchema.nullable(),
});
export type CorporateBillingSettingsResponse = z.infer<
  typeof CorporateBillingSettingsResponseSchema
>;

export const ListCorporateTenantBillingResponseSchema = z.object({
  billingPeriod: z.string(),
  tenants: z.array(CorporateTenantBillingSummarySchema),
});
export type ListCorporateTenantBillingResponse = z.infer<
  typeof ListCorporateTenantBillingResponseSchema
>;

export const MarkCorporateBillingRequestSchema = z.object({
  // 'YYYY-MM' for legacy calendar-month tenants, 'YYYY-MM-DD' (cycle start date) for tenants on
  // a custom billing cycle.
  billingPeriod: z.string().regex(/^\d{4}-\d{2}(-\d{2})?$/),
});
export type MarkCorporateBillingRequest = z.infer<typeof MarkCorporateBillingRequestSchema>;

export const MarkCorporateBillingResponseSchema = z.object({
  corporateId: z.string(),
  billingPeriod: z.string(),
  status: CorporateBookingStatusSchema,
  invoiceReference: z.string().optional(),
  bookingsUpdated: z.number().int(),
  amountKobo: z.number().int(),
});
export type MarkCorporateBillingResponse = z.infer<typeof MarkCorporateBillingResponseSchema>;

/**
 * A completed/active booking made by a verified member of this corporate tenant that never got
 * an employer charge recorded — e.g. attribution failed at checkout, or happened before the fix
 * that made a driver's real membership always win. Surfaced so an admin can backfill it.
 */
export const CorporateUnattributedBookingSchema = z.object({
  bookingId: z.string(),
  driverUserId: z.string(),
  driverName: z.string(),
  workEmail: z.string().nullable().optional(),
  vehiclePlate: z.string().optional(),
  lotName: z.string().optional(),
  bookingCode: z.string().optional(),
  startsAt: z.string().optional(),
  endsAt: z.string().optional(),
  priceKobo: z.number().int(),
  serviceFeeKobo: z.number().int(),
  status: z.string(),
  createdAt: z.string(),
});
export type CorporateUnattributedBooking = z.infer<typeof CorporateUnattributedBookingSchema>;

export const ListCorporateUnattributedBookingsResponseSchema = z.object({
  bookings: z.array(CorporateUnattributedBookingSchema),
  total: z.number().int(),
});
export type ListCorporateUnattributedBookingsResponse = z.infer<
  typeof ListCorporateUnattributedBookingsResponseSchema
>;

export const BackfillCorporateBookingsResponseSchema = z.object({
  corporateId: z.string(),
  bookingsBackfilled: z.number().int(),
  amountKobo: z.number().int(),
});
export type BackfillCorporateBookingsResponse = z.infer<
  typeof BackfillCorporateBookingsResponseSchema
>;

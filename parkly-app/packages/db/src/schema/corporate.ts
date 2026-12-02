import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { bookings } from './bookings.js';
import { apiAccess, createdAt, id, updatedAt } from './common.js';
import { users } from './identity.js';

export const corporateMemberRoleEnum = pgEnum('corporate_member_role', [
  'CORP_ADMIN',
  'HR_MANAGER',
  'FLEET_DISPATCHER',
  'SECURITY_GUARD',
  'EMPLOYEE',
]);

/**
 * Enterprise B2B corporate organization record (doc 00, Sprint CORP-01).
 */
export const corporateAccounts = pgTable(
  'corporate_accounts',
  {
    id: id(),
    slug: varchar('slug', { length: 64 }).notNull(),
    legalName: varchar('legal_name', { length: 200 }).notNull(),
    cacRcNumber: varchar('cac_rc_number', { length: 50 }).notNull(),
    industry: varchar('industry', { length: 80 }).notNull(),
    headOfficeAddress: text('head_office_address').notNull(),
    primaryContactName: varchar('primary_contact_name', { length: 120 }).notNull(),
    primaryContactEmail: varchar('primary_contact_email', { length: 254 }).notNull(),
    primaryContactPhone: varchar('primary_contact_phone', { length: 30 }).notNull(),
    billingTier: varchar('billing_tier', { length: 50 }).notNull().default('STANDARD'),
    isActive: boolean('is_active').notNull().default(true),
    // Billing cycle, credit control and suspension (conversation on corp payment risk, 2026-12-02).
    // 0 = legacy calendar-month billing (every existing tenant keeps this); a positive N = a
    // rolling N-day cycle anchored at billing_anchor_at, for tenants with negotiated terms.
    billingCycleDays: integer('billing_cycle_days').notNull().default(0),
    billingAnchorAt: timestamp('billing_anchor_at', { withTimezone: true }).notNull().defaultNow(),
    paymentTermsDays: integer('payment_terms_days').notNull().default(7),
    creditLimitKobo: bigint('credit_limit_kobo', { mode: 'number' }),
    billingSuspendedAt: timestamp('billing_suspended_at', { withTimezone: true }),
    billingSuspendedReason: varchar('billing_suspended_reason', { length: 50 }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('corporate_accounts_slug_key').on(t.slug),
    index('corporate_accounts_is_active_idx').on(t.isActive),
    apiAccess('corporate_accounts'),
  ],
).enableRLS();

/**
 * Dedicated corporate subdomains (e.g. zenith.parkly.ng) and email domain bindings (e.g. zenithbank.com).
 */
export const corporateDomains = pgTable(
  'corporate_domains',
  {
    id: id(),
    corporateId: uuid('corporate_id')
      .notNull()
      .references(() => corporateAccounts.id, { onDelete: 'cascade' }),
    subdomain: varchar('subdomain', { length: 64 }).notNull(),
    customDomain: varchar('custom_domain', { length: 254 }),
    emailDomain: varchar('email_domain', { length: 254 }).notNull(),
    isVerified: boolean('is_verified').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('corporate_domains_subdomain_key').on(t.subdomain),
    uniqueIndex('corporate_domains_custom_domain_key')
      .on(t.customDomain)
      .where(sql`${t.customDomain} is not null`),
    index('corporate_domains_email_domain_idx').on(t.emailDomain),
    index('corporate_domains_corporate_id_idx').on(t.corporateId),
    apiAccess('corporate_domains'),
  ],
).enableRLS();

/**
 * Custom corporate branding, logo, and theme colors.
 */
export const corporateBranding = pgTable(
  'corporate_branding',
  {
    corporateId: uuid('corporate_id')
      .primaryKey()
      .references(() => corporateAccounts.id, { onDelete: 'cascade' }),
    logoUrl: text('logo_url').notNull(),
    primaryColor: varchar('primary_color', { length: 20 }).notNull().default('#E31837'),
    secondaryColor: varchar('secondary_color', { length: 20 }).notNull().default('#1E1E1E'),
    portalTitle: varchar('portal_title', { length: 150 }).notNull(),
    welcomeMessage: text('welcome_message'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  () => [apiAccess('corporate_branding')],
).enableRLS();

/**
 * Departmental cost centers for B2B itemized billing (e.g. Finance, Sales, Fleet).
 */
export const corporateCostCenters = pgTable(
  'corporate_cost_centers',
  {
    id: id(),
    corporateId: uuid('corporate_id')
      .notNull()
      .references(() => corporateAccounts.id, { onDelete: 'cascade' }),
    code: varchar('code', { length: 50 }).notNull(),
    name: varchar('name', { length: 120 }).notNull(),
    monthlyBudgetKobo: integer('monthly_budget_kobo'),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('corporate_cost_centers_corp_code_key').on(t.corporateId, t.code),
    index('corporate_cost_centers_corp_id_idx').on(t.corporateId),
    apiAccess('corporate_cost_centers'),
  ],
).enableRLS();

/**
 * Links a standard Parkly user (users table) to an employer corporate account.
 */
export const corporateMembers = pgTable(
  'corporate_members',
  {
    id: id(),
    corporateId: uuid('corporate_id')
      .notNull()
      .references(() => corporateAccounts.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: corporateMemberRoleEnum('role').notNull().default('EMPLOYEE'),
    costCenterId: uuid('cost_center_id').references(() => corporateCostCenters.id, {
      onDelete: 'set null',
    }),
    workEmail: varchar('work_email', { length: 254 }),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('corporate_members_corp_user_key').on(t.corporateId, t.userId),
    index('corporate_members_user_id_idx').on(t.userId),
    index('corporate_members_corp_id_idx').on(t.corporateId),
    apiAccess('corporate_members'),
  ],
).enableRLS();

/**
 * Field operators and truck drivers associated with a corporate tenant.
 * Onboarded via admin-generated join codes / WhatsApp links without SMS OTP delays.
 */
export const corporateFleetDrivers = pgTable(
  'corporate_fleet_drivers',
  {
    id: id(),
    corporateId: uuid('corporate_id')
      .notNull()
      .references(() => corporateAccounts.id, { onDelete: 'cascade' }),
    driverName: varchar('driver_name', { length: 120 }).notNull(),
    phone: varchar('phone', { length: 30 }).notNull(),
    vehiclePlate: varchar('vehicle_plate', { length: 20 }),
    joinCode: varchar('join_code', { length: 20 }).notNull(),
    approvalStatus: varchar('approval_status', { length: 30 })
      .notNull()
      .default('PENDING_APPROVAL'),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('corporate_fleet_drivers_join_code_key').on(t.joinCode),
    index('corporate_fleet_drivers_corporate_id_idx').on(t.corporateId),
    index('corporate_fleet_drivers_phone_idx').on(t.phone),
    apiAccess('corporate_fleet_drivers'),
  ],
).enableRLS();

export const corporateBookingStatusEnum = pgEnum('corporate_booking_status', [
  'ACCRUED',
  'INVOICED',
  'PAID',
]);

/**
 * Corporate parking sessions and employer-invoiced charges (Sprint CORP-05, doc 00 §3.2).
 */
export const corporateBookings = pgTable(
  'corporate_bookings',
  {
    id: id(),
    corporateId: uuid('corporate_id')
      .notNull()
      .references(() => corporateAccounts.id, { onDelete: 'cascade' }),
    bookingId: uuid('booking_id')
      .notNull()
      .references(() => bookings.id, { onDelete: 'cascade' }),
    driverUserId: uuid('driver_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    costCenterId: uuid('cost_center_id').references(() => corporateCostCenters.id, {
      onDelete: 'set null',
    }),
    workEmail: varchar('work_email', { length: 254 }),
    companyName: varchar('company_name', { length: 200 }).notNull(),
    amountKobo: bigint('amount_kobo', { mode: 'number' }).notNull(),
    serviceFeeKobo: bigint('service_fee_kobo', { mode: 'number' }).notNull().default(10000),
    vatKobo: bigint('vat_kobo', { mode: 'number' }).notNull().default(0),
    // '2026-11' for legacy calendar-month rows, 'YYYY-MM-DD' (cycle start date) going forward.
    billingPeriod: varchar('billing_period', { length: 10 }).notNull(),
    status: corporateBookingStatusEnum('status').notNull().default('ACCRUED'),
    invoicedAt: timestamp('invoiced_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('corporate_bookings_booking_id_key').on(t.bookingId),
    index('corporate_bookings_corp_period_idx').on(t.corporateId, t.billingPeriod),
    index('corporate_bookings_corp_created_idx').on(t.corporateId, t.createdAt),
    index('corporate_bookings_driver_idx').on(t.driverUserId),
    apiAccess('corporate_bookings'),
  ],
).enableRLS();

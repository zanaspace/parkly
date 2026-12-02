import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import {
  BackfillCorporateBookingsResponseSchema,
  CorporateBillingSettingsResponseSchema,
  CorporateBookingItemSchema,
  CorporateFinanceSummarySchema,
  ListCorporateTenantBillingResponseSchema,
  ListCorporateUnattributedBookingsResponseSchema,
  MarkCorporateBillingRequestSchema,
  MarkCorporateBillingResponseSchema,
  SuspendCorporateBillingRequestSchema,
  UpdateCorporateBillingSettingsRequestSchema,
} from '@parkly/contracts';
import type { AppDeps } from '../../app.js';
import { authenticate, authorize, loadActor, type AuthEnv } from '../../auth/context.js';
import { audit } from '../../lib/audit.js';
import { ApiError } from '../../lib/errors.js';

const json = <T>(schema: T) => ({ content: { 'application/json': { schema } } });
// 'YYYY-MM' for legacy calendar-month tenants, 'YYYY-MM-DD' (cycle start date) for tenants on a
// custom billing cycle.
const PERIOD_REGEX = /^\d{4}-\d{2}(-\d{2})?$/;
const periodQuery = z.object({
  period: z.string().regex(PERIOD_REGEX).optional(),
});

function billingSettingsResponse(account: {
  id: string;
  billingCycleDays: number;
  paymentTermsDays: number;
  creditLimitKobo: number | null;
  billingSuspendedAt: Date | null;
  billingSuspendedReason: string | null;
}) {
  return {
    corporateId: account.id,
    billingCycleDays: account.billingCycleDays,
    paymentTermsDays: account.paymentTermsDays,
    creditLimitKobo: account.creditLimitKobo,
    isSuspended: account.billingSuspendedAt !== null,
    suspensionReason: account.billingSuspendedReason as
      'MANUAL' | 'OVERDUE_INVOICE' | 'CREDIT_LIMIT_EXCEEDED' | null,
  };
}

async function requireTenant(deps: AppDeps, corporateId: string) {
  const account = await deps.store.corporate.findById(corporateId);
  if (!account) throw new ApiError('NOT_FOUND', `Corporate tenant '${corporateId}' not found`);
  return account;
}

function invoiceReference(slug: string, billingPeriod: string) {
  return `PKL-CORP-${slug.toUpperCase()}-${billingPeriod}`;
}

/**
 * Internal (Parkly admin) visibility into every corporate tenant's accrued, invoiced and paid
 * parking charges, with who-booked detail, plus the actions to mark a billing period invoiced
 * and later paid. Sprint CORP-05 names the full automated invoice/VAT/ERP pipeline; this is the
 * admin-side MVP so ops and finance can see what has happened and bill the employer correctly
 * while that larger pipeline is built out.
 */
export function adminCorporateBillingRoutes(deps: AppDeps) {
  const app = new OpenAPIHono<AuthEnv>();

  app.openapi(
    createRoute({
      method: 'get',
      path: '/admin/corporate/tenants',
      tags: ['admin', 'corporate'],
      summary: "Every corporate tenant's billing-period rollup",
      security: [{ bearerAuth: [] }],
      middleware: [authenticate(deps.verifyToken), loadActor(deps.store)],
      request: { query: periodQuery },
      responses: {
        200: {
          description: 'Corporate tenant billing summaries',
          ...json(ListCorporateTenantBillingResponseSchema),
        },
      },
    }),
    async (c) => {
      authorize(c, deps.logger, 'corporate:billing:read', {});
      const { period } = c.req.valid('query');
      const tenants = await deps.store.corporate.listTenantBillingSummaries(period);
      const billingPeriod =
        period ?? tenants[0]?.billingPeriod ?? new Date().toISOString().slice(0, 7);
      return c.json({ billingPeriod, tenants }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/admin/corporate/tenants/{corporateId}/bookings',
      tags: ['admin', 'corporate'],
      summary: 'Itemized bookings for one corporate tenant: who booked and what it cost',
      security: [{ bearerAuth: [] }],
      middleware: [authenticate(deps.verifyToken), loadActor(deps.store)],
      request: {
        params: z.object({ corporateId: z.string().min(1) }),
        query: z.object({
          limit: z.coerce.number().int().min(1).max(100).default(50).optional(),
          offset: z.coerce.number().int().min(0).default(0).optional(),
          status: z.enum(['ACCRUED', 'INVOICED', 'PAID']).optional(),
          period: z.string().regex(PERIOD_REGEX).optional(),
        }),
      },
      responses: {
        200: {
          description: 'Corporate bookings list',
          ...json(
            z.object({
              bookings: z.array(CorporateBookingItemSchema),
              total: z.number().int(),
            }),
          ),
        },
        404: { description: 'Tenant not found' },
      },
    }),
    async (c) => {
      authorize(c, deps.logger, 'corporate:billing:read', {});
      const { corporateId } = c.req.valid('param');
      const { limit, offset, status, period } = c.req.valid('query');
      await requireTenant(deps, corporateId);

      const bookings = await deps.store.corporate.listBookings(corporateId, {
        limit: limit ?? 50,
        offset: offset ?? 0,
        status,
        billingPeriod: period,
      });
      return c.json({ bookings, total: bookings.length }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/admin/corporate/tenants/{corporateId}/finance',
      tags: ['admin', 'corporate'],
      summary: 'Consolidated charge and VAT summary for one corporate tenant',
      security: [{ bearerAuth: [] }],
      middleware: [authenticate(deps.verifyToken), loadActor(deps.store)],
      request: {
        params: z.object({ corporateId: z.string().min(1) }),
        query: periodQuery,
      },
      responses: {
        200: { description: 'Finance summary', ...json(CorporateFinanceSummarySchema) },
        404: { description: 'Tenant not found' },
      },
    }),
    async (c) => {
      authorize(c, deps.logger, 'corporate:billing:read', {});
      const { corporateId } = c.req.valid('param');
      const { period } = c.req.valid('query');
      await requireTenant(deps, corporateId);

      const finance = await deps.store.corporate.getFinanceSummary(corporateId, period);
      return c.json(finance, 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/admin/corporate/tenants/{corporateId}/unattributed',
      tags: ['admin', 'corporate'],
      summary: "Bookings by this tenant's linked drivers that were never charged to it",
      security: [{ bearerAuth: [] }],
      middleware: [authenticate(deps.verifyToken), loadActor(deps.store)],
      request: { params: z.object({ corporateId: z.string().min(1) }) },
      responses: {
        200: {
          description: 'Unattributed bookings',
          ...json(ListCorporateUnattributedBookingsResponseSchema),
        },
        404: { description: 'Tenant not found' },
      },
    }),
    async (c) => {
      authorize(c, deps.logger, 'corporate:billing:read', {});
      const { corporateId } = c.req.valid('param');
      await requireTenant(deps, corporateId);

      const bookings = await deps.store.corporate.findUnattributedMemberBookings(corporateId);
      return c.json({ bookings, total: bookings.length }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/admin/corporate/tenants/{corporateId}/backfill',
      tags: ['admin', 'corporate'],
      summary: "Attribute a tenant's linked drivers' missed bookings to it, ACCRUED",
      security: [{ bearerAuth: [] }],
      middleware: [authenticate(deps.verifyToken), loadActor(deps.store)],
      request: { params: z.object({ corporateId: z.string().min(1) }) },
      responses: {
        200: {
          description: 'Bookings backfilled',
          ...json(BackfillCorporateBookingsResponseSchema),
        },
        404: { description: 'Tenant not found' },
        409: { description: 'Nothing to backfill' },
      },
    }),
    async (c) => {
      authorize(c, deps.logger, 'corporate:billing:invoice', {});
      const { corporateId } = c.req.valid('param');
      const tenant = await requireTenant(deps, corporateId);

      const result = await deps.store.corporate.backfillMemberBookings(
        corporateId,
        tenant.legalName,
      );
      if (result.count === 0) {
        throw new ApiError(
          'INVALID_STATE_TRANSITION',
          `No unattributed bookings for ${tenant.legalName}`,
        );
      }

      await audit(c, deps, {
        action: 'corporate.bookings_backfilled',
        entityType: 'corporate_account',
        entityId: corporateId,
        after: result,
      });

      return c.json(
        { corporateId, bookingsBackfilled: result.count, amountKobo: result.amountKobo },
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/admin/corporate/tenants/{corporateId}/invoice',
      tags: ['admin', 'corporate'],
      summary: "Mark a tenant's accrued bookings for a billing period as invoiced",
      security: [{ bearerAuth: [] }],
      middleware: [authenticate(deps.verifyToken), loadActor(deps.store)],
      request: {
        params: z.object({ corporateId: z.string().min(1) }),
        body: { content: { 'application/json': { schema: MarkCorporateBillingRequestSchema } } },
      },
      responses: {
        200: { description: 'Bookings invoiced', ...json(MarkCorporateBillingResponseSchema) },
        404: { description: 'Tenant not found' },
        409: { description: 'Nothing accrued for that period' },
      },
    }),
    async (c) => {
      authorize(c, deps.logger, 'corporate:billing:invoice', {});
      const { corporateId } = c.req.valid('param');
      const { billingPeriod } = c.req.valid('json');
      const tenant = await requireTenant(deps, corporateId);

      const result = await deps.store.corporate.markBookingsInvoiced(corporateId, billingPeriod);
      if (result.count === 0) {
        throw new ApiError(
          'INVALID_STATE_TRANSITION',
          `No accrued bookings for ${tenant.legalName} in ${billingPeriod}`,
        );
      }

      const reference = invoiceReference(tenant.slug, billingPeriod);
      await audit(c, deps, {
        action: 'corporate.billing_invoiced',
        entityType: 'corporate_account',
        entityId: corporateId,
        after: { billingPeriod, invoiceReference: reference, ...result },
      });

      return c.json(
        {
          corporateId,
          billingPeriod,
          status: 'INVOICED' as const,
          invoiceReference: reference,
          bookingsUpdated: result.count,
          amountKobo: result.amountKobo,
        },
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/admin/corporate/tenants/{corporateId}/mark-paid',
      tags: ['admin', 'corporate'],
      summary: "Mark a tenant's invoiced bookings for a billing period as paid",
      security: [{ bearerAuth: [] }],
      middleware: [authenticate(deps.verifyToken), loadActor(deps.store)],
      request: {
        params: z.object({ corporateId: z.string().min(1) }),
        body: { content: { 'application/json': { schema: MarkCorporateBillingRequestSchema } } },
      },
      responses: {
        200: { description: 'Bookings marked paid', ...json(MarkCorporateBillingResponseSchema) },
        404: { description: 'Tenant not found' },
        409: { description: 'Nothing invoiced for that period' },
      },
    }),
    async (c) => {
      authorize(c, deps.logger, 'corporate:billing:invoice', {});
      const { corporateId } = c.req.valid('param');
      const { billingPeriod } = c.req.valid('json');
      const tenant = await requireTenant(deps, corporateId);

      const result = await deps.store.corporate.markBookingsPaid(corporateId, billingPeriod);
      if (result.count === 0) {
        throw new ApiError(
          'INVALID_STATE_TRANSITION',
          `No invoiced bookings for ${tenant.legalName} in ${billingPeriod}`,
        );
      }

      await audit(c, deps, {
        action: 'corporate.billing_paid',
        entityType: 'corporate_account',
        entityId: corporateId,
        after: { billingPeriod, ...result },
      });

      return c.json(
        {
          corporateId,
          billingPeriod,
          status: 'PAID' as const,
          bookingsUpdated: result.count,
          amountKobo: result.amountKobo,
        },
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: 'patch',
      path: '/admin/corporate/tenants/{corporateId}/billing-settings',
      tags: ['admin', 'corporate'],
      summary: "Set a tenant's billing cycle length, payment terms and/or credit limit",
      security: [{ bearerAuth: [] }],
      middleware: [authenticate(deps.verifyToken), loadActor(deps.store)],
      request: {
        params: z.object({ corporateId: z.string().min(1) }),
        body: {
          content: { 'application/json': { schema: UpdateCorporateBillingSettingsRequestSchema } },
        },
      },
      responses: {
        200: {
          description: 'Billing settings updated',
          ...json(CorporateBillingSettingsResponseSchema),
        },
        404: { description: 'Tenant not found' },
      },
    }),
    async (c) => {
      authorize(c, deps.logger, 'corporate:billing:configure', {});
      const { corporateId } = c.req.valid('param');
      const patch = c.req.valid('json');
      const before = await requireTenant(deps, corporateId);

      const after = await deps.store.corporate.updateBillingSettings(corporateId, patch);
      await audit(c, deps, {
        action: 'corporate.billing_settings_updated',
        entityType: 'corporate_account',
        entityId: corporateId,
        before: billingSettingsResponse(before),
        after: billingSettingsResponse(after),
      });

      return c.json(billingSettingsResponse(after), 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/admin/corporate/tenants/{corporateId}/suspend',
      tags: ['admin', 'corporate'],
      summary: 'Suspend corporate billing for a tenant (no new employer-billed bookings)',
      security: [{ bearerAuth: [] }],
      middleware: [authenticate(deps.verifyToken), loadActor(deps.store)],
      request: {
        params: z.object({ corporateId: z.string().min(1) }),
        body: { content: { 'application/json': { schema: SuspendCorporateBillingRequestSchema } } },
      },
      responses: {
        200: { description: 'Billing suspended', ...json(CorporateBillingSettingsResponseSchema) },
        404: { description: 'Tenant not found' },
      },
    }),
    async (c) => {
      authorize(c, deps.logger, 'corporate:billing:configure', {});
      const { corporateId } = c.req.valid('param');
      const { reason } = c.req.valid('json');
      await requireTenant(deps, corporateId);

      const after = await deps.store.corporate.suspendBilling(corporateId, 'MANUAL');
      await audit(c, deps, {
        action: 'corporate.billing_suspended',
        entityType: 'corporate_account',
        entityId: corporateId,
        after: { ...billingSettingsResponse(after), reason: reason ?? null },
      });

      return c.json(billingSettingsResponse(after), 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/admin/corporate/tenants/{corporateId}/reactivate',
      tags: ['admin', 'corporate'],
      summary: "Clear a tenant's billing suspension",
      security: [{ bearerAuth: [] }],
      middleware: [authenticate(deps.verifyToken), loadActor(deps.store)],
      request: { params: z.object({ corporateId: z.string().min(1) }) },
      responses: {
        200: {
          description: 'Billing reactivated',
          ...json(CorporateBillingSettingsResponseSchema),
        },
        404: { description: 'Tenant not found' },
      },
    }),
    async (c) => {
      authorize(c, deps.logger, 'corporate:billing:configure', {});
      const { corporateId } = c.req.valid('param');
      await requireTenant(deps, corporateId);

      const after = await deps.store.corporate.reactivateBilling(corporateId);
      await audit(c, deps, {
        action: 'corporate.billing_reactivated',
        entityType: 'corporate_account',
        entityId: corporateId,
        after: billingSettingsResponse(after),
      });

      return c.json(billingSettingsResponse(after), 200);
    },
  );

  return app;
}

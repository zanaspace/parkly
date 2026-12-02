import type {
  CorporateBookingItem,
  CorporateFinanceSummary,
  ListCorporateTenantBillingResponse,
  ListCorporateUnattributedBookingsResponse,
} from '@parkly/contracts';
import { Text } from '@parkly/ui';
import Link from 'next/link';
import { CorporateBackfillAction } from '../../../../components/corporate-backfill-action';
import { CorporateBillingAction } from '../../../../components/corporate-billing-action';
import { CorporateBillingSettings } from '../../../../components/corporate-billing-settings';
import { apiFetch } from '../../../../lib/api';
import { requireAccess } from '../../../../lib/auth/session';
import { billingPeriodLabel, readBillingPeriod } from '../../../../lib/corporate/period';
import { publicEnv } from '../../../../lib/env';
import { formatKobo } from '../../../../lib/lots/copy';

export const metadata = { title: 'Corporate Tenant Billing · Parkly Admin' };

const CORPORATE_READERS = new Set(['ADMIN_FINANCE', 'ADMIN_OPS', 'SUPER_ADMIN']);

const TABS = [
  { id: 'all', label: 'All' },
  { id: 'ACCRUED', label: 'Accrued' },
  { id: 'INVOICED', label: 'Invoiced' },
  { id: 'PAID', label: 'Paid' },
] as const;
type TabId = (typeof TABS)[number]['id'];

const lagosShortTime = new Intl.DateTimeFormat('en-NG', {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  timeZone: 'Africa/Lagos',
});

function statusBadge(status: CorporateBookingItem['status']) {
  if (status === 'PAID') return <span className="pk-badge pk-badge--verified">Paid</span>;
  if (status === 'INVOICED') return <span className="pk-badge pk-badge--submitted">Invoiced</span>;
  return <span className="pk-badge pk-badge--live">Accrued</span>;
}

export default async function CorporateTenantBillingPage({
  params,
  searchParams,
}: {
  params: Promise<{ corporateId: string }>;
  searchParams: Promise<{ period?: string; tab?: string }>;
}) {
  const { me, accessToken } = await requireAccess();
  const canRead = me.roles.some((r) => CORPORATE_READERS.has(r.role));
  const { corporateId } = await params;
  const search = await searchParams;
  const period = readBillingPeriod(search);
  const currentTab: TabId = TABS.some((t) => t.id === search.tab) ? (search.tab as TabId) : 'all';

  if (!canRead) {
    return (
      <main className="pk-page pk-page--wide pk-stack">
        <div className="pk-card">
          <Text variant="heading-md">Restricted Access</Text>
          <Text tone="secondary">
            Corporate billing is restricted to ADMIN_FINANCE, ADMIN_OPS and SUPER_ADMIN roles.
          </Text>
        </div>
      </main>
    );
  }

  const [tenantsRes, financeRes, bookingsRes, unattributedRes] = await Promise.all([
    apiFetch<ListCorporateTenantBillingResponse>(
      publicEnv().apiUrl,
      `/v1/admin/corporate/tenants?period=${period}`,
      accessToken,
    ).catch(() => null),
    apiFetch<CorporateFinanceSummary>(
      publicEnv().apiUrl,
      `/v1/admin/corporate/tenants/${corporateId}/finance?period=${period}`,
      accessToken,
    ).catch(() => null),
    apiFetch<{ bookings: CorporateBookingItem[]; total: number }>(
      publicEnv().apiUrl,
      `/v1/admin/corporate/tenants/${corporateId}/bookings?period=${period}&limit=100${
        currentTab !== 'all' ? `&status=${currentTab}` : ''
      }`,
      accessToken,
    ).catch(() => null),
    apiFetch<ListCorporateUnattributedBookingsResponse>(
      publicEnv().apiUrl,
      `/v1/admin/corporate/tenants/${corporateId}/unattributed`,
      accessToken,
    ).catch(() => null),
  ]);

  const tenant = tenantsRes?.tenants.find((t) => t.corporateId === corporateId);
  const bookings = bookingsRes?.bookings ?? [];
  const unattributed = unattributedRes?.bookings ?? [];
  const unattributedAmountKobo = unattributed.reduce(
    (sum, b) => sum + b.priceKobo + Math.round(b.priceKobo * 0.075),
    0,
  );

  if (!tenant) {
    return (
      <main className="pk-page pk-page--wide pk-stack">
        <div className="pk-card">
          <Text variant="heading-md">Corporate tenant not found</Text>
          <Text tone="secondary">
            No active corporate account matches that id. <Link href="/corporate">Back to list</Link>
          </Text>
        </div>
      </main>
    );
  }

  return (
    <main className="pk-page pk-page--wide pk-stack">
      <div>
        <Link
          href={`/corporate?period=${period}`}
          className="pk-link"
          style={{ fontSize: '0.85rem' }}
        >
          ← All corporate tenants
        </Link>
        <Text variant="heading-xl" as="h1">
          {tenant.legalName}
        </Text>
        <Text variant="body-sm" tone="secondary">
          <span style={{ fontFamily: 'monospace' }}>{tenant.slug}</span> · {tenant.billingTier} tier
          · {billingPeriodLabel(period)}
        </Text>
      </div>

      <CorporateBackfillAction
        corporateId={corporateId}
        bookingsCount={unattributed.length}
        amountKobo={unattributedAmountKobo}
      />

      <CorporateBillingSettings
        corporateId={corporateId}
        billingCycleDays={tenant.billingCycleDays}
        paymentTermsDays={tenant.paymentTermsDays}
        creditLimitKobo={tenant.creditLimitKobo}
        outstandingKobo={tenant.outstandingKobo}
        isSuspended={tenant.isSuspended}
        suspensionReason={tenant.suspensionReason}
      />

      <div className="pk-stat-grid">
        <div className="pk-stat-card">
          <Text variant="label-md" tone="secondary">
            Accrued (not yet invoiced)
          </Text>
          <div className="pk-stat-count">{formatKobo(tenant.accruedAmountKobo)}</div>
          <Text variant="caption" tone="tertiary">
            {tenant.accruedCount} {tenant.accruedCount === 1 ? 'booking' : 'bookings'}
          </Text>
        </div>
        <div className="pk-stat-card">
          <Text variant="label-md" tone="secondary">
            Invoiced (awaiting settlement)
          </Text>
          <div className="pk-stat-count">{formatKobo(tenant.invoicedAmountKobo)}</div>
          <Text variant="caption" tone="tertiary">
            {tenant.invoicedCount} {tenant.invoicedCount === 1 ? 'booking' : 'bookings'}
          </Text>
        </div>
        <div className="pk-stat-card">
          <Text variant="label-md" tone="secondary">
            Paid
          </Text>
          <div className="pk-stat-count" style={{ color: '#16a34a' }}>
            {formatKobo(tenant.paidAmountKobo)}
          </div>
        </div>
        <div className="pk-stat-card">
          <Text variant="label-md" tone="secondary">
            Active drivers this period
          </Text>
          <div className="pk-stat-count">{tenant.activeDrivers}</div>
        </div>
      </div>

      <div
        className="pk-card"
        style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap', alignItems: 'flex-start' }}
      >
        <div style={{ flex: 1, minWidth: '14rem' }}>
          <Text variant="heading-sm">Bill this period</Text>
          <Text variant="caption" tone="secondary">
            Moves bookings through Accrued → Invoiced → Paid. The reference is a label for your
            records; a formal PDF/ERP invoice is Sprint CORP-05 future work.
          </Text>
        </div>
        <CorporateBillingAction
          corporateId={corporateId}
          billingPeriod={period}
          action="invoice"
          bookingsCount={tenant.accruedCount}
          amountKobo={tenant.accruedAmountKobo}
        />
        <CorporateBillingAction
          corporateId={corporateId}
          billingPeriod={period}
          action="mark-paid"
          bookingsCount={tenant.invoicedCount}
          amountKobo={tenant.invoicedAmountKobo}
        />
        {financeRes && financeRes.vatKobo > 0 && (
          <Text variant="caption" tone="tertiary" style={{ alignSelf: 'center' }}>
            Includes {formatKobo(financeRes.vatKobo)} of 7.5% FIRS VAT this period.
          </Text>
        )}
      </div>

      <Text variant="heading-md" as="h2">
        Who booked
      </Text>

      <nav className="pk-tab-nav" aria-label="Booking status filter">
        {TABS.map((t) => (
          <Link
            key={t.id}
            className={`pk-tab-item ${t.id === currentTab ? 'pk-tab-item--active' : ''}`}
            href={`/corporate/${corporateId}?period=${period}${t.id === 'all' ? '' : `&tab=${t.id}`}`}
          >
            {t.label}
          </Link>
        ))}
      </nav>

      {bookings.length === 0 ? (
        <div className="pk-card" style={{ textAlign: 'center', padding: '2rem' }}>
          <Text variant="heading-sm">No bookings in this view</Text>
          <Text tone="secondary">No corporate bookings matched this period and status filter.</Text>
        </div>
      ) : (
        <div className="pk-table-wrap">
          <table className="pk-table">
            <thead>
              <tr>
                <th scope="col">Driver</th>
                <th scope="col">Vehicle</th>
                <th scope="col">Car Park</th>
                <th scope="col">Stay Window</th>
                <th scope="col">Cost Center</th>
                <th scope="col">Charge (incl. VAT)</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {bookings.map((b) => (
                <tr key={b.id}>
                  <td>
                    <Text variant="body-sm" style={{ fontWeight: 600 }}>
                      {b.driverName ?? 'Corporate Driver'}
                    </Text>
                    {b.workEmail && (
                      <Text variant="caption" tone="tertiary">
                        {b.workEmail}
                      </Text>
                    )}
                  </td>
                  <td>
                    <Text variant="body-sm" style={{ fontFamily: 'monospace' }}>
                      {b.vehiclePlate ?? '—'}
                    </Text>
                  </td>
                  <td>
                    <Text variant="body-sm">{b.lotName ?? 'Parkly Lot'}</Text>
                  </td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    <Text variant="body-sm">
                      {b.startsAt ? lagosShortTime.format(new Date(b.startsAt)) : '—'}
                      {b.endsAt ? ` → ${lagosShortTime.format(new Date(b.endsAt))}` : ''}
                    </Text>
                  </td>
                  <td>
                    <Text variant="body-sm">{b.costCenterName ?? 'General Operations'}</Text>
                  </td>
                  <td>
                    <Text variant="body-sm" style={{ fontWeight: 600 }}>
                      {formatKobo(b.amountKobo + b.vatKobo)}
                    </Text>
                  </td>
                  <td>{statusBadge(b.status)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </main>
  );
}

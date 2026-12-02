import type { ListCorporateTenantBillingResponse } from '@parkly/contracts';
import { Text } from '@parkly/ui';
import Link from 'next/link';
import { apiFetch } from '../../../lib/api';
import { requireAccess } from '../../../lib/auth/session';
import { publicEnv } from '../../../lib/env';
import { formatKobo } from '../../../lib/lots/copy';
import {
  billingPeriodLabel,
  readBillingPeriod,
  shiftBillingPeriod,
} from '../../../lib/corporate/period';

export const metadata = { title: 'Corporate Billing · Parkly Admin' };

const CORPORATE_READERS = new Set(['ADMIN_FINANCE', 'ADMIN_OPS', 'SUPER_ADMIN']);

export default async function CorporateBillingPage({
  searchParams,
}: {
  searchParams: Promise<{ period?: string }>;
}) {
  const { me, accessToken } = await requireAccess();
  const canRead = me.roles.some((r) => CORPORATE_READERS.has(r.role));
  const params = await searchParams;
  const period = readBillingPeriod(params);
  const prevPeriod = shiftBillingPeriod(period, -1);
  const nextPeriod = shiftBillingPeriod(period, 1);

  let tenants: ListCorporateTenantBillingResponse['tenants'] = [];
  if (canRead) {
    try {
      const res = await apiFetch<ListCorporateTenantBillingResponse>(
        publicEnv().apiUrl,
        `/v1/admin/corporate/tenants?period=${period}`,
        accessToken,
      );
      tenants = res.tenants;
    } catch {
      tenants = [];
    }
  }

  const totals = tenants.reduce(
    (acc, t) => ({
      accrued: acc.accrued + t.accruedAmountKobo,
      invoiced: acc.invoiced + t.invoicedAmountKobo,
      paid: acc.paid + t.paidAmountKobo,
      drivers: acc.drivers + t.activeDrivers,
    }),
    { accrued: 0, invoiced: 0, paid: 0, drivers: 0 },
  );
  const activeTenants = tenants.filter(
    (t) => t.accruedCount + t.invoicedCount + t.paidCount > 0,
  ).length;

  return (
    <main className="pk-page pk-page--wide pk-stack">
      <div>
        <Text variant="heading-xl" as="h1">
          Corporate Billing
        </Text>
        <Text variant="body-sm" tone="secondary">
          Every employer-sponsored parking booking, by company: who booked, what has accrued this
          period, and what still needs invoicing. Reflects the <code>corporate_bookings</code>{' '}
          attribution recorded at checkout (Sprint CORP-05).
        </Text>
      </div>

      {!canRead && (
        <div className="pk-card">
          <Text variant="heading-md">Restricted Access</Text>
          <Text tone="secondary">
            Corporate billing is restricted to ADMIN_FINANCE, ADMIN_OPS and SUPER_ADMIN roles.
          </Text>
        </div>
      )}

      {canRead && (
        <>
          <nav className="pk-tab-nav" aria-label="Billing period" style={{ alignItems: 'center' }}>
            <Link className="pk-nav-link" href={`/corporate?period=${prevPeriod}`}>
              ← Prior month
            </Link>
            <Text variant="label-md" style={{ fontWeight: 700, padding: '0 0.5rem' }}>
              {billingPeriodLabel(period)}
            </Text>
            <Link className="pk-nav-link" href={`/corporate?period=${nextPeriod}`}>
              Next month →
            </Link>
          </nav>

          <div className="pk-stat-grid">
            <div className="pk-stat-card">
              <Text variant="label-md" tone="secondary">
                Accrued, not yet invoiced
              </Text>
              <div className="pk-stat-count">{formatKobo(totals.accrued)}</div>
              <Text variant="caption" tone="tertiary">
                Across {activeTenants} {activeTenants === 1 ? 'company' : 'companies'} this period
              </Text>
            </div>
            <div className="pk-stat-card">
              <Text variant="label-md" tone="secondary">
                Invoiced, awaiting settlement
              </Text>
              <div className="pk-stat-count">{formatKobo(totals.invoiced)}</div>
            </div>
            <div className="pk-stat-card">
              <Text variant="label-md" tone="secondary">
                Paid this period
              </Text>
              <div className="pk-stat-count" style={{ color: '#16a34a' }}>
                {formatKobo(totals.paid)}
              </div>
            </div>
            <div className="pk-stat-card">
              <Text variant="label-md" tone="secondary">
                Active corporate drivers
              </Text>
              <div className="pk-stat-count">{totals.drivers}</div>
            </div>
          </div>

          {tenants.length === 0 ? (
            <div className="pk-card" style={{ textAlign: 'center', padding: '3rem 1.5rem' }}>
              <Text variant="heading-md">No corporate tenants found</Text>
              <Text tone="secondary">No companies are provisioned for corporate parking yet.</Text>
            </div>
          ) : (
            <div className="pk-table-wrap">
              <table className="pk-table">
                <thead>
                  <tr>
                    <th scope="col">Company</th>
                    <th scope="col">Tier</th>
                    <th scope="col">Active Drivers</th>
                    <th scope="col">Accrued</th>
                    <th scope="col">Invoiced</th>
                    <th scope="col">Paid</th>
                    <th scope="col">Last Booking</th>
                    <th scope="col" style={{ textAlign: 'right' }}>
                      Action
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {tenants.map((t) => (
                    <tr key={t.corporateId}>
                      <td>
                        <Link
                          className="pk-link"
                          href={`/corporate/${t.corporateId}?period=${period}`}
                          style={{ fontWeight: 600 }}
                        >
                          {t.legalName}
                        </Link>
                        {t.isSuspended && (
                          <span
                            className="pk-badge pk-badge--rejected"
                            style={{ marginLeft: '0.5rem' }}
                          >
                            Suspended
                          </span>
                        )}
                        <div>
                          <Text
                            variant="caption"
                            tone="tertiary"
                            style={{ fontFamily: 'monospace' }}
                          >
                            {t.slug}
                          </Text>
                        </div>
                      </td>
                      <td>
                        <span className="pk-badge">{t.billingTier}</span>
                      </td>
                      <td>{t.activeDrivers}</td>
                      <td>
                        <Text
                          variant="body-sm"
                          style={{ fontWeight: t.accruedCount > 0 ? 700 : 400 }}
                        >
                          {formatKobo(t.accruedAmountKobo)}
                        </Text>
                        <Text variant="caption" tone="tertiary">
                          {t.accruedCount} {t.accruedCount === 1 ? 'booking' : 'bookings'}
                        </Text>
                      </td>
                      <td>
                        <Text variant="body-sm">{formatKobo(t.invoicedAmountKobo)}</Text>
                        <Text variant="caption" tone="tertiary">
                          {t.invoicedCount} {t.invoicedCount === 1 ? 'booking' : 'bookings'}
                        </Text>
                      </td>
                      <td>
                        <Text variant="body-sm" style={{ color: '#16a34a' }}>
                          {formatKobo(t.paidAmountKobo)}
                        </Text>
                      </td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <Text variant="caption" tone="secondary">
                          {t.lastBookingAt
                            ? new Date(t.lastBookingAt).toLocaleDateString('en-GB', {
                                day: 'numeric',
                                month: 'short',
                              })
                            : '—'}
                        </Text>
                      </td>
                      <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                        <Link
                          className="pk-nav-link"
                          href={`/corporate/${t.corporateId}?period=${period}`}
                        >
                          Open →
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </main>
  );
}

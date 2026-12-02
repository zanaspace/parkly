'use client';

import { useEffect, useState } from 'react';
import { Text } from '@parkly/ui';
import type { CorporateMemberDetail } from '@parkly/contracts';
import { publicEnv } from '../../../../../lib/env';
import type { ResolvedTenant } from '../../data/corporate-tenant';

const lagosDate = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'Africa/Lagos',
});

const ROLE_LABEL: Record<CorporateMemberDetail['role'], string> = {
  CORP_ADMIN: 'Corporate Admin',
  HR_MANAGER: 'HR Manager',
  FLEET_DISPATCHER: 'Fleet Dispatcher',
  SECURITY_GUARD: 'Security Guard',
  EMPLOYEE: 'Employee',
};

export function CorporateStaffRoster({ slug }: { tenant: ResolvedTenant; slug: string }) {
  const [members, setMembers] = useState<CorporateMemberDetail[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    async function fetchMembers() {
      setLoading(true);
      try {
        const res = await fetch(`${publicEnv().apiUrl}/v1/corp/${slug}/members`);
        if (res.ok && !cancelled) {
          const data = (await res.json()) as { members: CorporateMemberDetail[] };
          setMembers(data.members);
        }
      } catch {
        if (!cancelled) setMembers([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    fetchMembers();
    return () => {
      cancelled = true;
    };
  }, [slug]);

  return (
    <section
      className="pk-card"
      style={{
        background: 'var(--pk-color-bg-surface)',
        padding: '1.75rem',
        display: 'flex',
        flexDirection: 'column',
        gap: '1.25rem',
      }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '0.75rem',
        }}
      >
        <div>
          <Text variant="heading-md">Staff & Employees</Text>
          <Text variant="body-sm" tone="secondary">
            Everyone linked to your corporate parking plan by work-email verification, a CSV roster
            upload, or your company&apos;s email domain — this is separate from the join-code Field
            & Fleet Driver Directory above.
          </Text>
        </div>
        <span className="pk-badge pk-badge--brand-subtle">
          {members.length} {members.length === 1 ? 'person' : 'people'} linked
        </span>
      </div>

      {loading ? (
        <div
          style={{ padding: '2rem', textAlign: 'center', color: 'var(--pk-color-text-secondary)' }}
        >
          Loading staff directory...
        </div>
      ) : members.length === 0 ? (
        <div
          style={{ padding: '2rem', textAlign: 'center', color: 'var(--pk-color-text-secondary)' }}
        >
          No one has linked their work email to this company yet. Staff link themselves from the
          Parkly app under Account → Linked Workplaces.
        </div>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table
            style={{
              width: '100%',
              minWidth: '640px',
              borderCollapse: 'collapse',
              textAlign: 'left',
              fontSize: '0.9rem',
            }}
          >
            <thead>
              <tr
                style={{
                  borderBottom: '1px solid var(--pk-color-border-subtle)',
                  color: 'var(--pk-color-text-secondary)',
                }}
              >
                <th style={{ padding: '0.75rem 0.5rem' }}>Name</th>
                <th style={{ padding: '0.75rem 0.5rem' }}>Work Email</th>
                <th style={{ padding: '0.75rem 0.5rem' }}>Role</th>
                <th style={{ padding: '0.75rem 0.5rem' }}>Cost Center</th>
                <th style={{ padding: '0.75rem 0.5rem' }}>Linked</th>
              </tr>
            </thead>
            <tbody>
              {members.map((m) => (
                <tr key={m.id} style={{ borderBottom: '1px solid var(--pk-color-border-subtle)' }}>
                  <td style={{ padding: '0.75rem 0.5rem', fontWeight: 600 }}>{m.driverName}</td>
                  <td style={{ padding: '0.75rem 0.5rem' }}>{m.workEmail ?? '—'}</td>
                  <td style={{ padding: '0.75rem 0.5rem' }}>{ROLE_LABEL[m.role]}</td>
                  <td style={{ padding: '0.75rem 0.5rem' }}>{m.costCenterName ?? 'Unassigned'}</td>
                  <td style={{ padding: '0.75rem 0.5rem', whiteSpace: 'nowrap' }}>
                    {lagosDate.format(new Date(m.createdAt))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

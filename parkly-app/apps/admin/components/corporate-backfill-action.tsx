'use client';

import { Button, Text } from '@parkly/ui';
import { useState } from 'react';
import { backfillCorporateBookingsAction } from '../lib/corporate/actions';
import { formatKobo } from '../lib/lots/copy';

export function CorporateBackfillAction({
  corporateId,
  bookingsCount,
  amountKobo,
}: {
  corporateId: string;
  bookingsCount: number;
  amountKobo: number;
}) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  if (bookingsCount === 0) return null;

  if (done) {
    return (
      <div
        className="pk-card"
        style={{
          padding: '1rem',
          background: '#f0fdf4',
          border: '1px solid #bbf7d0',
          display: 'flex',
          alignItems: 'center',
          gap: '0.5rem',
        }}
      >
        <span className="pk-badge pk-badge--approved">Backfilled</span>
        <Text variant="body-sm" tone="secondary">
          Those bookings now appear below and count toward this period&apos;s accrual.
        </Text>
      </div>
    );
  }

  const handleConfirm = async () => {
    setLoading(true);
    setError(null);
    const res = await backfillCorporateBookingsAction({ corporateId });
    setLoading(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setDone(true);
  };

  return (
    <div
      className="pk-card"
      style={{
        padding: '1rem',
        background: '#fffbeb',
        border: '1px solid #fde68a',
        display: 'flex',
        flexDirection: 'column',
        gap: '0.5rem',
      }}
    >
      <Text variant="label-md" style={{ fontWeight: 700 }}>
        {bookingsCount} {bookingsCount === 1 ? 'booking' : 'bookings'} by linked drivers{' '}
        {bookingsCount === 1 ? "isn't" : "aren't"} charged to this company yet
      </Text>
      <Text variant="caption" tone="secondary">
        These drivers are verified members of this company, parked with the Corporate profile
        active, but the charge was never attributed here — most often because it happened before a
        fix, or an attempt silently failed at checkout. Backfilling adds them as Accrued (
        {formatKobo(amountKobo)} total) so they can be invoiced normally.
      </Text>
      {error && (
        <Text variant="caption" style={{ color: '#b91c1c' }}>
          {error}
        </Text>
      )}
      <div>
        {!open ? (
          <Button variant="secondary" onClick={() => setOpen(true)}>
            Review & backfill
          </Button>
        ) : (
          <div style={{ display: 'flex', gap: '0.5rem' }}>
            <Button
              type="button"
              variant="secondary"
              onClick={() => setOpen(false)}
              disabled={loading}
            >
              Cancel
            </Button>
            <Button type="button" onClick={handleConfirm} disabled={loading}>
              {loading ? 'Backfilling…' : `Confirm: attribute ${bookingsCount} to this company`}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

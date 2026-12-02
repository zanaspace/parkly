'use client';

import { Button, Text } from '@parkly/ui';
import { useState } from 'react';
import {
  markCorporateBillingInvoicedAction,
  markCorporateBillingPaidAction,
} from '../lib/corporate/actions';
import { formatKobo } from '../lib/lots/copy';

export function CorporateBillingAction({
  corporateId,
  billingPeriod,
  action,
  bookingsCount,
  amountKobo,
}: {
  corporateId: string;
  billingPeriod: string;
  action: 'invoice' | 'mark-paid';
  bookingsCount: number;
  amountKobo: number;
}) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ invoiceReference?: string } | null>(null);

  const copy =
    action === 'invoice'
      ? {
          button: 'Mark Period Invoiced',
          confirmTitle: 'Invoice this billing period?',
          confirmBody: `Moves ${bookingsCount} accrued ${bookingsCount === 1 ? 'booking' : 'bookings'} (${formatKobo(amountKobo)}) to Invoiced for ${billingPeriod}.`,
          confirming: 'Marking invoiced…',
          doneLabel: 'Invoiced',
        }
      : {
          button: 'Mark Invoice Paid',
          confirmTitle: 'Mark this invoice paid?',
          confirmBody: `Moves ${bookingsCount} invoiced ${bookingsCount === 1 ? 'booking' : 'bookings'} (${formatKobo(amountKobo)}) to Paid for ${billingPeriod}, once the employer's settlement has cleared.`,
          confirming: 'Marking paid…',
          doneLabel: 'Paid',
        };

  if (done) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
        <span className="pk-badge pk-badge--approved">{copy.doneLabel}</span>
        {done.invoiceReference && (
          <Text variant="caption" tone="tertiary" style={{ fontFamily: 'monospace' }}>
            {done.invoiceReference}
          </Text>
        )}
      </div>
    );
  }

  if (bookingsCount === 0) return null;

  if (!open) {
    return (
      <Button
        variant={action === 'invoice' ? 'primary' : 'secondary'}
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
      >
        {copy.button}
      </Button>
    );
  }

  const handleConfirm = async () => {
    setLoading(true);
    setError(null);
    const res =
      action === 'invoice'
        ? await markCorporateBillingInvoicedAction({ corporateId, billingPeriod })
        : await markCorporateBillingPaidAction({ corporateId, billingPeriod });
    setLoading(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setDone({ invoiceReference: res.result.invoiceReference });
  };

  return (
    <div
      className="pk-card"
      style={{
        padding: '0.75rem',
        maxWidth: '22rem',
        display: 'flex',
        flexDirection: 'column',
        gap: '0.5rem',
      }}
    >
      <Text variant="label-md" style={{ fontWeight: 600 }}>
        {copy.confirmTitle}
      </Text>
      <Text variant="caption" tone="secondary">
        {copy.confirmBody}
      </Text>
      {error && (
        <Text variant="caption" style={{ color: '#b91c1c' }}>
          {error}
        </Text>
      )}
      <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end' }}>
        <Button
          type="button"
          variant="secondary"
          onClick={() => {
            setOpen(false);
            setError(null);
          }}
          disabled={loading}
        >
          Cancel
        </Button>
        <Button type="button" onClick={handleConfirm} disabled={loading}>
          {loading ? copy.confirming : 'Confirm'}
        </Button>
      </div>
    </div>
  );
}

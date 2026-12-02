'use client';

import type { CorporateBillingSuspensionReason } from '@parkly/contracts';
import { Button, Input, Text } from '@parkly/ui';
import { useState } from 'react';
import {
  reactivateCorporateBillingAction,
  suspendCorporateBillingAction,
  updateCorporateBillingSettingsAction,
} from '../lib/corporate/actions';
import { formatKobo } from '../lib/lots/copy';

const SUSPENSION_COPY: Record<CorporateBillingSuspensionReason, string> = {
  MANUAL: 'Suspended by an admin',
  OVERDUE_INVOICE: 'Suspended: an invoice is past its payment terms',
  CREDIT_LIMIT_EXCEEDED: 'Over its credit limit',
};

export function CorporateBillingSettings({
  corporateId,
  billingCycleDays,
  paymentTermsDays,
  creditLimitKobo,
  outstandingKobo,
  isSuspended,
  suspensionReason,
}: {
  corporateId: string;
  billingCycleDays: number;
  paymentTermsDays: number;
  creditLimitKobo: number | null;
  outstandingKobo: number;
  isSuspended: boolean;
  suspensionReason: CorporateBillingSuspensionReason | null;
}) {
  const [cycleDays, setCycleDays] = useState(String(billingCycleDays));
  const [termsDays, setTermsDays] = useState(String(paymentTermsDays));
  const [limitKobo, setLimitKobo] = useState(
    creditLimitKobo !== null ? String(Math.round(creditLimitKobo / 100)) : '',
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [suspended, setSuspended] = useState(isSuspended);
  const [reason, setReason] = useState(suspensionReason);

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    const res = await updateCorporateBillingSettingsAction({
      corporateId,
      billingCycleDays: Number(cycleDays),
      paymentTermsDays: Number(termsDays),
      creditLimitKobo: limitKobo.trim() === '' ? null : Math.round(Number(limitKobo) * 100),
    });
    setSaving(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setCycleDays(String(res.result.billingCycleDays));
    setTermsDays(String(res.result.paymentTermsDays));
    setLimitKobo(
      res.result.creditLimitKobo !== null
        ? String(Math.round(res.result.creditLimitKobo / 100))
        : '',
    );
  };

  const handleSuspend = async () => {
    setSaving(true);
    setError(null);
    const res = await suspendCorporateBillingAction({ corporateId });
    setSaving(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setSuspended(res.result.isSuspended);
    setReason(res.result.suspensionReason);
  };

  const handleReactivate = async () => {
    setSaving(true);
    setError(null);
    const res = await reactivateCorporateBillingAction({ corporateId });
    setSaving(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setSuspended(res.result.isSuspended);
    setReason(res.result.suspensionReason);
  };

  return (
    <div className="pk-card" style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
        <Text variant="heading-sm">Billing settings</Text>
        {suspended && (
          <span className="pk-badge pk-badge--rejected">
            {reason ? SUSPENSION_COPY[reason] : 'Suspended'}
          </span>
        )}
      </div>
      <Text variant="caption" tone="secondary">
        0 = legacy calendar-month billing. A positive number of days starts a rolling cycle from
        today. Outstanding exposure right now: {formatKobo(outstandingKobo)}
        {creditLimitKobo !== null
          ? ` of a ${formatKobo(creditLimitKobo)} limit`
          : ' (no limit set)'}
        .
      </Text>

      <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
        <Input
          label="Billing cycle (days)"
          type="number"
          min={0}
          max={365}
          value={cycleDays}
          onChange={(e) => setCycleDays(e.target.value)}
          style={{ width: '10rem' }}
        />
        <Input
          label="Payment terms (days)"
          type="number"
          min={0}
          max={365}
          value={termsDays}
          onChange={(e) => setTermsDays(e.target.value)}
          style={{ width: '10rem' }}
        />
        <Input
          label="Credit limit (₦, blank = unlimited)"
          type="number"
          min={0}
          value={limitKobo}
          onChange={(e) => setLimitKobo(e.target.value)}
          style={{ width: '12rem' }}
        />
      </div>

      {error && (
        <Text variant="caption" style={{ color: '#b91c1c' }}>
          {error}
        </Text>
      )}

      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
        <Button type="button" onClick={handleSave} disabled={saving}>
          {saving ? 'Saving…' : 'Save billing settings'}
        </Button>
        {suspended ? (
          <Button type="button" variant="secondary" onClick={handleReactivate} disabled={saving}>
            Reactivate billing
          </Button>
        ) : (
          <Button type="button" variant="secondary" onClick={handleSuspend} disabled={saving}>
            Suspend billing
          </Button>
        )}
      </div>
    </div>
  );
}

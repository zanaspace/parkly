# 0025 — Corporate billing: configurable cycle, credit limit, and suspension

- **Status:** Accepted
- **Date:** 2026-12-02
- **Deciders:** Product owner, engineering lead
- **Related:** ADR 0004 (Paystack split payments, no stored value), doc 00 §3.5–3.6, doc 05 (security), FR-EMP-002, FR-EMP-005, Never-do #1 (no stored value), #8 (prices only from server)

## Context

Every corporate-sponsored booking pays the parking operator immediately
(`settleCorporateBooking`); the employer is billed later through a bulk
`ACCRUED → INVOICED → PAID` sweep on a fixed calendar-month cycle
(`currentBillingPeriod()`, hard-coded `YYYY-MM`). Before this change there was
no limit on how much a company could owe before being invoiced, no due date,
and no way to stop extending corporate billing to a company whose last
invoice was never paid — an employer's unbilled exposure was unbounded, and
Parkly had no mechanism to stop paying operators on a company's behalf once
that company stopped paying Parkly back.

We considered addressing this by giving employers a prepaid "wallet"
balance on the platform (debited per booking, topped up via Paystack), but
that re-creates exactly the stored-value liability Parkly deliberately
avoided in ADR 0004 (no stored balances, no credits redeemable for cash;
Never-do #1) — it only relocates the risk rather than resolving it.

We also looked at how a comparable Nigerian B2B mobility product (Shuttlers)
manages this: a pre-sold subscription/seat model with short (10/20 working
day) billing cycles, rather than open-ended net terms on a calendar month.

## Options considered

1. **Prepaid wallet balance per employer, serviced by Paystack.** Rejected:
   reintroduces stored value (Never-do #1); the regulatory/custody problem
   doesn't go away, it just moves from "unbilled exposure" to "wallet
   balance we're holding."
2. **Keep the fixed calendar-month cycle, add only a hard cutoff date.**
   Rejected: doesn't let Parkly match whatever payment terms are actually
   negotiated with a given employer (some want net-7, some net-30), and
   doesn't bound exposure mid-cycle.
3. **Per-tenant configurable billing cycle + credit limit + suspension gate,
   checked before every employer-billed charge.** Chosen. Keeps the existing
   "operator paid immediately, employer billed later" model (no stored
   value), but bounds exposure and lets Parkly shorten the cycle for riskier
   or newly onboarded tenants without touching card rails.

## Decision

### Configurable billing cycle (replaces the fixed calendar month)

- `corporate_accounts.billing_cycle_days` (default `0`): `0` means legacy
  calendar-month billing, keyed `YYYY-MM` — byte-identical behavior to
  before this change. A positive integer `N` means a rolling `N`-day cycle
  anchored at `billing_anchor_at`, keyed by the cycle's start date
  (`YYYY-MM-DD`). Cycle boundaries are computed from the anchor with integer
  cycle-count arithmetic (`cycleIndex = floor((now − anchor) / (N days))`),
  not by adding `N` days repeatedly, so cycles never drift.
- **Rollout:** every existing tenant keeps `billingCycleDays = 0` (unchanged
  monthly cadence); only newly created tenants default to a shorter
  `NEW_TENANT_DEFAULT_CYCLE_DAYS = 14`. Admins can opt any tenant into a
  custom cycle length to match a negotiated contract, or reset the anchor to
  start a fresh cycle from today.

### Credit limit

- `corporate_accounts.credit_limit_kobo` (nullable, default `null` =
  unlimited — today's behavior, unchanged for every tenant until an admin
  sets one). The limit bounds outstanding exposure: the sum of
  `ACCRUED + INVOICED` amounts (incl. VAT) for that tenant, plus the
  incoming charge.

### Suspension

- `corporate_accounts.billing_suspended_at` /
  `billing_suspended_reason` (`MANUAL | OVERDUE_INVOICE |
  CREDIT_LIMIT_EXCEEDED`). An admin can suspend/reactivate manually; the
  system also auto-detects and persists an `OVERDUE_INVOICE` suspension the
  first time an `INVOICED` booking is found past `payment_terms_days`
  (default 7) of its `invoiced_at` — checked lazily on each eligibility
  check rather than via a scheduled job, so no new cron/Vercel Schedules
  infrastructure is needed.

### Eligibility gate (new check before every employer-billed charge)

`getBillingEligibility(corporateId, incomingAmountKobo, at)` runs, in order:
suspended? → overdue invoice? (persists suspension on first detection) →
would this charge exceed the credit limit? → eligible. It is called before
`POST /bookings` attributes a booking to an employer, and before
`POST /bookings/{id}/overstay/pay` charges an overstay to an employer.

**On decline, the charge never silently fails and the employer is never
over-billed:** the booking/overstay falls through to the pre-existing
normal driver-paid checkout flow — the same code path already used when a
booking isn't corporate-attributed at all. The parking operator is paid
exactly as before in every case; only *who* pays (driver vs. employer)
changes based on eligibility.

### Admin control surface

New authz rule `corporate:billing:configure` (`ADMIN_FINANCE`,
`SUPER_ADMIN` — the same bar as invoicing) gates three new admin routes:
`PATCH .../billing-settings`, `POST .../suspend`, `POST .../reactivate`,
each audited.

## Consequences

- Corporate employer exposure is now bounded and visible per tenant
  (cycle window, outstanding vs. limit, suspension state) instead of
  unbounded and invisible.
- No existing tenant's behavior changes on deploy: no credit limit is
  retroactively applied, and existing tenants keep their current ~monthly
  cadence until an admin explicitly opts them into a shorter cycle.
- Parking operators are unaffected either way — they are still paid
  immediately on every corporate-flagged booking; this ADR only changes how
  and whether the employer is later billed for it.
- No new stored-value surface is introduced; the wallet idea discussed above
  was explicitly rejected for this reason.
- Follow-up (not in this change): a scheduled digest/notification when a
  tenant approaches its credit limit or is auto-suspended, so finance ops
  doesn't have to notice it in the admin console.

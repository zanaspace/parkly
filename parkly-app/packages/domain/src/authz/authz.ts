/**
 * Authorisation as a pure function (doc 05 §5). Deny by default: an action is
 * allowed only if a rule below grants it to one of the actor's roles AND the
 * resource is inside that role's scope.
 */

export const ROLES = [
  'DRIVER',
  'OPERATOR_OWNER',
  'OPERATOR_MANAGER',
  'OPERATOR_ATTENDANT',
  'ADMIN_SUPPORT',
  'ADMIN_OPS',
  'ADMIN_FINANCE',
  'ADMIN_COMPLIANCE',
  'SUPER_ADMIN',
] as const;

export type Role = (typeof ROLES)[number];

export type RoleGrant = { role: Role; operatorId: string | null };

export type Actor = {
  userId: string;
  roles: RoleGrant[];
  /** Attendant lot assignments. */
  lotIds?: string[];
  aal: 'aal1' | 'aal2';
};

export type Resource = { ownerUserId?: string; operatorId?: string; lotId?: string };

type Scope = 'own' | 'operator' | 'lot' | 'platform';
type Rule = { scope: Scope; roles: 'signed-in' | 'any' | readonly Role[] };

/**
 * Every permission the API checks. Add new ones here with their rule.
 * `any` = any role; `signed-in` = also users with no role yet (a new operator
 * signs up by email and has no role until their operator exists).
 */
const RULES = {
  'profile:read:own': { scope: 'own', roles: 'signed-in' },
  'profile:update:own': { scope: 'own', roles: 'any' },
  'consent:write:own': { scope: 'own', roles: 'any' },
  'device:register:own': { scope: 'own', roles: 'any' },
  'session:revoke:own': { scope: 'own', roles: 'signed-in' },
  'operator:create': { scope: 'own', roles: 'signed-in' },
  'vehicle:manage:own': { scope: 'own', roles: ['DRIVER'] },
  'account:delete:own': { scope: 'own', roles: ['DRIVER'] },
  /** Book and pay for parking; see and pay for one's own bookings (doc 02 §6.4). */
  'booking:create:own': { scope: 'own', roles: ['DRIVER'] },
  'booking:read:own': { scope: 'own', roles: ['DRIVER'] },
  'booking:update:own': { scope: 'own', roles: ['DRIVER'] },
  'operator:read': { scope: 'operator', roles: ['OPERATOR_OWNER', 'OPERATOR_MANAGER'] },
  'operator:update': { scope: 'operator', roles: ['OPERATOR_OWNER'] },
  'operator:kyb:read': { scope: 'operator', roles: ['OPERATOR_OWNER', 'OPERATOR_MANAGER'] },
  'operator:kyb:manage': { scope: 'operator', roles: ['OPERATOR_OWNER'] },
  'bank:list': {
    scope: 'platform',
    roles: ['OPERATOR_OWNER', 'OPERATOR_MANAGER', 'ADMIN_OPS', 'ADMIN_FINANCE', 'SUPER_ADMIN'],
  },
  'lot:read': { scope: 'operator', roles: ['OPERATOR_OWNER', 'OPERATOR_MANAGER'] },
  'lot:manage': { scope: 'operator', roles: ['OPERATOR_OWNER', 'OPERATOR_MANAGER'] },
  'operator:members:read': { scope: 'operator', roles: ['OPERATOR_OWNER', 'OPERATOR_MANAGER'] },
  /** FR-OPS-002: the operator's bookings, and the CSV export (audited, watermarked). */
  'operator:bookings:read': { scope: 'operator', roles: ['OPERATOR_OWNER', 'OPERATOR_MANAGER'] },
  'operator:bookings:export': { scope: 'operator', roles: ['OPERATOR_OWNER', 'OPERATOR_MANAGER'] },
  /** FR-OPS-003, FR-OPS-006: revenue and settlement reports, CSV export, monthly statements. */
  'operator:reports:read': { scope: 'operator', roles: ['OPERATOR_OWNER', 'OPERATOR_MANAGER'] },
  'operator:reports:export': { scope: 'operator', roles: ['OPERATOR_OWNER', 'OPERATOR_MANAGER'] },
  /** Owners invite managers and attendants; managers invite attendants (checked per role in the API). */
  'operator:members:invite': { scope: 'operator', roles: ['OPERATOR_OWNER', 'OPERATOR_MANAGER'] },
  'operator:members:remove': { scope: 'operator', roles: ['OPERATOR_OWNER'] },
  'lot:checkin': {
    scope: 'lot',
    roles: ['OPERATOR_OWNER', 'OPERATOR_MANAGER', 'OPERATOR_ATTENDANT'],
  },
  /** Review operator KYB: read details and documents, approve or reject (doc 02 §6.8). */
  'kyb:review': { scope: 'platform', roles: ['ADMIN_OPS', 'ADMIN_COMPLIANCE', 'SUPER_ADMIN'] },
  /** Lot review queue and detail, photo review, lot status changes (go-live, send back, suspend). */
  'lot:review': { scope: 'platform', roles: ['ADMIN_OPS', 'ADMIN_COMPLIANCE', 'SUPER_ADMIN'] },
  /** Doc 03 §4.3: after a suspension, cancel the upcoming bookings with a full refund. */
  'lot:suspension:cancel-bookings': {
    scope: 'platform',
    roles: ['ADMIN_OPS', 'ADMIN_FINANCE', 'SUPER_ADMIN'],
  },
  /** LASPA permit review (doc 03 §4.2). */
  'permit:review': { scope: 'platform', roles: ['ADMIN_OPS', 'ADMIN_COMPLIANCE', 'SUPER_ADMIN'] },
  /** Price changes and site verification are ops work (doc 02 §6.8). */
  'rate-plan:review': { scope: 'platform', roles: ['ADMIN_OPS', 'SUPER_ADMIN'] },
  'lot:verify': { scope: 'platform', roles: ['ADMIN_OPS', 'SUPER_ADMIN'] },
  'audit:read': { scope: 'platform', roles: ['ADMIN_COMPLIANCE', 'SUPER_ADMIN'] },
  'user:sessions:revoke': { scope: 'platform', roles: ['SUPER_ADMIN'] },
  // Support finds a booking by code; waiving money is ops, finance or super admin (L-4).
  'booking:support:read': {
    scope: 'platform',
    roles: ['ADMIN_SUPPORT', 'ADMIN_OPS', 'ADMIN_FINANCE', 'SUPER_ADMIN'],
  },
  'overstay:waive': { scope: 'platform', roles: ['ADMIN_OPS', 'ADMIN_FINANCE', 'SUPER_ADMIN'] },
  /** FR-ADM-003: cancel under the normal policy, or send the ticket again. */
  'booking:admin:cancel': {
    scope: 'platform',
    roles: ['ADMIN_SUPPORT', 'ADMIN_OPS', 'ADMIN_FINANCE', 'SUPER_ADMIN'],
  },
  'booking:ticket:resend': {
    scope: 'platform',
    roles: ['ADMIN_SUPPORT', 'ADMIN_OPS', 'ADMIN_FINANCE', 'SUPER_ADMIN'],
  },
  /** FR-ADM-003: refunds staff choose, and approving them over the threshold (doc 05 §5.1). */
  'booking:refund': { scope: 'platform', roles: ['ADMIN_FINANCE', 'SUPER_ADMIN'] },
  /** Support refunds up to `refund.support_limit_kobo` per booking (doc 03 §4.4). */
  'booking:refund:support': { scope: 'platform', roles: ['ADMIN_SUPPORT'] },
  /** FR-ADM-002: show a driver's full phone or email to support, with a reason (audited). */
  'booking:contact:reveal': {
    scope: 'platform',
    roles: ['ADMIN_SUPPORT', 'ADMIN_OPS', 'ADMIN_FINANCE', 'SUPER_ADMIN'],
  },
  /** Daily payment reconciliation runs and exception items (doc 02 §2.7). */
  'reconciliation:read': { scope: 'platform', roles: ['ADMIN_FINANCE', 'SUPER_ADMIN'] },
  'reconciliation:resolve': { scope: 'platform', roles: ['ADMIN_FINANCE', 'SUPER_ADMIN'] },
  /** Internal visibility into corporate-sponsored bookings across every employer tenant: who
   * booked, what has accrued this billing period, and the invoicing status (Sprint CORP-05). */
  'corporate:billing:read': {
    scope: 'platform',
    roles: ['ADMIN_FINANCE', 'ADMIN_OPS', 'SUPER_ADMIN'],
  },
  /** Mark a corporate tenant's billing period as invoiced or paid (always audited). */
  'corporate:billing:invoice': { scope: 'platform', roles: ['ADMIN_FINANCE', 'SUPER_ADMIN'] },
  /** Set a tenant's billing cycle/payment terms/credit limit, or suspend/reactivate billing. */
  'corporate:billing:configure': { scope: 'platform', roles: ['ADMIN_FINANCE', 'SUPER_ADMIN'] },
  /** Parkly's own revenue across operators: commission, service fees, Paystack fees. */
  'platform:revenue:read': { scope: 'platform', roles: ['ADMIN_FINANCE', 'SUPER_ADMIN'] },
  /** Change an operator's commission rate (applies to new bookings only). */
  'operator:commission:set': { scope: 'platform', roles: ['ADMIN_FINANCE', 'SUPER_ADMIN'] },
  /** FR-INC-001: log, triage, note and resolve incidents (doc 05 §5.1: support opens them). */
  'incident:manage': { scope: 'platform', roles: ['ADMIN_SUPPORT', 'ADMIN_OPS', 'SUPER_ADMIN'] },
  /** NFR-PRIV-001: a driver asks for a copy of their own data (doc 06 section 11). */
  'account:export:own': { scope: 'own', roles: ['DRIVER'] },
  /** NFR-PRIV-001: compliance sees every data request and its due date. */
  'dsar:read': { scope: 'platform', roles: ['ADMIN_COMPLIANCE', 'SUPER_ADMIN'] },
  /** FR-ADM-005: change platform settings and feature flags (always audited with a reason). */
  'platform:settings:manage': { scope: 'platform', roles: ['SUPER_ADMIN'] },
} as const satisfies Record<string, Rule>;

export type Action = keyof typeof RULES;

const AAL2_ROLES: ReadonlySet<Role> = new Set([
  'OPERATOR_OWNER',
  'OPERATOR_MANAGER',
  'ADMIN_SUPPORT',
  'ADMIN_OPS',
  'ADMIN_FINANCE',
  'ADMIN_COMPLIANCE',
  'SUPER_ADMIN',
]);

export function isAdmin(actor: Actor): boolean {
  return actor.roles.some((g) => g.role.startsWith('ADMIN_') || g.role === 'SUPER_ADMIN');
}

/** FR-AUTH-004: admins, operator owners and managers must have completed MFA. */
export function needsAal2(actor: Actor): boolean {
  return actor.roles.some((g) => AAL2_ROLES.has(g.role));
}

function grantCovers(actor: Actor, grant: RoleGrant, scope: Scope, resource: Resource): boolean {
  // An MFA-required role only counts once the session is aal2.
  if (AAL2_ROLES.has(grant.role) && actor.aal !== 'aal2') return false;
  switch (scope) {
    case 'own':
      return resource.ownerUserId === actor.userId;
    case 'platform':
      return true;
    case 'operator':
      return !!resource.operatorId && grant.operatorId === resource.operatorId;
    case 'lot':
      if (!resource.operatorId || grant.operatorId !== resource.operatorId) return false;
      if (grant.role !== 'OPERATOR_ATTENDANT') return true;
      return !!resource.lotId && (actor.lotIds ?? []).includes(resource.lotId);
  }
}

export function can(actor: Actor, action: Action, resource: Resource): boolean {
  const rule: Rule = RULES[action];
  if (rule.scope === 'own') {
    if (resource.ownerUserId !== actor.userId) return false;
    if (rule.roles === 'signed-in') return true;
    if (rule.roles === 'any') return actor.roles.length > 0;
  }
  if (rule.roles === 'signed-in') return false; // only meaningful for own-scope rules
  const allowed = rule.roles === 'any' ? null : new Set<Role>(rule.roles);
  return actor.roles.some(
    (grant) =>
      (allowed === null || allowed.has(grant.role)) &&
      grantCovers(actor, grant, rule.scope, resource),
  );
}

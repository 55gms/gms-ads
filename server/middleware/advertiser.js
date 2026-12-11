import { config } from '../config.js';
import { isUuid } from '../../shared/validators.js';
import { query } from '../db/pool.js';
import { HttpError } from './auth.js';

// Hides the whole advertiser portal while the feature flag is off.
export function requirePortal(_req, _res, next) {
  if (!config.advertiser.enabled) return next(new HttpError(404, 'not_found'));
  next();
}

// Use after requireUser: staff accounts cannot act in the advertiser portal.
export function requireAdvertiser(req, _res, next) {
  if (req.user?.kind !== 'advertiser') return next(new HttpError(403, 'forbidden', 'Sign in with your 55GMS account to use the advertiser portal'));
  next();
}

const ROLE_RANK = { viewer: 1, manager: 2, owner: 3 };
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

// Resolves :orgId against the signed-in user's membership. Everything
// downstream must scope its queries by req.org.id. Write methods need at least
// manager unless the route opts out with { anyRoleWrites: true }.
export function loadOrg(minRole = 'viewer', { anyRoleWrites = false } = {}) {
  return async (req, _res, next) => {
    try {
      if (!isUuid(req.params.orgId)) throw new HttpError(404, 'not_found', 'Organization not found');
      const { rows } = await query(
        `SELECT o.id, o.name, o.website, o.status, o.balance_cents, o.stripe_customer_id, o.billing_email, o.suspended_reason, o.created_at, m.role
           FROM advertiser_members m JOIN advertiser_orgs o ON o.id = m.org_id
          WHERE m.org_id = $1 AND m.user_id = $2`,
        [req.params.orgId, req.user.id]
      );
      const row = rows[0];
      if (!row) throw new HttpError(404, 'not_found', 'Organization not found');
      const { role, ...org } = row;
      let need = ROLE_RANK[minRole];
      if (!anyRoleWrites && !SAFE_METHODS.has(req.method)) need = Math.max(need, ROLE_RANK.manager);
      if (ROLE_RANK[role] < need) throw new HttpError(403, 'forbidden', 'You do not have permission to do that');
      req.org = org;
      req.member = { role };
      next();
    } catch (err) {
      next(err);
    }
  };
}

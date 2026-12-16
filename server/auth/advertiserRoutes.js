import { Router } from 'express';
import { safeReturnPath } from '../../shared/validators.js';
import { query } from '../db/pool.js';
import { logger } from '../logger.js';
import { asyncHandler } from '../middleware/auth.js';
import { beginGmsLogin, completeGmsLogin } from './gms.js';
import { startSession } from './session.js';

// Advertisers land back inside the portal, never on a staff page.
function portalPath(raw) {
  const path = safeReturnPath(raw, '/advertise');
  if (/^\/advertise\/auth(?:[/?#]|$)/.test(path)) return '/advertise';
  return /^\/advertise(?:[/?#]|$)/.test(path) ? path : '/advertise';
}

const loginError = (res, message) => res.redirect(302, `/advertise/login?error=${encodeURIComponent(message)}`);

// Advertiser users are keyed on the 55GMS uuid; the handle is refreshed on
// every sign-in. A (55gms, sub) row is only ever an advertiser.
export async function upsertAdvertiser({ sub, handle }) {
  const { rows } = await query(
    `INSERT INTO users (iss, sub, kind, status, role, name, handle, last_login_at)
     VALUES ('55gms', $1, 'advertiser', 'active', 'viewer', '@' || $2, $2, now())
     ON CONFLICT (iss, sub) DO UPDATE
       SET handle = EXCLUDED.handle, name = EXCLUDED.name, last_login_at = now()
       WHERE users.kind = 'advertiser'
     RETURNING *`,
    [sub, handle]
  );
  return rows[0] || null;
}

export const advertiserAuthRouter = Router();

advertiserAuthRouter.get(
  '/login',
  asyncHandler(async (req, res) => {
    try {
      const url = beginGmsLogin(res, portalPath(req.query.returnTo));
      res.redirect(302, url.href);
    } catch (err) {
      if (!err.expose) throw err;
      logger.warn('55GMS sign-in unavailable', { reason: err.message });
      loginError(res, err.message);
    }
  })
);

advertiserAuthRouter.get(
  '/callback',
  asyncHandler(async (req, res) => {
    try {
      const { claims, returnTo } = await completeGmsLogin(req, res);
      const user = await upsertAdvertiser(claims);
      if (!user) return loginError(res, 'This 55GMS account cannot sign in here');
      if (user.status === 'disabled') return loginError(res, 'This account has been disabled');
      await startSession(res, user);
      res.redirect(302, portalPath(returnTo));
    } catch (err) {
      if (!err.expose) throw err;
      logger.warn('55GMS sign-in rejected', { reason: err.message });
      loginError(res, err.message);
    }
  })
);

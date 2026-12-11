import express, { Router } from 'express';
import { COOKIES } from '../../auth/cookies.js';
import { ensureCsrfCookie } from '../../auth/session.js';
import { config } from '../../config.js';
import { query } from '../../db/pool.js';
import { loadOrg, requirePortal, requireAdvertiser } from '../../middleware/advertiser.js';
import { asyncHandler, csrf, requireUser } from '../../middleware/auth.js';
import { adminLimiter } from '../../middleware/rateLimit.js';
import { TOP_UP_MAX, TOP_UP_MIN, TOP_UP_PRESETS } from '../../services/stripe.js';
import { billingRouter } from './billing.js';
import { orgsRouter } from './orgs.js';
import { teamRouter } from './team.js';

export { loadOrg } from '../../middleware/advertiser.js';

export const TOP_UP = { presets: TOP_UP_PRESETS, min: TOP_UP_MIN, max: TOP_UP_MAX };

// Kept in one place so Task 7 can swap in a cached getPricing().
async function readPricing() {
  const { rows } = await query("SELECT value FROM app_settings WHERE key = 'pricing'");
  return rows[0]?.value ?? null;
}

export const advertiserRouter = Router();

advertiserRouter.use(requirePortal, adminLimiter, requireUser, requireAdvertiser, csrf);

advertiserRouter.get(
  '/me',
  asyncHandler(async (req, res) => {
    ensureCsrfCookie(res, req.cookies[COOKIES.csrf]);
    const [orgs, pricing] = await Promise.all([
      query(
        `SELECT o.id, o.name, m.role, o.status, o.balance_cents
           FROM advertiser_members m JOIN advertiser_orgs o ON o.id = m.org_id
          WHERE m.user_id = $1 ORDER BY o.created_at`,
        [req.user.id]
      ),
      readPricing(),
    ]);
    res.json({
      user: { id: req.user.id, handle: req.user.handle },
      orgs: orgs.rows,
      invites: [],
      config: {
        pricing,
        topUp: TOP_UP,
        maxUploadBytes: config.maxUploadBytes,
        video: {
          enabled: config.video.enabled,
          maxUploadBytes: config.video.maxUploadBytes,
          maxDurationSeconds: config.video.maxDurationSeconds,
        },
      },
    });
  })
);

advertiserRouter.use(express.json({ limit: '1mb' }));

advertiserRouter.use(orgsRouter);
advertiserRouter.use(teamRouter);
advertiserRouter.use('/orgs/:orgId/billing', loadOrg('viewer'), billingRouter);

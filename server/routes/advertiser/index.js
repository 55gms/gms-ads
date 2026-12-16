import express, { Router } from 'express';
import { COOKIES } from '../../auth/cookies.js';
import { ensureCsrfCookie } from '../../auth/session.js';
import { config } from '../../config.js';
import { query } from '../../db/pool.js';
import { loadOrg, requirePortal, requireAdvertiser } from '../../middleware/advertiser.js';
import { asyncHandler, csrf, requireUser } from '../../middleware/auth.js';
import { adminLimiter } from '../../middleware/rateLimit.js';
import { getPricing } from '../../services/paid.js';
import { TOP_UP_MAX, TOP_UP_MIN, TOP_UP_PRESETS } from '../../services/stripe.js';
import { billingRouter } from './billing.js';
import { creativesRouter } from './creatives.js';
import { campaignsRouter } from './campaigns.js';
import { orgsRouter } from './orgs.js';
import { advertiserStats } from './stats.js';
import { teamRouter } from './team.js';

export { loadOrg } from '../../middleware/advertiser.js';

export const TOP_UP = { presets: TOP_UP_PRESETS, min: TOP_UP_MIN, max: TOP_UP_MAX };

async function readPricing() {
  return getPricing();
}

export const advertiserRouter = Router();

advertiserRouter.use(requirePortal, adminLimiter, requireUser, requireAdvertiser, csrf);

advertiserRouter.get(
  '/me',
  asyncHandler(async (req, res) => {
    ensureCsrfCookie(res, req.cookies[COOKIES.csrf]);
    const [orgs, pricing] = await Promise.all([
      query(
        `SELECT o.id, o.name, o.website, m.role, o.status, o.balance_cents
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
advertiserRouter.use(advertiserStats);
advertiserRouter.use('/orgs/:orgId/billing', loadOrg('viewer'), billingRouter);

advertiserRouter.get('/sites', asyncHandler(async (_req, res) => {
  const { rows: sites } = await query('SELECT id, hostname FROM domains WHERE enabled ORDER BY hostname');
  res.json({ sites });
}));
advertiserRouter.use('/orgs/:orgId/creatives', loadOrg('viewer'), creativesRouter);
advertiserRouter.use('/orgs/:orgId/campaigns', loadOrg('viewer'), campaignsRouter);

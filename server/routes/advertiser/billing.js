import { Router } from 'express';
import { query } from '../../db/pool.js';
import { HttpError, asyncHandler } from '../../middleware/auth.js';
import { createTopUpSession, listReceipts, stripeConfigured } from '../../services/stripe.js';

// Mounted under /orgs/:orgId/billing behind loadOrg('viewer').
export const billingRouter = Router({ mergeParams: true });

function ownerOnly(req, _res, next) {
  if (req.member?.role !== 'owner') return next(new HttpError(403, 'forbidden', 'Only an owner can manage billing'));
  next();
}

// Answered directly: the error handler would hide a 5xx message in production.
function requireStripe(_req, res, next) {
  if (!stripeConfigured()) return res.status(503).json({ error: 'billing_unavailable', message: 'Payments are not set up yet. Try again later.' });
  next();
}

billingRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const before = req.query.before ?? null;
    if (before !== null && (typeof before !== 'string' || !/^[1-9][0-9]{0,17}$/.test(before))) {
      throw new HttpError(400, 'invalid_cursor', 'Invalid ledger page');
    }
    const [org, ledger] = await Promise.all([
      query('SELECT balance_cents, stripe_customer_id FROM advertiser_orgs WHERE id = $1', [req.org.id]),
      query(
        `SELECT l.id, l.amount_cents, l.kind, l.note, l.campaign_id, c.name AS campaign_name, l.created_at
           FROM credit_ledger l LEFT JOIN campaigns c ON c.id = l.campaign_id AND c.org_id = l.org_id
          WHERE l.org_id = $1 AND ($2::bigint IS NULL OR l.id < $2)
          ORDER BY l.id DESC
          LIMIT 201`,
        [req.org.id, before]
      ),
    ]);
    res.json({
      balanceCents: org.rows[0].balance_cents,
      ledger: ledger.rows.slice(0, 200),
      nextCursor: ledger.rows.length > 200 ? ledger.rows[199].id : null,
      hasStripeCustomer: Boolean(org.rows[0].stripe_customer_id),
    });
  })
);

billingRouter.post(
  '/topup',
  ownerOnly,
  requireStripe,
  asyncHandler(async (req, res) => {
    if (req.org.status === 'suspended') throw new HttpError(403, 'org_suspended', 'This organization is suspended and cannot buy credits');
    const amountCents = req.body?.amountCents;
    const { url } = await createTopUpSession({ org: req.org, amountCents, user: req.user });
    res.json({ url });
  })
);

billingRouter.get(
  '/receipts',
  ownerOnly,
  requireStripe,
  asyncHandler(async (req, res) => {
    res.json({ receipts: await listReceipts(req.org) });
  })
);

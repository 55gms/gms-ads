import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import * as v from '../../../shared/validators.js';
import { query, tx } from '../../db/pool.js';
import { HttpError, asyncHandler } from '../../middleware/auth.js';
import { audit } from '../../services/audit.js';
import { applyLedger } from '../../services/ledger.js';
import { invalidateVideoCache } from '../../services/video/sessions.js';

export const advertisersRouter = Router();
const missing = () => new HttpError(404, 'not_found', 'Advertiser not found');
const selectOrg = `SELECT o.id, o.name, o.website, o.status, o.suspended_reason, o.balance_cents, o.created_at, o.reviewed_at,
    (SELECT count(*) FROM advertiser_members m WHERE m.org_id = o.id) AS member_count,
    (SELECT coalesce(-sum(l.amount_cents), 0) FROM credit_ledger l WHERE l.org_id = o.id AND l.kind = 'spend'
      AND l.created_at >= now() - interval '30 days') AS spend_30d_cents FROM advertiser_orgs o`;
advertisersRouter.param('id', (req, _res, next, id) => next(v.isUuid(id) ? undefined : missing()));

advertisersRouter.get('/', asyncHandler(async (_req, res) => {
  const { rows } = await query(`${selectOrg} ORDER BY o.created_at DESC, o.id`);
  res.json({ orgs: rows });
}));

advertisersRouter.get('/:id', asyncHandler(async (req, res) => {
  const { id } = req.params;
  const [org, campaigns, ledger, members] = await Promise.all([
    query(`${selectOrg} WHERE o.id = $1`, [id]),
    query('SELECT id, name, status, review_status, spent_cents, budget_cents FROM campaigns WHERE org_id = $1 ORDER BY created_at DESC', [id]),
    query(`SELECT l.*, c.name AS campaign_name FROM credit_ledger l LEFT JOIN campaigns c ON c.id = l.campaign_id
      WHERE l.org_id = $1 ORDER BY l.created_at DESC, l.id DESC LIMIT 100`, [id]),
    query('SELECT u.handle, m.role FROM advertiser_members m JOIN users u ON u.id = m.user_id WHERE m.org_id = $1 ORDER BY u.handle', [id]),
  ]);
  if (!org.rows[0]) throw missing();
  res.json({ org: org.rows[0], campaigns: campaigns.rows, ledger: ledger.rows, members: members.rows });
}));

for (const action of ['suspend', 'reinstate']) {
  advertisersRouter.post(`/:id/${action}`, asyncHandler(async (req, res) => {
    const reason = action === 'suspend' ? v.str(req.body, 'reason', { min: 1, max: 1000 }) : null;
    const status = action === 'suspend' ? 'suspended' : 'active';
    const { rows } = await query('UPDATE advertiser_orgs SET status = $2, suspended_reason = $3 WHERE id = $1 RETURNING id, status', [req.params.id, status, reason]);
    if (!rows.length) throw missing();
    audit(req, `org.${action}`, 'advertiser_org', req.params.id, { reason });
    invalidateVideoCache();
    res.json({ org: rows[0] });
  }));
}

advertisersRouter.post('/:id/adjust', asyncHandler(async (req, res) => {
  const amountCents = v.int(req.body, 'amountCents', { min: -10_000_000, max: 10_000_000 });
  if (!amountCents || !Number.isSafeInteger(req.body.amountCents)) v.fail('amountCents', 'Enter a non-zero integer amount in cents');
  const note = v.str(req.body, 'note', { min: 1, max: 1000 });
  const orgId = req.params.id;
  const result = await tx(async (db) => {
    if (!(await db.query('SELECT 1 FROM advertiser_orgs WHERE id = $1 FOR UPDATE', [orgId])).rowCount) throw missing();
    return applyLedger(db, { orgId, amountCents, kind: 'adjustment', note, userId: req.user.id, reference: `adj:${randomUUID()}` });
  });
  invalidateVideoCache();
  audit(req, 'org.adjust', 'advertiser_org', orgId, { amountCents, note });
  res.json(result);
}));

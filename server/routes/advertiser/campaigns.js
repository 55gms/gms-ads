import { Router } from 'express';
import * as v from '../../../shared/validators.js';
import { query, tx } from '../../db/pool.js';
import { HttpError, asyncHandler } from '../../middleware/auth.js';
import { lockOrg } from '../../services/advertiser/org.js';
import { audit } from '../../services/audit.js';
import { getPricing } from '../../services/paid.js';
import { checkCampaignForSubmit, checkClickUrl } from '../../services/review/checks.js';
import { invalidateVideoCache } from '../../services/video/sessions.js';

const FORMATS = ['banner', 'video_embedded', 'video_fullscreen', 'video_rewarded', 'audio'];
const notFound = () => new HttpError(404, 'not_found', 'Campaign not found');

function idParam(req) {
  if (!v.isUuid(req.params.id)) throw notFound();
  return req.params.id;
}

function formats(value) {
  if (!Array.isArray(value) || !value.length || !value.every((f) => FORMATS.includes(f))) v.fail('formats', 'Pick at least one supported format.');
  if (value.includes('audio') && new Set(value).size > 1) v.fail('formats', 'Audio campaigns cannot include other formats.');
  return [...new Set(value)];
}

function ids(value, field) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 5000 || !value.every(v.isUuid)) v.fail(field, 'Choose a list of valid IDs.');
  return [...new Set(value.map((id) => id.toLowerCase()))];
}

function fields(body, create) {
  const out = {};
  if (create || body.name !== undefined) out.name = v.str(body, 'name', { min: 1, max: 120 });
  if (create || body.clickUrl !== undefined) out.click_url = v.httpsUrl(body, 'clickUrl');
  if (create || body.formats !== undefined) out.formats = formats(body.formats ?? ['banner']);
  if (body.targetingMode !== undefined) out.targeting_mode = v.oneOf(body, 'targetingMode', ['all', 'include', 'exclude']);
  if (body.startsAt !== undefined) out.starts_at = v.date(body, 'startsAt');
  if (body.endsAt !== undefined) out.ends_at = v.date(body, 'endsAt');
  if (body.budgetCents !== undefined) out.budget_cents = v.int(body, 'budgetCents', { required: false, min: 1 });
  if (body.dailyBudgetCents !== undefined) out.daily_budget_cents = v.int(body, 'dailyBudgetCents', { required: false, min: 1 });
  if (!create && body.status !== undefined) out.status = v.oneOf(body, 'status', ['active', 'paused']);
  return out;
}

function validLimits(c) {
  if (c.starts_at && c.ends_at && c.ends_at <= c.starts_at) v.fail('endsAt', 'End must be after start.');
  if (c.daily_budget_cents != null && c.budget_cents != null && c.daily_budget_cents > c.budget_cents) {
    v.fail('dailyBudgetCents', 'Daily budget cannot exceed the total budget.');
  }
  if ((c.budget_cents ?? 0) < (c.spent_cents ?? 0)) v.fail('budgetCents', 'The total budget cannot be lower than the amount already spent.');
  if (c.review_status === 'approved') {
    if (!(c.budget_cents >= 1000)) v.fail('budgetCents', 'Set a total budget of at least $10.');
    if (c.daily_budget_cents != null && c.daily_budget_cents < 100) v.fail('dailyBudgetCents', 'Set a daily budget of at least $1.');
  }
}

async function setRelations(db, c, body) {
  const creativeIds = ids(body.creativeIds, 'creativeIds');
  if (creativeIds) {
    const { rows } = await db.query("SELECT id FROM creatives WHERE org_id = $1 AND id = ANY($2::uuid[]) AND status = 'active' FOR SHARE", [c.org_id, creativeIds]);
    if (rows.length !== creativeIds.length) v.fail('creativeIds', 'Choose active creatives from this organization.');
    await db.query('DELETE FROM campaign_creatives WHERE campaign_id = $1', [c.id]);
    await db.query('INSERT INTO campaign_creatives (campaign_id, creative_id) SELECT $1, unnest($2::uuid[])', [c.id, creativeIds]);
  }
  const domainIds = ids(body.domainIds, 'domainIds');
  if (domainIds) {
    const { rows } = await db.query('SELECT id FROM domains WHERE enabled AND id = ANY($1::uuid[]) FOR SHARE', [domainIds]);
    if (rows.length !== domainIds.length) v.fail('domainIds', 'Choose enabled sites.');
    await db.query('DELETE FROM campaign_domains WHERE campaign_id = $1', [c.id]);
    await db.query('INSERT INTO campaign_domains (campaign_id, domain_id) SELECT $1, unnest($2::uuid[])', [c.id, domainIds]);
  }
}

async function findCampaign(orgId, id, db) {
  const { rows } = await (db || { query }).query(`SELECT * FROM campaigns WHERE org_id = $1 AND id = $2 ${db ? 'FOR UPDATE' : ''}`, [orgId, id]);
  if (!rows.length) throw notFound();
  return rows[0];
}

async function list(orgId, id = null) {
  const { rows } = await query(
    `SELECT c.*,
            coalesce(b.impressions,0) + coalesce(v.starts,0) AS impressions,
            coalesce(b.clicks,0) + coalesce(v.clicks,0) AS clicks,
            coalesce(v.starts,0) AS plays, coalesce(v.completes,0) AS completes,
            ARRAY(SELECT cc.creative_id FROM campaign_creatives cc JOIN creatives cr ON cr.id = cc.creative_id
                   WHERE cc.campaign_id = c.id AND cr.org_id = c.org_id AND cr.status = 'active') AS creative_ids,
            ARRAY(SELECT domain_id FROM campaign_domains WHERE campaign_id = c.id) AS domain_ids
       FROM campaigns c
       LEFT JOIN LATERAL (SELECT sum(impressions) AS impressions, sum(clicks) AS clicks FROM stats_hourly WHERE campaign_id = c.id) b ON true
       LEFT JOIN LATERAL (SELECT sum(starts) AS starts, sum(clicks) AS clicks, sum(completes) AS completes FROM video_stats_hourly WHERE campaign_id = c.id AND provider = 'first_party') v ON true
      WHERE c.org_id = $1 AND ($2::uuid IS NULL OR c.id = $2) ORDER BY c.created_at DESC`, [orgId, id]
  );
  return rows;
}

async function result(req, res, id, action, status = 200) {
  invalidateVideoCache();
  audit(req, action, 'campaign', id, { orgId: req.org.id });
  const [campaign] = await list(req.org.id, id);
  res.status(status).json({ campaign });
}

async function update(db, orgId, id, values) {
  const sets = Object.keys(values).map((col, i) => `${col} = $${i + 3}`);
  sets.push('updated_at = clock_timestamp()');
  await db.query(`UPDATE campaigns SET ${sets.join(', ')} WHERE org_id = $1 AND id = $2`, [orgId, id, ...Object.values(values)]);
}

export const campaignsRouter = Router();

campaignsRouter.get('/', asyncHandler(async (req, res) => res.json({ campaigns: await list(req.org.id) })));

campaignsRouter.get('/estimate', asyncHandler(async (req, res) => {
  const selected = formats(typeof req.query.formats === 'string' ? req.query.formats.split(',') : req.query.formats);
  const budget = v.int(req.query, 'budgetCents', { min: 1 });
  const pricing = await getPricing();
  const cpmCents = Math.max(...selected.map((f) => pricing[f]));
  res.json({ cpmCents, maxImpressions: Number(BigInt(budget) * 1000n / BigInt(cpmCents)) });
}));

campaignsRouter.get('/:id', asyncHandler(async (req, res) => {
  const [campaign] = await list(req.org.id, idParam(req));
  if (!campaign) throw notFound();
  res.json({ campaign });
}));

campaignsRouter.post('/', asyncHandler(async (req, res) => {
  const values = { ...fields(req.body, true), org_id: req.org.id, created_by: req.user.id, review_status: 'draft', status: 'paused', weight: 50 };
  validLimits(values);
  const campaign = await tx(async (db) => {
    await lockOrg(db, req.org.id);
    const columns = Object.keys(values);
    const { rows: [c] } = await db.query(
      `INSERT INTO campaigns (${columns.join(', ')}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`, Object.values(values)
    );
    await setRelations(db, c, req.body);
    return c;
  });
  await result(req, res, campaign.id, 'campaign.created', 201);
}));

campaignsRouter.patch('/:id', asyncHandler(async (req, res) => {
  const id = idParam(req);
  const changes = fields(req.body, false);
  const before = await findCampaign(req.org.id, id);
  if (before.review_status === 'in_review') throw new HttpError(409, 'in_review', 'Wait for the campaign review to finish.');
  let checked;
  if (changes.click_url && before.review_status === 'approved' && changes.click_url !== before.click_url && changes.click_url !== before.pending_click_url) {
    checked = await checkClickUrl(changes.click_url);
    if (!checked.ok) return res.status(422).json({ problems: [checked.message] });
  }
  await tx(async (db) => {
    await lockOrg(db, req.org.id, { requireActive: changes.status === 'active' });
    const current = await findCampaign(req.org.id, id, db);
    if (current.review_status === 'in_review') throw new HttpError(409, 'in_review', 'Wait for the campaign review to finish.');
    if (changes.status === 'active' && current.review_status !== 'approved') throw new HttpError(409, 'not_approved', 'Only approved campaigns can run.');
    if (current.review_status === 'approved') {
      if (changes.formats && (changes.formats.length !== current.formats.length || changes.formats.some((f) => !current.formats.includes(f)))) {
        v.fail('formats', 'Formats are locked on approved campaigns.');
      }
      if (changes.click_url) {
        if (changes.click_url === current.click_url) {
          changes.pending_click_url = null;
        } else if (changes.click_url !== current.pending_click_url) {
          if (!checked) throw new HttpError(409, 'conflict', 'The destination changed. Reload this campaign and try again.');
          changes.pending_click_url = changes.click_url;
          changes.review_flags = checked.flags;
          changes.review_note = null;
          changes.submitted_at = new Date();
        }
        delete changes.click_url;
      }
    }
    validLimits({ ...current, ...changes });
    await update(db, req.org.id, id, changes);
    await setRelations(db, current, req.body);
  });
  await result(req, res, id, 'campaign.updated');
}));

campaignsRouter.post('/:id/submit', asyncHandler(async (req, res) => {
  const id = idParam(req);
  if (req.org.status !== 'active') throw new HttpError(403, 'org_suspended', 'This organization is suspended');
  const before = await findCampaign(req.org.id, id);
  if (before.review_status === 'in_review' || (before.review_status === 'approved' && !before.pending_click_url)) {
    throw new HttpError(409, 'review_state', 'There is no change to submit.');
  }
  // Remote checks run outside the transaction. Under lock we verify the checked
  // destination still matches, then validate the current creative selection.
  const url = before.pending_click_url || before.click_url;
  const [checked, pricing] = await Promise.all([checkClickUrl(url), getPricing()]);
  const problems = await tx(async (db) => {
    await lockOrg(db, req.org.id);
    const c = await findCampaign(req.org.id, id, db);
    if (c.review_status !== before.review_status || (c.pending_click_url || c.click_url) !== url) {
      throw new HttpError(409, 'conflict', 'The campaign changed. Reload it and try again.');
    }
    const { rows } = await db.query(
      `SELECT cr.kind, cr.review_status, a.placements FROM campaign_creatives cc
         JOIN creatives cr ON cr.id = cc.creative_id LEFT JOIN video_assets a ON a.creative_id = cr.id
         LEFT JOIN audio_assets au ON au.creative_id = cr.id
        WHERE cc.campaign_id = $1 AND cr.org_id = $2 AND cr.status = 'active'
          AND (cr.kind = 'image' OR a.status NOT IN ('failed', 'archived') OR au.status = 'ready')`, [id, req.org.id]
    );
    const errors = checkCampaignForSubmit(c, rows);
    if (!checked.ok) errors.push(checked.message);
    if (errors.length) return errors;
    const changes = { review_flags: checked.flags, submitted_at: new Date(), review_note: null };
    if (c.review_status !== 'approved') {
      changes.review_status = 'in_review';
      changes.cpm_cents = Math.max(...c.formats.map((f) => pricing[f]));
    }
    await update(db, req.org.id, id, changes);
    return [];
  });
  if (problems.length) return res.status(422).json({ problems });
  await result(req, res, id, 'campaign.submitted');
}));

for (const [action, status] of [['pause', 'paused'], ['resume', 'active']]) {
  campaignsRouter.post(`/:id/${action}`, asyncHandler(async (req, res) => {
    const id = idParam(req);
    await tx(async (db) => {
      await lockOrg(db, req.org.id, { requireActive: status === 'active' });
      const c = await findCampaign(req.org.id, id, db);
      if (status === 'active' && c.review_status !== 'approved') throw new HttpError(409, 'not_approved', 'Only approved campaigns can run.');
      await update(db, req.org.id, id, { status });
    });
    await result(req, res, id, status === 'active' ? 'campaign.resumed' : 'campaign.paused');
  }));
}

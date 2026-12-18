import { Router } from 'express';
import * as v from '../../../shared/validators.js';
import { query, tx } from '../../db/pool.js';
import { HttpError, asyncHandler } from '../../middleware/auth.js';
import { audit } from '../../services/audit.js';
import { COMPANION_COLUMNS, audioUrlFor, companionJoin, presentCompanion } from '../../services/audio.js';
import { imageUrlFor } from '../../services/creatives.js';
import { playbackFor } from '../../services/video/assets.js';
import { invalidateVideoCache } from '../../services/video/sessions.js';

export const reviewRouter = Router();
const campaignPending = "(c.review_status = 'in_review' OR c.pending_click_url IS NOT NULL)";
const creativePending = "cr.review_status = 'in_review' AND cr.status = 'active'";
const statuses = { approve: 'approved', reject: 'rejected', changes: 'changes_requested' };

export async function reviewCount() {
  const { rows } = await query(`SELECT (SELECT count(*) FROM campaigns c WHERE c.org_id IS NOT NULL AND ${campaignPending})
    + (SELECT count(*) FROM creatives cr WHERE cr.org_id IS NOT NULL AND ${creativePending}) AS count`);
  return rows[0].count;
}

reviewRouter.get('/count', asyncHandler(async (_req, res) => res.json({ count: await reviewCount() })));

reviewRouter.get('/', asyncHandler(async (_req, res) => {
  const [campaigns, assets] = await Promise.all([
    query(`SELECT c.*, c.updated_at::text AS review_version FROM campaigns c
      WHERE c.org_id IS NOT NULL AND ${campaignPending} ORDER BY c.submitted_at NULLS LAST, c.id`),
    query(`SELECT cr.*, cr.xmin::text AS review_version, to_jsonb(a) AS asset, au.file_name AS audio_file, au.status AS audio_status,
        au.duration_seconds AS audio_seconds, ${COMPANION_COLUMNS},
        ARRAY(SELECT c.id FROM campaign_creatives cc JOIN campaigns c ON c.id = cc.campaign_id
          WHERE cc.creative_id = cr.id AND c.org_id = cr.org_id AND ${campaignPending}) AS campaign_ids
      FROM creatives cr LEFT JOIN video_assets a ON a.creative_id = cr.id
      LEFT JOIN audio_assets au ON au.creative_id = cr.id
      ${companionJoin('au')}
      WHERE cr.org_id IS NOT NULL AND cr.status = 'active' AND (cr.review_status = 'in_review' OR EXISTS (
        SELECT 1 FROM campaign_creatives cc JOIN campaigns c ON c.id = cc.campaign_id
        WHERE cc.creative_id = cr.id AND c.org_id = cr.org_id AND ${campaignPending})) ORDER BY cr.created_at, cr.id`),
  ]);
  const orgIds = [...new Set([...campaigns.rows, ...assets.rows].map((row) => row.org_id))];
  const { rows: orgs } = await query(`SELECT o.id, o.name, o.website, o.reviewed_at, o.created_at, o.status,
    ARRAY(SELECT u.handle FROM advertiser_members m JOIN users u ON u.id = m.user_id WHERE m.org_id = o.id ORDER BY u.handle) AS handles
    FROM advertiser_orgs o WHERE o.id = ANY($1::uuid[])`, [orgIds]);
  const byOrg = new Map(orgs.map((o) => [o.id, o]));
  const byCampaign = new Map();
  const creatives = [];
  for (const row of assets.rows) {
    const { asset, campaign_ids, audio_file, audio_status, audio_seconds, ...creative } = row;
    const audio = creative.kind === 'audio' && audio_file
      ? { src: audioUrlFor({ file_name: audio_file }), status: audio_status, durationSeconds: Number(audio_seconds), companion: presentCompanion(row) }
      : null;
    const item = { ...creative, image_url: creative.kind === 'image' ? imageUrlFor(creative) : null, audio,
      video_status: asset?.status, preview: asset?.status === 'ready' ? await playbackFor(asset) : null, org: byOrg.get(creative.org_id) };
    for (const id of campaign_ids) {
      if (!byCampaign.has(id)) byCampaign.set(id, []);
      byCampaign.get(id).push(item);
    }
    if (creative.review_status === 'in_review') creatives.push(item);
  }
  res.json({ campaigns: campaigns.rows.map((c) => ({ ...c, org: byOrg.get(c.org_id), creatives: byCampaign.get(c.id) || [] })),
    creatives, orgsNew: orgs.filter((o) => !o.reviewed_at) });
}));

for (const table of ['campaigns', 'creatives']) {
  reviewRouter.post(`/${table}/:id`, asyncHandler(async (req, res) => {
    const id = v.uuid(req.params, 'id');
    const decision = v.oneOf(req.body, 'decision', Object.keys(statuses));
    const note = v.str(req.body, 'note', { min: 1, max: 2000, required: decision !== 'approve' });
    const version = v.str(req.body, 'reviewedVersion', { required: false, max: 64 });
    const result = await tx(async (db) => {
      // Lock orgs before campaigns, the same order as billing and advertiser writes.
      const org = await db.query(`SELECT o.id FROM advertiser_orgs o JOIN ${table} item ON item.org_id = o.id
        WHERE item.id = $1 FOR UPDATE OF o`, [id]);
      if (!org.rowCount) throw new HttpError(404, 'not_found', 'Review item not found');
      let update;
      if (table === 'campaigns') {
        update = await db.query(`UPDATE campaigns c SET review_status = CASE WHEN c.review_status = 'approved' THEN 'approved' ELSE $2 END,
          click_url = CASE WHEN $2 = 'approved' THEN coalesce(c.pending_click_url, c.click_url) ELSE c.click_url END,
          pending_click_url = NULL, review_note = $3, updated_at = now()
          WHERE c.id = $1 AND ${campaignPending} AND ($4::text IS NULL OR c.updated_at::text = $4) RETURNING review_status`,
        [id, statuses[decision], note, version]);
      } else {
        update = await db.query(`UPDATE creatives cr SET review_status = $2, review_note = $3
          WHERE cr.id = $1 AND ${creativePending} AND ($4::text IS NULL OR cr.xmin::text = $4) AND ($2 <> 'approved' OR cr.kind = 'image' OR EXISTS (
            SELECT 1 FROM video_assets a WHERE a.creative_id = cr.id AND a.status = 'ready') OR EXISTS (
            SELECT 1 FROM audio_assets au WHERE au.creative_id = cr.id AND au.status = 'ready')) RETURNING review_status`, [id, statuses[decision], note, version]);
      }
      if (!update.rowCount) throw new HttpError(409, 'review_changed', 'This item has changed or is not ready for review. Refresh the queue.');
      if (decision === 'approve') await db.query('UPDATE advertiser_orgs SET reviewed_at = now() WHERE id = $1 AND reviewed_at IS NULL', [org.rows[0].id]);
      return update.rows[0];
    });
    invalidateVideoCache();
    const entity = table === 'campaigns' ? 'campaign' : 'creative';
    audit(req, `review.${entity}`, entity, id, { decision, note, reviewedVersion: version });
    res.json(result);
  }));
}

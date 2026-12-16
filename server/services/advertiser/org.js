import { HttpError } from '../../middleware/auth.js';

// Keep suspension, concurrent uploads and edits in the same lock order as billing.
export async function lockOrg(db, id, { requireActive = true } = {}) {
  const { rows } = await db.query('SELECT status FROM advertiser_orgs WHERE id = $1 FOR UPDATE', [id]);
  if (!rows.length) throw new HttpError(404, 'not_found', 'Organization not found');
  if (requireActive && rows[0].status !== 'active') throw new HttpError(403, 'org_suspended', 'This organization is suspended');
}

export async function reserveCreative(db, id) {
  await lockOrg(db, id);
  const { rows } = await db.query("SELECT count(*) AS count FROM creatives WHERE org_id = $1 AND status = 'active'", [id]);
  if (rows[0].count >= 200) throw new HttpError(409, 'creative_limit', 'Archive a creative before uploading another. Each organization can keep 200 active creatives.');
}

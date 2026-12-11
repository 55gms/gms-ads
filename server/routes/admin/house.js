import * as v from '../../../shared/validators.js';
import { query } from '../../db/pool.js';
import { HttpError, asyncHandler } from '../../middleware/auth.js';

// The house editors use campaign_id; paid assets belong to an org library.
export async function houseCampaignId(body) {
  const id = v.uuid(body, 'campaignId', { required: false });
  if (id && !(await query('SELECT 1 FROM campaigns WHERE id = $1 AND org_id IS NULL', [id])).rowCount) {
    throw new HttpError(404, 'not_found', 'House campaign not found');
  }
  return id;
}

export const requireHouseCreative = (kind) => asyncHandler(async (req, _res, next) => {
  const id = req.params.id;
  if (!v.isUuid(id) || !(await query('SELECT 1 FROM creatives WHERE id = $1 AND org_id IS NULL AND kind = $2', [id, kind])).rowCount) {
    throw new HttpError(404, 'not_found', 'Creative not found');
  }
  next();
});

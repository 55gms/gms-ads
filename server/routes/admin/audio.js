// House audio ads: upload (normalized with ffmpeg), list, rename, attach a
// companion image, archive, and delete. Uploads work while AUDIO_ADS_ENABLED
// is off, so house ads can be ready before audio serving is switched on.

import { Router } from 'express';
import multer from 'multer';
import * as v from '../../../shared/validators.js';
import { config } from '../../config.js';
import { query } from '../../db/pool.js';
import { HttpError, asyncHandler } from '../../middleware/auth.js';
import { uploadLimiter } from '../../middleware/rateLimit.js';
import { audit } from '../../services/audit.js';
import {
  AudioError,
  COMPANION_COLUMNS,
  COMPANION_JOIN,
  MAX_SECONDS,
  MIN_SECONDS,
  audioUrlFor,
  createAudioCreative,
  deleteAudioCreative,
  presentCompanion,
  setCompanion,
} from '../../services/audio.js';
import { invalidateVideoCache } from '../../services/video/sessions.js';
import { houseCampaignId, requireHouseCreative } from './house.js';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.audio.maxUploadBytes, files: 1, fields: 10 } });

const SELECT = `
  SELECT cr.id, cr.campaign_id, cr.title, cr.status AS creative_status, cr.created_at, c.name AS campaign_name,
         a.file_name, a.bytes, a.duration_seconds, a.loudness_lufs, a.status, a.error, a.updated_at, ${COMPANION_COLUMNS}
    FROM creatives cr JOIN audio_assets a ON a.creative_id = cr.id LEFT JOIN campaigns c ON c.id = cr.campaign_id ${COMPANION_JOIN}
   WHERE cr.org_id IS NULL AND cr.kind = 'audio'`;

const present = (row) => ({
  id: row.id,
  kind: 'audio',
  title: row.title,
  campaign_id: row.campaign_id,
  campaign_name: row.campaign_name ?? null,
  status: row.creative_status === 'archived' ? 'archived' : row.status,
  duration_seconds: Number(row.duration_seconds),
  bytes: row.bytes,
  loudness_lufs: row.loudness_lufs == null ? null : Number(row.loudness_lufs),
  error: row.error,
  companion: presentCompanion(row),
  src: audioUrlFor(row),
  created_at: row.created_at,
  updated_at: row.updated_at,
});

const one = async (id) => {
  const { rows } = await query(`${SELECT} AND cr.id = $1`, [id]);
  if (!rows[0]) throw new HttpError(404, 'not_found', 'Audio ad not found');
  return present(rows[0]);
};

// AudioError carries a 400 and a readable message; pass it on as an HttpError.
const asHttp = (err) => (err instanceof AudioError ? new HttpError(err.code === 'not_found' ? 404 : 400, err.code, err.message) : err);

export const audioRouter = Router();
audioRouter.param('id', requireHouseCreative('audio'));

audioRouter.get(
  '/',
  asyncHandler(async (_req, res) => {
    const { rows } = await query(`${SELECT} ORDER BY cr.created_at DESC`);
    res.json({
      audio: rows.map(present),
      enabled: config.audio.enabled,
      limits: { maxUploadBytes: config.audio.maxUploadBytes, minSeconds: MIN_SECONDS, maxSeconds: MAX_SECONDS },
    });
  })
);

audioRouter.get('/:id', asyncHandler(async (req, res) => res.json({ audio: await one(req.params.id) })));

audioRouter.post(
  '/',
  uploadLimiter,
  upload.single('file'),
  asyncHandler(async (req, res) => {
    if (!req.file) throw new HttpError(400, 'upload', 'Choose an audio file to upload');
    const campaignId = await houseCampaignId(req.body);
    const companionId = v.uuid(req.body, 'companionId', { required: false }) || null;
    let created;
    try {
      created = await createAudioCreative({ buffer: req.file.buffer, title: req.body.title, campaignId, userId: req.user.id, companionId });
    } catch (err) {
      throw asHttp(err);
    }
    invalidateVideoCache();
    audit(req, 'creative.uploaded', 'creative', created.creative.id, { kind: 'audio', seconds: Number(created.asset.duration_seconds), bytes: created.asset.bytes });
    res.status(201).json({ audio: await one(created.creative.id) });
  })
);

audioRouter.patch(
  '/:id',
  asyncHandler(async (req, res) => {
    const id = req.params.id;
    const sets = [];
    const params = [id];
    if (req.body.title !== undefined) {
      params.push(v.str(req.body, 'title', { min: 1, max: 120 }));
      sets.push(`title = $${params.length}`);
    }
    if (req.body.campaignId !== undefined) {
      params.push(await houseCampaignId(req.body));
      sets.push(`campaign_id = $${params.length}`);
    }
    if (req.body.status !== undefined) {
      if (!['active', 'archived'].includes(req.body.status)) v.fail('status', 'Status must be active or archived');
      params.push(req.body.status);
      sets.push(`status = $${params.length}`);
    }
    const companion = req.body.companionId !== undefined;
    if (!sets.length && !companion) throw new HttpError(400, 'empty', 'Nothing to update');
    if (sets.length) await query(`UPDATE creatives SET ${sets.join(', ')} WHERE id = $1 AND kind = 'audio'`, params);
    if (companion) {
      const companionId = req.body.companionId === null || req.body.companionId === '' ? null : v.uuid(req.body, 'companionId');
      try {
        await setCompanion(id, companionId);
      } catch (err) {
        throw asHttp(err);
      }
    }
    invalidateVideoCache();
    audit(req, 'audio.updated', 'creative', id);
    res.json({ audio: await one(id) });
  })
);

audioRouter.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    const removed = await deleteAudioCreative(req.params.id);
    if (!removed) throw new HttpError(404, 'not_found', 'Audio ad not found');
    invalidateVideoCache();
    audit(req, 'audio.deleted', 'creative', req.params.id);
    res.json({ ok: true });
  })
);

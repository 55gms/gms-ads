import { Router } from 'express';
import multer from 'multer';
import * as v from '../../../shared/validators.js';
import { config } from '../../config.js';
import { query, tx } from '../../db/pool.js';
import { HttpError, asyncHandler } from '../../middleware/auth.js';
import { advertiserUploadLimiter } from '../../middleware/rateLimit.js';
import { audit } from '../../services/audit.js';
import { AudioError, COMPANION_COLUMNS, audioUrlFor, companionJoin, createAudioCreative, presentCompanion, setCompanion } from '../../services/audio.js';
import { createFromUploadAuto, imageUrlFor } from '../../services/creatives.js';
import { lockOrg } from '../../services/advertiser/org.js';
import { createVideoUpload, playbackFor, syncAsset } from '../../services/video/assets.js';
import { invalidateVideoCache } from '../../services/video/sessions.js';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxUploadBytes, files: 1, fields: 1 } });
const audioUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.audio.maxUploadBytes, files: 1, fields: 4 } });
const asHttp = (err) => (err instanceof AudioError ? new HttpError(err.code === 'not_found' ? 404 : 400, err.code, err.message) : err);
const notFound = () => new HttpError(404, 'not_found', 'Creative not found');
function idParam(req) {
  if (!v.isUuid(req.params.id)) throw notFound();
  return req.params.id;
}

async function library(orgId, id = null) {
  const { rows } = await query(
    `SELECT cr.*, to_jsonb(a) AS asset, COALESCE(campaigns.items, '[]') AS campaigns,
            au.file_name AS audio_file, au.status AS audio_status, au.duration_seconds AS audio_seconds, ${COMPANION_COLUMNS}
       FROM creatives cr LEFT JOIN video_assets a ON a.creative_id = cr.id
       LEFT JOIN audio_assets au ON au.creative_id = cr.id ${companionJoin('au')}
       LEFT JOIN LATERAL (
         SELECT json_agg(json_build_object('id', c.id, 'name', c.name) ORDER BY c.name) AS items
           FROM campaign_creatives cc JOIN campaigns c ON c.id = cc.campaign_id
          WHERE cc.creative_id = cr.id AND c.org_id = cr.org_id
       ) campaigns ON true
      WHERE cr.org_id = $1 AND cr.status = 'active' AND ($2::uuid IS NULL OR cr.id = $2)
      ORDER BY cr.created_at DESC`, [orgId, id]
  );
  return Promise.all(rows.map(async (cr) => ({
    id: cr.id, kind: cr.kind, title: cr.title, alt_text: cr.alt_text,
    review_status: cr.review_status, review_note: cr.review_note, created_at: cr.created_at,
    width: cr.width, height: cr.height, mime: cr.mime, bytes: cr.bytes, campaigns: cr.campaigns,
    image_url: cr.kind === 'image' ? imageUrlFor(cr) : null,
    video_status: cr.asset?.status, encode_progress: cr.asset?.encode_progress, error: cr.asset?.error,
    placements: cr.asset?.placements, duration_seconds: cr.kind === 'audio' ? Number(cr.audio_seconds) : cr.asset?.duration_seconds,
    preview: cr.asset?.status === 'ready' ? await playbackFor(cr.asset) : null,
    audio: cr.kind === 'audio' && cr.audio_file ? { src: audioUrlFor({ file_name: cr.audio_file }), status: cr.audio_status, companion: presentCompanion(cr) } : null,
  })));
}

async function one(orgId, id) {
  const [creative] = await library(orgId, id);
  if (!creative) throw notFound();
  return creative;
}

export const creativesRouter = Router();

creativesRouter.get('/', asyncHandler(async (req, res) => res.json({ creatives: await library(req.org.id) })));

creativesRouter.post('/upload', advertiserUploadLimiter, upload.single('file'), asyncHandler(async (req, res) => {
  if (!req.file) throw new HttpError(400, 'upload', 'Choose an image to upload');
  const { creative } = await createFromUploadAuto({
    orgId: req.org.id, userId: req.user.id, buffer: req.file.buffer,
    altText: v.str(req.body, 'altText', { required: false, max: 200 }) || '',
  });
  audit(req, 'creative.uploaded', 'creative', creative.id, { orgId: req.org.id });
  res.status(201).json({ creative: await one(req.org.id, creative.id) });
}));

creativesRouter.post('/audio', advertiserUploadLimiter, audioUpload.single('file'), asyncHandler(async (req, res) => {
  if (!config.audio.enabled) throw new HttpError(503, 'audio_disabled', 'Audio ads are not available yet');
  if (!req.file) throw new HttpError(400, 'upload', 'Choose an audio file to upload');
  const companionId = v.uuid(req.body, 'companionId', { required: false }) || null;
  let created;
  try {
    created = await createAudioCreative({ orgId: req.org.id, userId: req.user.id, buffer: req.file.buffer, title: req.body.title, companionId });
  } catch (err) {
    throw asHttp(err);
  }
  audit(req, 'creative.uploaded', 'creative', created.creative.id, { orgId: req.org.id, kind: 'audio' });
  res.status(201).json({ creative: await one(req.org.id, created.creative.id) });
}));

// The companion is part of what was reviewed, so changing it sends the ad back.
creativesRouter.put('/:id/companion', asyncHandler(async (req, res) => {
  const id = idParam(req);
  const companionId = req.body.companionId === null || req.body.companionId === '' ? null : v.uuid(req.body, 'companionId');
  await tx(async (db) => {
    await lockOrg(db, req.org.id);
    const { rows } = await db.query(
      `SELECT au.companion_creative_id FROM creatives cr JOIN audio_assets au ON au.creative_id = cr.id
        WHERE cr.org_id = $1 AND cr.id = $2 AND cr.status = 'active' AND cr.kind = 'audio' FOR UPDATE OF cr`, [req.org.id, id]
    );
    if (!rows[0]) throw notFound();
    if ((rows[0].companion_creative_id || null) === companionId) return;
    try {
      await setCompanion(id, companionId, { orgId: req.org.id, db });
    } catch (err) {
      throw asHttp(err);
    }
    await db.query("UPDATE creatives SET review_status = 'in_review', review_note = NULL WHERE id = $1", [id]);
  });
  invalidateVideoCache();
  audit(req, 'creative.updated', 'creative', id, { orgId: req.org.id, companionId });
  res.json({ creative: await one(req.org.id, id) });
}));

creativesRouter.post('/videos', advertiserUploadLimiter, asyncHandler(async (req, res) => {
  const { title, fileSize, fileType, placements } = req.body;
  const { creative, upload } = await createVideoUpload({ orgId: req.org.id, userId: req.user.id, title, fileSize, fileType, placements });
  audit(req, 'video.created', 'creative', creative.id, { orgId: req.org.id });
  res.status(201).json({ creative: await one(req.org.id, creative.id), upload });
}));

creativesRouter.post('/videos/:id/complete', asyncHandler(async (req, res) => {
  const id = idParam(req);
  const asset = await tx(async (db) => {
    await lockOrg(db, req.org.id);
    const { rows } = await db.query(
      `UPDATE video_assets a SET status = CASE WHEN a.status = 'uploading' THEN 'uploaded' ELSE a.status END, updated_at = now()
         FROM creatives cr WHERE cr.id = a.creative_id AND cr.org_id = $1 AND cr.id = $2 AND cr.status = 'active'
          AND a.provider = 'bunny' AND a.status <> 'archived' RETURNING a.*`, [req.org.id, id]
    );
    if (!rows[0]) throw notFound();
    return rows[0];
  });
  await syncAsset(asset);
  res.json({ creative: await one(req.org.id, id) });
}));

creativesRouter.patch('/:id', asyncHandler(async (req, res) => {
  const id = idParam(req);
  if (Object.keys(req.body).some((k) => k !== 'altText') || req.body.altText === undefined) {
    v.fail('altText', 'Only the alternative text can be changed.');
  }
  const alt = v.str(req.body, 'altText', { required: false, max: 200 }) || '';
  const { rowCount } = await query(
    `UPDATE creatives SET alt_text = $3,
            review_status = CASE WHEN alt_text <> $3 THEN 'in_review' ELSE review_status END,
            review_note = CASE WHEN alt_text <> $3 THEN NULL ELSE review_note END
      WHERE org_id = $1 AND id = $2 AND status = 'active' AND kind = 'image'`, [req.org.id, id, alt]
  );
  if (!rowCount) throw notFound();
  audit(req, 'creative.updated', 'creative', id, { orgId: req.org.id });
  res.json({ creative: await one(req.org.id, id) });
}));

creativesRouter.delete('/:id', asyncHandler(async (req, res) => {
  const id = idParam(req);
  await tx(async (db) => {
    await lockOrg(db, req.org.id, { requireActive: false });
    const { rowCount } = await db.query("UPDATE creatives SET status = 'archived' WHERE org_id = $1 AND id = $2 AND status = 'active'", [req.org.id, id]);
    if (!rowCount) throw notFound();
    await db.query('DELETE FROM campaign_creatives WHERE creative_id = $1', [id]);
    await db.query("UPDATE video_assets SET status = 'archived', updated_at = now() WHERE creative_id = $1", [id]);
  });
  invalidateVideoCache();
  audit(req, 'creative.archived', 'creative', id, { orgId: req.org.id });
  res.json({ ok: true });
}));

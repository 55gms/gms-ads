// Audio ad creatives. Uploads are checked by their magic bytes, then run
// through ffmpeg twice: once to measure (duration, loudness), once to
// normalize to the music's loudness and encode a small AAC .m4a. The result
// is stored content-addressed on the media volume, like uploaded images.

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileTypeFromBuffer } from 'file-type';
import { config } from '../config.js';
import { query, tx } from '../db/pool.js';
import { storage } from '../storage/index.js';
import { reserveCreative } from './advertiser/org.js';
import { imageUrlFor, mediaKey } from './creatives.js';

export const MIN_SECONDS = 5;
export const MAX_SECONDS = 30.5;
export const COMPANION_SIZES = ['300x250', '250x250'];

// Streaming loudness, so an ad is never louder than the songs around it.
const TARGET = { I: -14, TP: -1, LRA: 11 };
const SILENT_BELOW = -40;
const FFMPEG_TIMEOUT_MS = 30_000;

const AUDIO_TYPES = new Set([
  'audio/mpeg',
  'audio/mp4',
  'audio/x-m4a',
  'audio/aac',
  'audio/wav',
  'audio/x-wav',
  'audio/vnd.wave',
  'audio/ogg',
  'audio/opus',
  'audio/flac',
  'audio/x-flac',
  // Some encoders label audio-only MP4 files as video; the probe rejects real video.
  'video/mp4',
]);

export class AudioError extends Error {
  constructor(message, code = 'invalid_audio') {
    super(message);
    this.name = 'AudioError';
    this.status = 400;
    this.code = code;
    this.expose = true;
  }
}

export const audioUrlFor = (asset) => `${config.publicBaseUrl}/media/creatives/${asset.file_name}`;

// Runs ffmpeg with an argument list (never a shell) and a hard time limit.
// Resolves with stderr, which is where ffmpeg reports what it measured.
function ffmpeg(args) {
  return new Promise((resolve, reject) => {
    let stderr = '';
    let child;
    try {
      child = spawn(config.audio.ffmpegPath, ['-hide_banner', '-nostdin', ...args], { stdio: ['ignore', 'ignore', 'pipe'] });
    } catch (err) {
      reject(new AudioError(`Audio processing is unavailable: ${err.message}`, 'ffmpeg_failed'));
      return;
    }
    const timer = setTimeout(() => child.kill('SIGKILL'), FFMPEG_TIMEOUT_MS);
    child.stderr.on('data', (chunk) => {
      // Enough for the loudnorm report; ffmpeg can be chatty on broken input.
      if (stderr.length < 256 * 1024) stderr += chunk;
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(new AudioError(`Audio processing is unavailable: ${err.message}`, 'ffmpeg_failed'));
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (code === 0) return resolve(stderr);
      if (signal) return reject(new AudioError('This file took too long to process', 'ffmpeg_failed'));
      reject(new AudioError('This file could not be read as audio', 'ffmpeg_failed'));
    });
  });
}

function parseDuration(stderr) {
  const m = /Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(stderr);
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null;
}

// The loudnorm filter prints one JSON object at the end of stderr.
function parseLoudnorm(stderr) {
  const start = stderr.lastIndexOf('{');
  const end = stderr.lastIndexOf('}');
  if (start === -1 || end < start) return null;
  try {
    const data = JSON.parse(stderr.slice(start, end + 1));
    const out = {};
    for (const key of ['input_i', 'input_tp', 'input_lra', 'input_thresh', 'target_offset', 'output_i']) {
      const n = Number(data[key]);
      if (!Number.isFinite(n)) return key === 'output_i' ? out : null;
      out[key] = n;
    }
    return out;
  } catch {
    return null;
  }
}

const sha256 = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');

// buffer: the uploaded file. Returns the normalized .m4a and what it measured.
export async function processAudio(buffer) {
  if (buffer.length > config.audio.maxUploadBytes) {
    throw new AudioError(`Audio files can be at most ${Math.round(config.audio.maxUploadBytes / 1024 / 1024)} MB`, 'too_large');
  }
  const type = await fileTypeFromBuffer(buffer);
  if (!type || !AUDIO_TYPES.has(type.mime)) throw new AudioError('Upload an MP3, M4A, AAC, WAV, OGG, Opus, or FLAC file', 'unsupported_type');

  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'gms-audio-'));
  try {
    const input = path.join(dir, `in.${type.ext}`);
    const output = path.join(dir, 'out.m4a');
    await fsp.writeFile(input, buffer, { mode: 0o600 });

    const filter = `loudnorm=I=${TARGET.I}:TP=${TARGET.TP}:LRA=${TARGET.LRA}:print_format=json`;
    const probe = await ffmpeg(['-nostats', '-i', input, '-map', '0:a:0', '-vn', '-af', filter, '-f', 'null', '-']);
    if (/Stream #\d+:\d+.*: Video:/.test(probe) && !/Video: (mjpeg|png)/.test(probe)) {
      // Cover art is fine; a real video track is not an audio ad.
      throw new AudioError('Upload an audio file, not a video', 'unsupported_type');
    }
    const duration = parseDuration(probe);
    if (duration == null) throw new AudioError('This file could not be read as audio', 'ffmpeg_failed');
    if (duration < MIN_SECONDS) throw new AudioError(`Audio ads must be at least ${MIN_SECONDS} seconds long`, 'too_short');
    if (duration > MAX_SECONDS) throw new AudioError('Audio ads can be at most 30 seconds long', 'too_long');
    const measured = parseLoudnorm(probe);
    if (!measured) throw new AudioError('This file could not be measured', 'ffmpeg_failed');
    if (measured.input_i < SILENT_BELOW) throw new AudioError('This file is silent or almost silent', 'silent');

    const second = [
      `loudnorm=I=${TARGET.I}:TP=${TARGET.TP}:LRA=${TARGET.LRA}`,
      `measured_I=${measured.input_i}:measured_TP=${measured.input_tp}:measured_LRA=${measured.input_lra}`,
      `measured_thresh=${measured.input_thresh}:offset=${measured.target_offset}:linear=true:print_format=json`,
    ].join(':');
    const encoded = await ffmpeg([
      '-nostats', '-i', input, '-map', '0:a:0', '-vn', '-map_metadata', '-1',
      '-af', second, '-ar', '44100', '-ac', '2', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', '-f', 'mp4', output,
    ]);
    const after = parseLoudnorm(encoded);
    const out = await fsp.readFile(output);
    return { buffer: out, sha256: sha256(out), durationSeconds: Math.round(duration * 100) / 100, loudness: after?.output_i ?? TARGET.I };
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
}

// Processes and stores an upload and inserts the creative with its asset.
// Advertiser uploads (orgId set) wait for review; house uploads serve at once.
export async function createAudioCreative({ buffer, title, campaignId = null, orgId = null, userId, companionId = null }) {
  title = typeof title === 'string' ? title.trim().slice(0, 120) : '';
  if (!title) throw new AudioError('Give the audio ad a title', 'title');
  const audio = await processAudio(buffer);
  const key = mediaKey(audio.sha256, 'm4a');
  if (!(await storage.exists(key))) await storage.put(key, audio.buffer);
  const result = await tx(async (db) => {
    if (orgId) await reserveCreative(db, orgId);
    const { rows: [creative] } = await db.query(
      `INSERT INTO creatives (campaign_id, org_id, review_status, kind, source, title, file_path, sha256, width, height, mime, bytes, created_by)
       VALUES ($1, $2, $3, 'audio', 'upload', $4, $5, $6, 0, 0, 'audio/mp4', $7, $8) RETURNING *`,
      [campaignId, orgId, orgId ? 'in_review' : 'approved', title, key, audio.sha256, audio.buffer.length, userId]
    );
    const { rows: [asset] } = await db.query(
      `INSERT INTO audio_assets (creative_id, file_name, sha256, bytes, duration_seconds, loudness_lufs, status)
       VALUES ($1, $2, $3, $4, $5, $6, 'ready') RETURNING *`,
      [creative.id, `${audio.sha256}.m4a`, audio.sha256, audio.buffer.length, audio.durationSeconds, audio.loudness]
    );
    // In the transaction, so a bad companion leaves no creative behind.
    if (companionId) await setCompanion(creative.id, companionId, { orgId, db });
    return { creative, asset };
  });
  return result;
}

// Attaches (or with null, removes) the image shown while the ad plays. Only an
// approved, active 300x250 or 250x250 image from the same library qualifies.
export async function setCompanion(creativeId, companionId, { orgId = null, db = { query } } = {}) {
  if (companionId) {
    const { rows } = await db.query(
      `SELECT 1 FROM creatives cr JOIN ad_sizes s ON s.id = cr.size_id
        WHERE cr.id = $1 AND cr.kind = 'image' AND cr.status = 'active' AND cr.review_status = 'approved'
          AND (s.width || 'x' || s.height) = ANY($2::text[])
          AND (($3::uuid IS NULL AND cr.org_id IS NULL) OR cr.org_id = $3::uuid)`,
      [companionId, COMPANION_SIZES, orgId]
    );
    if (!rows.length) throw new AudioError('Pick an approved 300×250 or 250×250 image from this library as the companion', 'bad_companion');
  }
  const { rowCount } = await db.query('UPDATE audio_assets SET companion_creative_id = $2, updated_at = now() WHERE creative_id = $1', [creativeId, companionId || null]);
  if (!rowCount) throw new AudioError('Audio ad not found', 'not_found');
}

// The companion as the player and the dashboards show it.
export function presentCompanion(row) {
  if (!row?.companion_id) return null;
  return {
    id: row.companion_id,
    imageUrl: imageUrlFor({ source: row.companion_source, external_url: row.companion_external_url, file_path: row.companion_file_path }),
    width: row.companion_width,
    height: row.companion_height,
  };
}

// SQL fragment: join it after `audio_assets <alias>` to get presentCompanion's fields.
export const companionJoin = (alias = 'a') => `
  LEFT JOIN creatives comp ON comp.id = ${alias}.companion_creative_id AND comp.status = 'active' AND comp.review_status = 'approved'`;
export const COMPANION_JOIN = companionJoin();
export const COMPANION_COLUMNS = `comp.id AS companion_id, comp.source AS companion_source, comp.external_url AS companion_external_url,
  comp.file_path AS companion_file_path, comp.width AS companion_width, comp.height AS companion_height`;

// Removes an audio creative, and its file when no other creative shares it.
export async function deleteAudioCreative(id, { orgId = null } = {}) {
  const { rows } = await query(
    "DELETE FROM creatives WHERE id = $1 AND kind = 'audio' AND (($2::uuid IS NULL AND org_id IS NULL) OR org_id = $2::uuid) RETURNING *",
    [id, orgId]
  );
  const creative = rows[0];
  if (!creative) return null;
  const { rows: others } = await query('SELECT 1 FROM creatives WHERE sha256 = $1 LIMIT 1', [creative.sha256]);
  if (!others.length) await storage.delete(creative.file_path);
  return creative;
}

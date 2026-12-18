// Paid (advertiser) campaigns: admin pricing, how much each campaign may still
// spend, and how paid and house campaigns share a slot's weight pool.

import { query } from '../db/pool.js';
import { HttpError } from '../middleware/auth.js';
import { invalidateVideoCache } from './video/sessions.js';

const CACHE_MS = 30_000;
const CPM_KEYS = ['banner', 'video_embedded', 'video_fullscreen', 'video_rewarded', 'audio'];
// Used only if the 005 seed row is missing.
const DEFAULT_PRICING = { banner: 200, video_embedded: 600, video_fullscreen: 800, video_rewarded: 1000, audio: 500, paidShare: 100 };

// --- Pricing -----------------------------------------------------------------

let pricingCache = null;

const validCpm = (v) => Number.isInteger(v) && v >= 1 && v <= 100_000;
const validShare = (v) => Number.isInteger(v) && v >= 0 && v <= 100;

// CPMs in cents per 1,000 impressions, and paidShare 0-100.
export async function getPricing() {
  if (pricingCache && Date.now() - pricingCache.at <= CACHE_MS) return pricingCache.value;
  const { rows } = await query("SELECT value FROM app_settings WHERE key = 'pricing'");
  const stored = rows[0]?.value || {};
  const value = {};
  for (const key of CPM_KEYS) value[key] = validCpm(stored[key]) ? stored[key] : DEFAULT_PRICING[key];
  value.paidShare = validShare(stored.paidShare) ? stored.paidShare : DEFAULT_PRICING.paidShare;
  pricingCache = { at: Date.now(), value };
  return value;
}

// Fields left out keep their current value.
export async function setPricing(next) {
  if (!next || typeof next !== 'object') throw new HttpError(400, 'invalid_request', 'Pricing must be an object');
  const current = await getPricing();
  const value = {};
  for (const key of CPM_KEYS) {
    const v = next[key] ?? current[key];
    if (!validCpm(v)) throw new HttpError(400, 'invalid_request', `${key} must be a whole number of cents from 1 to 100000`);
    value[key] = v;
  }
  const share = next.paidShare ?? current.paidShare;
  if (!validShare(share)) throw new HttpError(400, 'invalid_request', 'paidShare must be a whole number from 0 to 100');
  value.paidShare = share;
  await query(
    `INSERT INTO app_settings (key, value, updated_at) VALUES ('pricing', $1, now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [JSON.stringify(value)]
  );
  pricingCache = null;
  // paidShare changes serving weights.
  invalidateVideoCache();
  return value;
}

// --- Spendable budget --------------------------------------------------------

const surfaceCap = (impressions, cpm) => impressions > 0n
  ? { impressionsLeft: Number(impressions), cents: Number(impressions * cpm) / 1000 }
  : null;

// For each paid campaign that may serve now: per surface (banner manifest,
// video snapshot, audio, which shares the video snapshot), how many impressions it can still buy and the cents behind
// them; null where it cannot serve. An org's balance is split across its
// campaigns in proportion to their remaining budgets, and a campaign on both
// surfaces gets half on each, so every cap together never costs more than the
// balance. Daily budgets reset at 00:00 UTC.
export async function paidServingState() {
  const { rows } = await query(
    `WITH outstanding AS (
       SELECT c.id, c.org_id,
              greatest(0, d.billable - c.billed_impressions) * c.cpm_cents + c.spend_carry AS units
         FROM advertiser_delivery d JOIN campaigns c ON c.id = d.campaign_id
     ), reserved AS (
       SELECT id, units, sum(units) OVER (PARTITION BY org_id) AS org_units FROM outstanding
     )
     SELECT c.id, c.org_id, c.budget_cents, c.daily_budget_cents, c.cpm_cents, c.spent_cents,
            r.units::text AS pending_units, (o.balance_cents::numeric * 1000 - r.org_units)::text AS available_units,
            coalesce(t.spent_today, 0) AS spent_today,
            'banner' = ANY(c.formats) AND EXISTS (
              SELECT 1 FROM campaign_creatives cc JOIN creatives cr ON cr.id = cc.creative_id
               WHERE cc.campaign_id = c.id AND cr.org_id = c.org_id AND cr.kind = 'image'
                 AND cr.status = 'active' AND cr.review_status = 'approved' AND cr.size_id IS NOT NULL) AS on_banner,
            c.formats && ARRAY['video_embedded', 'video_fullscreen', 'video_rewarded']::text[] AND EXISTS (
              SELECT 1 FROM campaign_creatives cc JOIN creatives cr ON cr.id = cc.creative_id
                JOIN video_assets a ON a.creative_id = cr.id
               WHERE cc.campaign_id = c.id AND cr.org_id = c.org_id AND cr.kind = 'video'
                 AND cr.status = 'active' AND cr.review_status = 'approved' AND a.status = 'ready') AS on_video,
            -- Audio campaigns are audio-only (campaigns_audio_alone_check).
            'audio' = ANY(c.formats) AND EXISTS (
              SELECT 1 FROM campaign_creatives cc JOIN creatives cr ON cr.id = cc.creative_id
                JOIN audio_assets a ON a.creative_id = cr.id
               WHERE cc.campaign_id = c.id AND cr.org_id = c.org_id AND cr.kind = 'audio'
                 AND cr.status = 'active' AND cr.review_status = 'approved' AND a.status = 'ready') AS on_audio
       FROM campaigns c
       JOIN reserved r ON r.id = c.id JOIN advertiser_orgs o ON o.id = c.org_id
       LEFT JOIN (SELECT campaign_id, -sum(amount_cents) AS spent_today FROM credit_ledger
                   WHERE kind = 'spend' AND created_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
                   GROUP BY campaign_id) t ON t.campaign_id = c.id
      WHERE c.org_id IS NOT NULL AND c.status = 'active' AND c.review_status = 'approved'
        AND (c.starts_at IS NULL OR c.starts_at <= now()) AND (c.ends_at IS NULL OR c.ends_at > now())
        AND o.status = 'active' AND o.balance_cents > 0
        AND c.budget_cents IS NOT NULL AND c.cpm_cents IS NOT NULL AND c.spent_cents < c.budget_cents
      ORDER BY c.org_id, c.id`
  );

  const byOrg = new Map();
  // A campaign with nothing it can serve takes no share of the balance.
  for (const r of rows) {
    const pending = BigInt(r.pending_units);
    r.remaining = (BigInt(r.budget_cents) - BigInt(r.spent_cents)) * 1000n - pending;
    r.daily = r.daily_budget_cents == null ? r.remaining : (BigInt(r.daily_budget_cents) - BigInt(r.spent_today)) * 1000n - pending;
    if ((!r.on_banner && !r.on_video && !r.on_audio) || r.remaining <= 0n || r.daily <= 0n) continue;
    if (!byOrg.has(r.org_id)) byOrg.set(r.org_id, []);
    byOrg.get(r.org_id).push(r);
  }

  const state = new Map();
  for (const campaigns of byOrg.values()) {
    // Work in thousandths of a cent until the final whole-impression cap.
    const available = BigInt(campaigns[0].available_units);
    if (available <= 0n) continue;
    const totalRemaining = campaigns.reduce((sum, c) => sum + c.remaining, 0n);
    for (const c of campaigns) {
      const share = available * c.remaining / totalRemaining;
      const ceiling = c.remaining < c.daily ? c.remaining : c.daily;
      const cpm = BigInt(c.cpm_cents);
      const impressions = (share < ceiling ? share : ceiling) / cpm;
      if (c.on_audio) {
        const audio = surfaceCap(impressions, cpm);
        if (audio) state.set(c.id, { banner: null, video: null, audio });
        continue;
      }
      const videoCount = c.on_video ? (c.on_banner ? impressions / 2n : impressions) : 0n;
      const video = surfaceCap(videoCount, cpm);
      const banner = surfaceCap(impressions - videoCount, cpm);
      if (banner || video) state.set(c.id, { banner, video, audio: null });
    }
  }
  return state;
}

// --- Weights -----------------------------------------------------------------

// house: [{ id, weight }], paid: [{ id, cents }]. Paid weight follows the
// cents a campaign may still spend, so budgets pace instead of draining in
// turn. paidShare is the part of the pool paid campaigns get in total; at 100
// house campaigns only win when no paid campaign can serve the request. Paid
// campaigns missing from the result do not serve.
export function weightsFor({ house = [], paid = [] }, paidShare) {
  const weights = new Map();
  if (!paid.length) {
    for (const h of house) weights.set(h.id, h.weight);
    return weights;
  }
  if (paidShare >= 100) {
    for (const h of house) weights.set(h.id, h.weight * 1e-6);
    for (const p of paid) weights.set(p.id, p.cents);
    return weights;
  }
  for (const h of house) weights.set(h.id, h.weight);
  if (paidShare <= 0) return weights;
  const houseTotal = house.reduce((sum, h) => sum + Math.max(0, h.weight), 0);
  const paidTotal = paid.reduce((sum, p) => sum + p.cents, 0);
  // With no house weight to share against, paid campaigns keep raw weights.
  const scale = houseTotal > 0 && paidTotal > 0 ? (houseTotal * paidShare) / (100 - paidShare) / paidTotal : 1;
  for (const p of paid) weights.set(p.id, p.cents * scale);
  return weights;
}

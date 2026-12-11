// Builds the manifest the edge serves from: active campaigns, their
// creatives and targeting, and the budget each edge instance may still spend.

import crypto from 'node:crypto';
import { config } from '../config.js';
import { query } from '../db/pool.js';
import { imageUrlFor } from './creatives.js';
import { getPricing, paidServingState, weightsFor } from './paid.js';
import { googleDisplayConfig } from './video/providers.js';

const INSTANCE_WINDOW = '5 minutes';

// Registers the calling instance and returns how many are currently active.
// Budgets are global, so every key's instances count.
export async function touchInstance(siteKeyId, instanceId) {
  if (instanceId) {
    await query(
      `INSERT INTO edge_instances (site_key_id, instance_id) VALUES ($1, $2)
       ON CONFLICT (site_key_id, instance_id) DO UPDATE SET last_seen_at = now()`,
      [siteKeyId, instanceId.slice(0, 100)]
    );
  }
  const { rows } = await query(
    `SELECT count(*)::int AS n FROM edge_instances e JOIN site_keys k ON k.id = e.site_key_id
      WHERE k.revoked_at IS NULL AND e.last_seen_at > now() - interval '${INSTANCE_WINDOW}'`
  );
  return Math.max(1, rows[0].n);
}

// Paid banner campaigns that may spend now, with their approved image
// creatives from the org library. Null when the advertiser portal is off.
async function loadPaid() {
  if (!config.advertiser.enabled) return null;
  const [state, pricing] = await Promise.all([paidServingState(), getPricing()]);
  const ids = [...state].filter(([, v]) => v.banner).map(([id]) => id);
  if (!ids.length) return { state, pricing, campaigns: [], creatives: [] };
  const [campaigns, creatives] = await Promise.all([
    query(
      `SELECT id, name, weight, starts_at, ends_at, click_url, targeting_mode, total_impression_cap, daily_impression_cap
         FROM campaigns WHERE id = ANY($1::uuid[]) AND 'banner' = ANY(formats) ORDER BY id`,
      [ids]
    ),
    query(
      `SELECT cr.*, cc.campaign_id AS link_campaign_id, s.width AS size_width, s.height AS size_height
         FROM campaign_creatives cc JOIN creatives cr ON cr.id = cc.creative_id JOIN campaigns c ON c.id = cc.campaign_id
         JOIN ad_sizes s ON s.id = cr.size_id
        WHERE cc.campaign_id = ANY($1::uuid[]) AND cr.org_id = c.org_id
          AND cr.review_status = 'approved' AND cr.status = 'active' AND cr.kind = 'image' ORDER BY cr.id`,
      [ids]
    ),
  ]);
  return {
    state,
    pricing,
    campaigns: campaigns.rows,
    creatives: creatives.rows.map((cr) => ({ ...cr, campaign_id: cr.link_campaign_id })),
  };
}

export async function buildManifest({ siteKey, instances = 1 }) {
  const [campaigns, creatives, targets, usage, domains, google, paid] = await Promise.all([
    query(
      `SELECT id, name, weight, starts_at, ends_at, click_url, targeting_mode, total_impression_cap, daily_impression_cap
         FROM campaigns WHERE status = 'active' AND (ends_at IS NULL OR ends_at > now()) AND 'banner' = ANY(formats) AND org_id IS NULL ORDER BY id`
    ),
    query(
      `SELECT cr.*, s.width AS size_width, s.height AS size_height
         FROM creatives cr JOIN ad_sizes s ON s.id = cr.size_id JOIN campaigns c ON c.id = cr.campaign_id
        WHERE cr.status = 'active' AND cr.kind = 'image' AND c.status = 'active' ORDER BY cr.id`
    ),
    query(
      `SELECT cd.campaign_id, d.hostname FROM campaign_domains cd JOIN domains d ON d.id = cd.domain_id
        ORDER BY cd.campaign_id, d.hostname`
    ),
    query(
      `SELECT s.campaign_id, sum(s.n) AS total,
              sum(s.n) FILTER (WHERE s.hour >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') AS today
         FROM (SELECT campaign_id, hour, impressions AS n FROM stats_hourly
               UNION ALL SELECT campaign_id, hour, starts AS n FROM video_stats_hourly WHERE campaign_id IS NOT NULL) s
         JOIN campaigns c ON c.id = s.campaign_id
        WHERE c.status = 'active' AND (c.total_impression_cap IS NOT NULL OR c.daily_impression_cap IS NOT NULL)
        GROUP BY s.campaign_id`
    ),
    query('SELECT hostname FROM domains WHERE NOT enabled ORDER BY hostname'),
    googleDisplayConfig(),
    loadPaid(),
  ]);

  const used = new Map(usage.rows.map((r) => [r.campaign_id, r]));
  const share = (cap, spent) => (cap == null ? null : Math.max(0, Math.floor((cap - (spent || 0)) / instances)));
  const allowed = siteKey.allowedDomains;

  // House campaigns keep their admin caps; a paid campaign's budget is the
  // impressions its spendable cents buy, split across instances.
  const house = campaigns.rows.map((c) => ({
    ...c,
    budget: {
      total: share(c.total_impression_cap, used.get(c.id)?.total),
      daily: share(c.daily_impression_cap, used.get(c.id)?.today),
    },
  }));
  let rows = house;
  let creativeRows = creatives.rows;
  if (paid && paid.campaigns.length) {
    // Only campaigns that can actually serve a banner count toward the pool.
    const hasImage = new Set([...creatives.rows, ...paid.creatives].map((cr) => cr.campaign_id));
    const paidRows = paid.campaigns.filter((c) => hasImage.has(c.id));
    const weights = weightsFor(
      {
        house: house.filter((c) => hasImage.has(c.id)).map((c) => ({ id: c.id, weight: c.weight })),
        paid: paidRows.map((c) => ({ id: c.id, cents: paid.state.get(c.id).banner.cents })),
      },
      paid.pricing.paidShare
    );
    rows = [...house, ...paidRows.map((c) => ({ ...c, budget: { total: Math.floor(paid.state.get(c.id).banner.impressionsLeft / instances), daily: null } }))]
      .filter((c) => weights.has(c.id))
      .map((c) => ({ ...c, weight: weights.get(c.id) }));
    creativeRows = [...creativeRows, ...paid.creatives];
  }

  const body = {
    siteKeyId: siteKey.id,
    instances,
    // Ads serve on every host except the ones switched off here.
    blockedDomains: domains.rows.map((d) => d.hostname),
    // Patterns this API key is limited to; null means any host.
    allowedDomains: allowed && allowed.length ? allowed : null,
    // On these hosts Google fills every banner slot and campaigns do not serve.
    google,
    campaigns: rows
      .map((c) => ({
        id: c.id,
        name: c.name,
        weight: c.weight,
        startsAt: c.starts_at ? c.starts_at.toISOString() : null,
        endsAt: c.ends_at ? c.ends_at.toISOString() : null,
        clickUrl: c.click_url,
        targeting: {
          mode: c.targeting_mode,
          domains: targets.rows.filter((t) => t.campaign_id === c.id).map((t) => t.hostname),
        },
        // Remaining impressions for this instance; null means uncapped.
        // Daily budgets reset at 00:00 UTC.
        budget: c.budget,
        creatives: creativeRows
          .filter((cr) => cr.campaign_id === c.id)
          .map((cr) => ({
            id: cr.id,
            size: `${cr.size_width}x${cr.size_height}`,
            width: cr.width,
            height: cr.height,
            imageUrl: imageUrlFor(cr),
            alt: cr.alt_text,
          })),
      }))
      .filter((c) => c.creatives.length > 0),
  };

  // The version covers everything except the timestamp, so an unchanged
  // manifest keeps its ETag and answers 304.
  const version = crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 32);
  return { version, generatedAt: new Date().toISOString(), ...body };
}

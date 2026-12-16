import { Router } from 'express';
import { isUuid } from '../../../shared/validators.js';
import { query } from '../../db/pool.js';
import { loadOrg } from '../../middleware/advertiser.js';
import { asyncHandler, HttpError } from '../../middleware/auth.js';
import { reportRange } from '../../services/reports/range.js';

export const advertiserStats = Router();

async function report(orgId, filters) {
  const { from, to } = reportRange(filters);
  const { campaignId, granularity = 'day', tz = 'UTC' } = filters;
  if (campaignId != null && !isUuid(campaignId)) throw new HttpError(400, 'invalid_request', 'Choose a valid campaign');
  if (!['hour', 'day'].includes(granularity)) throw new HttpError(400, 'invalid_request', 'Choose hourly or daily totals');
  if (typeof tz !== 'string' || tz.length > 100) throw new HttpError(400, 'invalid_request', 'Invalid time zone');
  const { rows } = await query(
    `WITH org_campaigns AS (
       SELECT id, name FROM campaigns WHERE org_id = $1 AND ($4::uuid IS NULL OR id = $4)
     ), events AS (
       SELECT s.hour AS at, c.id, c.name, s.domain, s.impressions, s.clicks, 0 AS spend
         FROM stats_hourly s JOIN org_campaigns c ON c.id = s.campaign_id WHERE s.hour >= $2 AND s.hour < $3
       UNION ALL
       SELECT s.hour, c.id, c.name, s.domain, s.starts, s.clicks, 0
         FROM video_stats_hourly s JOIN org_campaigns c ON c.id = s.campaign_id
        WHERE s.provider = 'first_party' AND s.hour >= $2 AND s.hour < $3
       UNION ALL
       SELECT l.created_at, c.id, c.name, NULL, 0, 0, -l.amount_cents
         FROM credit_ledger l JOIN org_campaigns c ON c.id = l.campaign_id
        WHERE l.org_id = $1 AND l.kind = 'spend' AND l.created_at >= $2 AND l.created_at < $3
     ), buckets AS (
       SELECT date_trunc($5, at, $6) AS t, id, name, domain, impressions, clicks, spend FROM events
     )
     SELECT grouping(t) AS no_time, grouping(id) AS no_campaign, grouping(domain) AS no_site,
            t, id, name, domain, coalesce(sum(impressions), 0) AS impressions,
            coalesce(sum(clicks), 0) AS clicks, coalesce(sum(spend), 0) AS "spendCents"
       FROM buckets GROUP BY GROUPING SETS ((), (t), (id, name), (domain))
       ORDER BY t NULLS LAST, impressions DESC, id, domain`,
    [orgId, new Date(from), new Date(to), campaignId ?? null, granularity, tz]
  ).catch((err) => {
    if (err.code === '22023') throw new HttpError(400, 'invalid_request', 'Invalid time zone');
    throw err;
  });
  const result = { totals: {}, series: [], byCampaign: [], bySite: [] };
  for (const row of rows) {
    const { impressions, clicks, spendCents } = row;
    const metrics = { impressions, clicks, ctr: impressions ? 100 * clicks / impressions : 0 };
    if (!row.no_time) result.series.push({ t: row.t, ...metrics, spendCents });
    else if (!row.no_campaign) result.byCampaign.push({ id: row.id, name: row.name, ...metrics, spendCents });
    else if (!row.no_site) {
      // Charges belong to campaigns. There is no per-site ledger entry.
      if (row.domain !== null) result.bySite.push({ domain: row.domain, ...metrics });
    } else result.totals = { ...metrics, spendCents };
  }
  return result;
}

advertiserStats.get('/orgs/:orgId/stats', loadOrg('viewer'), asyncHandler(async (req, res) => {
  res.json(await report(req.org.id, req.query));
}));

advertiserStats.get('/orgs/:orgId/stats.csv', loadOrg('viewer'), asyncHandler(async (req, res) => {
  const { series } = await report(req.org.id, req.query);
  const lines = ['period,impressions,clicks,ctr_percent,spend_cents', ...series.map((r) =>
    [r.t.toISOString(), r.impressions, r.clicks, r.ctr.toFixed(2), r.spendCents].join(',')
  )];
  res.attachment('55gms-advertiser-report.csv').type('text/csv').send(lines.join('\r\n') + '\r\n');
}));

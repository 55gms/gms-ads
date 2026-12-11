// Bill only new delivery. The advisory lock serializes sweeps across processes;
// an ingest committed after the totals snapshot is picked up by the next one.
import { config } from '../config.js';
import { tx } from '../db/pool.js';
import { logger } from '../logger.js';
import { applyLedger } from './ledger.js';
import { invalidateVideoCache } from './video/sessions.js';

export async function runBillingSweep() {
  if (!config.advertiser.enabled) return { campaigns: 0, cents: 0 };
  const result = await tx(async (db) => {
    await db.query('SELECT pg_advisory_xact_lock(5519010)');
    const { rows } = await db.query(
      `WITH delivery AS (
         SELECT s.campaign_id, sum(s.impressions) AS n FROM stats_hourly s
           JOIN campaigns c ON c.id = s.campaign_id WHERE c.org_id IS NOT NULL GROUP BY 1
         UNION ALL
         SELECT s.campaign_id, sum(s.starts) AS n FROM video_stats_hourly s
           JOIN campaigns c ON c.id = s.campaign_id WHERE c.org_id IS NOT NULL AND s.provider = 'first_party' GROUP BY 1
       )
       SELECT c.id, c.org_id, sum(d.n)::text AS billable FROM campaigns c JOIN delivery d ON d.campaign_id = c.id
        WHERE c.cpm_cents IS NOT NULL GROUP BY c.id HAVING sum(d.n) > c.billed_impressions ORDER BY c.org_id, c.id`
    );
    const totals = { campaigns: 0, cents: 0 };
    if (!rows.length) return totals;
    await db.query('SELECT id FROM advertiser_orgs WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE',
      [[...new Set(rows.map((r) => r.org_id))]]);
    for (const { id, org_id: orgId, billable } of rows) {
      const locked = await db.query(
        'SELECT billed_impressions::text, cpm_cents, spend_carry FROM campaigns WHERE id = $1 AND org_id = $2 FOR UPDATE',
        [id, orgId]
      );
      const campaign = locked.rows[0];
      if (!campaign || BigInt(billable) <= BigInt(campaign.billed_impressions)) continue;
      const units = (BigInt(billable) - BigInt(campaign.billed_impressions)) * BigInt(campaign.cpm_cents) + BigInt(campaign.spend_carry);
      const cents = Number(units / 1000n);
      if (cents > 0) {
        await applyLedger(db, { orgId, amountCents: -cents, kind: 'spend', reference: `${id}:${billable}`, campaignId: id });
      }
      await db.query(
        `UPDATE campaigns SET billed_impressions = $2, spend_carry = $3, spent_cents = spent_cents + $4::bigint,
                status = CASE WHEN spent_cents + $4::bigint >= budget_cents THEN 'ended' ELSE status END
          WHERE id = $1`,
        [id, billable, Number(units % 1000n), cents]
      );
      totals.campaigns += 1;
      totals.cents += cents;
    }
    return totals;
  });
  if (result.campaigns) invalidateVideoCache();
  return result;
}

let interval;
let kick;
let running;
function scheduledSweep() {
  if (!running) {
    running = runBillingSweep()
      .catch((err) => logger.error('billing sweep failed', { error: err.message }))
      .finally(() => { running = null; });
  }
  return running;
}

export function startBillingSweep(intervalMs = 60_000) {
  if (!config.advertiser.enabled || interval) return;
  scheduledSweep();
  interval = setInterval(scheduledSweep, intervalMs);
  interval.unref();
}

export function kickBillingSweep() {
  if (!interval || kick) return;
  kick = setTimeout(() => {
    kick = null;
    scheduledSweep();
  }, 5000);
  kick.unref();
}

export function stopBillingSweep() {
  clearInterval(interval);
  clearTimeout(kick);
  interval = kick = null;
  return running;
}

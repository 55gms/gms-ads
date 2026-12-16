-- Shared by cap calculation and charging so a fresh video snapshot or manifest
-- accounts for delivery that has arrived since the last sweep.
CREATE VIEW advertiser_delivery AS
SELECT c.id AS campaign_id, c.org_id,
       coalesce((SELECT sum(s.impressions) FROM stats_hourly s WHERE s.campaign_id = c.id), 0)
       + coalesce((SELECT sum(v.starts) FROM video_stats_hourly v
                   WHERE v.campaign_id = c.id AND v.provider = 'first_party'), 0) AS billable
  FROM campaigns c WHERE c.org_id IS NOT NULL AND c.cpm_cents IS NOT NULL;

-- Self-serve advertisers: orgs, members, invites, a credits ledger, creative
-- review, and paid-campaign columns. Additive only; house campaigns default to
-- review_status = 'approved' and keep working unchanged.

-- --- Users -------------------------------------------------------------------
ALTER TABLE users
  ADD COLUMN kind text NOT NULL DEFAULT 'staff' CHECK (kind IN ('staff', 'advertiser')),
  ADD COLUMN handle text;

-- --- Advertiser orgs ---------------------------------------------------------
CREATE TABLE advertiser_orgs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  website text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  balance_cents bigint NOT NULL DEFAULT 0,
  stripe_customer_id text UNIQUE,
  billing_email text,
  reviewed_at timestamptz,
  suspended_reason text,
  created_by uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE advertiser_members (
  org_id uuid NOT NULL REFERENCES advertiser_orgs (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('owner', 'manager', 'viewer')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, user_id)
);
CREATE INDEX advertiser_members_user_idx ON advertiser_members (user_id);

CREATE TABLE advertiser_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES advertiser_orgs (id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('owner', 'manager', 'viewer')),
  note text,
  token_hash text NOT NULL UNIQUE,
  invited_by uuid REFERENCES users (id) ON DELETE SET NULL,
  expires_at timestamptz NOT NULL,
  accepted_by uuid REFERENCES users (id) ON DELETE SET NULL,
  accepted_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX advertiser_invites_org_idx ON advertiser_invites (org_id);

-- --- Paid campaigns ----------------------------------------------------------
ALTER TABLE campaigns
  ADD COLUMN org_id uuid REFERENCES advertiser_orgs (id),
  ADD COLUMN budget_cents bigint CHECK (budget_cents IS NULL OR budget_cents > 0),
  ADD COLUMN daily_budget_cents bigint CHECK (daily_budget_cents IS NULL OR daily_budget_cents > 0),
  ADD COLUMN cpm_cents integer CHECK (cpm_cents IS NULL OR cpm_cents > 0),
  ADD COLUMN spent_cents bigint NOT NULL DEFAULT 0,
  ADD COLUMN billed_impressions bigint NOT NULL DEFAULT 0,
  -- Thousandths of a cent not yet charged.
  ADD COLUMN spend_carry integer NOT NULL DEFAULT 0 CHECK (spend_carry BETWEEN 0 AND 999),
  ADD COLUMN review_status text NOT NULL DEFAULT 'approved'
    CHECK (review_status IN ('draft', 'in_review', 'approved', 'rejected', 'changes_requested')),
  ADD COLUMN review_note text,
  ADD COLUMN pending_click_url text,
  ADD COLUMN submitted_at timestamptz;
CREATE INDEX campaigns_org_idx ON campaigns (org_id);

-- --- Credits ledger ----------------------------------------------------------
-- No FK on campaign_id: ledger history outlives a deleted campaign.
CREATE TABLE credit_ledger (
  id bigserial PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES advertiser_orgs (id),
  campaign_id uuid,
  amount_cents bigint NOT NULL,
  kind text NOT NULL CHECK (kind IN ('topup', 'spend', 'adjustment', 'refund')),
  reference text NOT NULL,
  note text,
  created_by uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (kind, reference)
);
CREATE INDEX credit_ledger_org_idx ON credit_ledger (org_id, created_at DESC);
CREATE INDEX credit_ledger_spend_idx ON credit_ledger (campaign_id, created_at) WHERE kind = 'spend';

-- --- Creatives ---------------------------------------------------------------
ALTER TABLE creatives
  ADD COLUMN org_id uuid REFERENCES advertiser_orgs (id) ON DELETE CASCADE,
  ADD COLUMN review_status text NOT NULL DEFAULT 'approved'
    CHECK (review_status IN ('in_review', 'approved', 'rejected', 'changes_requested')),
  ADD COLUMN review_note text;
CREATE INDEX creatives_org_idx ON creatives (org_id) WHERE org_id IS NOT NULL;

-- A paid campaign picks creatives from its org's library.
CREATE TABLE campaign_creatives (
  campaign_id uuid NOT NULL REFERENCES campaigns (id) ON DELETE CASCADE,
  creative_id uuid NOT NULL REFERENCES creatives (id) ON DELETE CASCADE,
  PRIMARY KEY (campaign_id, creative_id)
);
CREATE INDEX campaign_creatives_creative_idx ON campaign_creatives (creative_id);

-- --- Moderation, sign-in, settings -------------------------------------------
CREATE TABLE blocked_click_domains (
  hostname text PRIMARY KEY,
  note text,
  created_by uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Single-use 55GMS sign-in assertions.
CREATE TABLE gms_assertions (
  jti text PRIMARY KEY,
  expires_at timestamptz NOT NULL
);
CREATE INDEX gms_assertions_expires_idx ON gms_assertions (expires_at);

CREATE TABLE app_settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- Placeholder CPMs in cents per 1,000 impressions; admins set the real ones.
INSERT INTO app_settings (key, value) VALUES
  ('pricing', '{"banner":200,"video_embedded":600,"video_fullscreen":800,"video_rewarded":1000,"paidShare":100}');

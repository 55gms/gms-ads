-- Audio ads: one short, unskippable ad between songs in 55GMS Music.
-- Additive only: banner and video campaigns and creatives are untouched.

-- --- Campaign format --------------------------------------------------------
-- An audio campaign is audio-only, so its locked CPM is the audio price.
ALTER TABLE campaigns DROP CONSTRAINT IF EXISTS campaigns_formats_check;
ALTER TABLE campaigns
  ADD CONSTRAINT campaigns_formats_check CHECK (
    formats <@ ARRAY['banner', 'video_embedded', 'video_fullscreen', 'video_rewarded', 'audio']::text[] AND cardinality(formats) > 0),
  ADD CONSTRAINT campaigns_audio_alone_check CHECK (NOT ('audio' = ANY (formats)) OR formats = '{audio}');

-- --- Audio creatives --------------------------------------------------------
-- An audio creative is a creatives row (kind = 'audio', an uploaded .m4a on
-- the media volume) plus one audio_assets row.
ALTER TABLE creatives DROP CONSTRAINT IF EXISTS creatives_kind_check;
ALTER TABLE creatives ADD CONSTRAINT creatives_kind_check CHECK (kind IN ('image', 'video', 'audio'));

ALTER TABLE creatives DROP CONSTRAINT IF EXISTS creatives_check;
ALTER TABLE creatives
  ADD CONSTRAINT creatives_check CHECK (
    (kind = 'image' AND size_id IS NOT NULL AND (
      (source = 'upload' AND file_path IS NOT NULL AND sha256 IS NOT NULL)
      OR (source = 'external' AND external_url IS NOT NULL)))
    OR (kind = 'video' AND source IN ('stream', 'external'))
    OR (kind = 'audio' AND source = 'upload' AND file_path IS NOT NULL AND sha256 IS NOT NULL)
  );

CREATE TABLE audio_assets (
  creative_id uuid PRIMARY KEY REFERENCES creatives (id) ON DELETE CASCADE,
  file_name text NOT NULL CHECK (file_name ~ '^[a-f0-9]{64}\.m4a$'),
  sha256 text NOT NULL,
  bytes integer NOT NULL,
  duration_seconds numeric(6, 2) NOT NULL,
  -- Integrated loudness after normalization.
  loudness_lufs numeric(5, 2),
  status text NOT NULL DEFAULT 'processing' CHECK (status IN ('processing', 'ready', 'failed')),
  error text,
  -- Optional 300x250 or 250x250 image shown in the player while the ad plays.
  companion_creative_id uuid REFERENCES creatives (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audio_assets_status_idx ON audio_assets (status);
CREATE INDEX audio_assets_companion_idx ON audio_assets (companion_creative_id) WHERE companion_creative_id IS NOT NULL;

-- --- Sessions ---------------------------------------------------------------
ALTER TABLE ad_sessions DROP CONSTRAINT IF EXISTS ad_sessions_format_check;
ALTER TABLE ad_sessions
  ADD CONSTRAINT ad_sessions_format_check CHECK (format IN ('video_embedded', 'video_fullscreen', 'video_rewarded', 'audio'));
-- The spacing check looks up a viewer's recent audio sessions.
CREATE INDEX ad_sessions_audio_viewer_idx ON ad_sessions (viewer_key, created_at) WHERE format = 'audio';

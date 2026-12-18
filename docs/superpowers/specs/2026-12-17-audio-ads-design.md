# Audio ads in 55GMS Music — design

Date: 2026-12-17
Status: draft, awaiting approval. Decided: a break is due after 15 minutes of music; ads cannot be skipped; companion image is optional; Premium accounts get no audio ads.

## Intent

55GMS Music plays songs back to back for long stretches, often in a background tab, where image and video slots are never seen. This adds a third ad surface: a short **audio ad between two songs**, once every 15 minutes of listening, served and counted by gms-ads like the video ads are, and sold to self-serve advertisers as its own format.

## Goals

- A free listener hears one audio ad (30 s or less) at a track change once 15 minutes of music have played since the last ad.
- The ad plays through the music player's own `<audio>` element, so it works in background tabs, on lock screens and with Media Session controls.
- Ads cannot be skipped. Pause and volume still work.
- An ad can carry an optional companion image with a click URL, shown in the player while it plays.
- Verified Premium accounts never get an audio ad. The decision is made on the server, from the edge's verified Premium flag, not from the browser.
- Audio creatives are loudness-normalized on upload so an ad is never louder than the music around it.
- Admins and advertisers see audio stats: requests, fills, impressions (starts), quartiles, completes, companion clicks, listen-through rate.
- Self-serve advertisers can buy audio campaigns at an audio CPM, with the same review rules as other creatives.

## Non-goals (for this version)

- Pods of more than one ad per break.
- External audio ad networks (VAST audio fallback). The design keeps the door open; see Later.
- A rewarded "listen to an ad, get ad-free time" option. See Later.
- Ads in the old `/misc/musicplayer/` page, which is being replaced by the new Music page.
- Targeting by genre, artist or anything the listener plays.
- Text-to-speech or ad-building tools for advertisers. They upload a finished file.

## Anti-goals (would be a failure even if it works)

- Music failing to play, or a song being cut off, because of an ad. Any ad error, slow load or missing fill goes straight on to the next song.
- An ad starting in the middle of a song.
- A Premium account hearing an audio ad.
- An ad noticeably louder than the music.
- Advertiser audio serving before a human approved it.
- Browsers talking to the ad server directly. Audio files and sessions go through the edge, like everything else.

## Constraints found in the code

- **One `<audio>` element plays all music.** `static/assets/js/music-player.js` in 55GMS keeps a single element on `<body>` (marked `data-gms-keep`, so page swaps never touch it). Its `ended` handler calls `next(true)`; the user's next button calls `next()`. `load()` sets a fresh ticketed `src`. Browsers allow that element to keep playing without a new user gesture; a second `Audio()` started from a timer is often blocked by autoplay rules or throttled in background tabs.
- **Premium reaches the edge only under `/api/_ads`.** `script.js` points `data-video-endpoint` at `/api/_ads`, where the edge's `viewer(req)` hook (`utils/ads.js` in 55GMS) sees the session and returns `{ premium }`. The edge signs a viewer key and forwards `premium` to `/api/v1/video/sessions`. Anything the browser sends about Premium is ignored.
- **Video sessions are the right model.** `server/services/video/sessions.js` already does selection, session tokens, server-timed milestones (`impression, start, q1, midpoint, q3, complete`), clicks, per-viewer limits and `video_stats_hourly`. `policy.js` already supports "not skippable" (`skipAfterSeconds: null`).
- **The edge serves images from its own origin** (`/_ads/m/<sha256>.<ext>`, fetched once from `/media`, held in memory). It accepts image extensions only and has no `Range` support. Safari will not play audio from a URL that ignores `Range`.
- **The runtime image has no ffmpeg.** `Dockerfile` is `node:22-slim`.
- **Paid campaigns lock one `cpm_cents`** and `paidServingState()` splits each campaign's cap between a banner surface and a video surface.

## Approaches considered

### Where the ad plays

1. **The player's own `<audio>` element — chosen.** Swap `src` to the ad at a track change, then load the next song when it ends. Same autoplay permission, background behavior and lock-screen controls as music.
2. A second `Audio()` for the ad, pausing the music meanwhile. Simpler state, but it is blocked or silently paused in background tabs and on iOS, which is exactly where most listening happens.
3. Server-side insertion into the music stream. Seamless, but the music relay streams googlevideo bytes per ticket; splicing ads in would mean re-encoding and would break seeking and lyrics sync.

### Where the audio file is hosted

1. **gms-ads media volume, served by the edge at `/_ads/m/<sha256>.m4a` — chosen.** Same path as image creatives, keeps "browsers never reach the ad server", files are small (about 500 KB for 30 s), and the edge holds them in memory, which makes `Range` replies trivial.
2. BunnyCDN Storage. Good for large media, but adds a second storage backend for files this small and exposes a third-party host to the player.
3. Bunny Stream. Video only.

### When an ad is due

1. **By listening time, delivered at the next track change of any kind (song ended or user pressed next) — chosen.** Skipping songs near their end cannot dodge ads, and an ad never cuts a song.
2. Every N songs. Uneven: short songs mean more ads.
3. Only on natural `ended`. Easy to dodge by pressing next.

## Design

### 1. Format and campaign

- New campaign format **`audio`**. Added to the `campaigns_formats_check` constraint and to the `ad_sessions.format` and `video_stats_hourly`-related checks (see Data model).
- An audio campaign is **audio-only**: `formats = '{audio}'`. It cannot mix with banner or video formats, so its locked `cpm_cents` is the audio price and the paid split stays simple. The admin and advertiser campaign forms show Audio as a separate campaign type.
- Policy for every audio session: `skipAfterSeconds: null` (never skippable), no reward. `playbackPolicy` gains an `audio` branch that returns this.

### 2. Audio creatives

- `creatives.kind` gains `'audio'`. An audio creative has no `size_id`.
- New table `audio_assets` (one row per audio creative):
  - `creative_id` (PK, FK, cascade), `file_name` (`<sha256>.m4a`), `sha256`, `bytes`, `duration_seconds`, `loudness_lufs` (measured after normalization), `status` (`processing`, `ready`, `failed`), `error`, `companion_creative_id` (nullable FK to an image creative), `created_at`, `updated_at`.
- **Upload** (admin and advertiser routes, Multer as for images): accepts MP3, M4A/AAC, WAV, OGG/Opus, FLAC up to 20 MB, checked with `file-type`, not the extension.
- **Processing** (`server/services/audio.js`), run with ffmpeg as a child process with a time limit:
  1. Probe duration. Reject under 5 s or over 30.5 s.
  2. Two-pass `loudnorm` to **−14 LUFS integrated, −1 dBTP true peak**, matching typical streaming loudness.
  3. Encode AAC-LC 128 kbps, 44.1 kHz, stereo, `.m4a` with `+faststart`, metadata stripped.
  4. Reject output that is near silent (integrated loudness below −40 LUFS after the first pass).
  5. Store as `creatives/<sha256>.m4a` on the media volume; set `status = 'ready'`.
  Processing runs in the request for files this small; a failure sets `status = 'failed'` with a readable error.
- The `Dockerfile` runtime stage installs `ffmpeg` (`apt-get install --no-install-recommends ffmpeg`). `FFMPEG_PATH` overrides the binary for development.
- **Companion (optional):** any approved image creative of size **300x250** or **250x250**, picked from the org's (or house) creatives on the audio creative's form. Square art fits the player best; 300x250 reuses existing display art.
- **Review:** an advertiser's audio creative goes through the existing review queue. The reviewer gets an audio player with the waveform and duration, plus the companion and click URL. Editing the file, companion or click URL sends it back to review, as for other creatives.

### 3. Serving an audio break

Flow for one break:

```
music-player.js (next)   ──▶ ads.js audio host ──POST /api/_ads/v/session {format:'audio'}──▶ edge
                                                                     edge adds viewer key + premium ──▶ /api/v1/video/sessions
   ◀── { fill, token, ad: { src:'/_ads/m/<sha>.m4a', duration, companion? }, policy } ──
   audio.src = ad.src … events (start, q1, midpoint, q3, complete) ──▶ /api/_ads/v/events
   companion click ──▶ /api/_ads/v/click (server records, returns the URL)
```

- **Server (`createSession`)**: for `format: 'audio'`:
  - If `premium` is true, return `{ fill: false, reason: 'premium' }` without selecting or recording a request. This is the authoritative Premium rule.
  - Otherwise select among active, approved audio campaigns with a ready audio asset (`selectVideo` generalizes to `selectMedia`, or a parallel `selectAudio`), applying the same weights, caps, domain rules and paid caps as video.
  - Response `ad`: `{ kind: 'audio', src, durationSeconds, title, companion: { imageUrl, width, height } | null }`. `clickUrl` is present only when there is a companion.
  - **Server-side spacing**: `checkViewerLimits` also refuses an audio session (`fill: false, reason: 'too_soon'`) when the same viewer key started an audio session less than 14 minutes ago, so a tampered client cannot raise the rate.
- **Events**: the existing milestone checks apply unchanged. The impression is counted at `start` (when audio actually begins), which is the usual rule for audio. `complete` requires server-elapsed time of at least the ad's duration minus the clock tolerance, as for video.
- **Edge**: `VIDEO_FORMATS` gains `'audio'`. `MEDIA_RE` accepts `.m4a`; `fetchMedia` asks for `audio/*` for that extension; the media handler answers `Range` requests with `206` and `Accept-Ranges: bytes` (the body is already a buffer). Responses are `Cache-Control: public, max-age=31536000, immutable`, since names are content hashes.
- **Ad server `/media`** serves `creatives/<sha>.m4a` with `Content-Type: audio/mp4`.

### 4. Client: the audio host in the embed

- `embed/src/video/host.js` gains `audioBreak({ element, onState })`, exposed as `window.__gmsAdsVideo.host(base).audioBreak(...)`, in `video.min.js` (already loaded on demand; no new bundle).
- `audioBreak` returns a promise that resolves to an outcome: `completed`, `no_fill`, `premium`, `too_soon`, `error`, or `aborted`. It **never rejects**.
- What it does:
  1. Request a session (`format: 'audio'`) with a 3 s timeout. No fill → resolve.
  2. Remember the element's current `src`, then set `element.src = ad.src` and `play()`. If playback has not started within 5 s, or `error` fires, resolve `error`.
  3. Push `impression` and `start` when `playing` first fires, then quartiles from `timeupdate`, `complete` on `ended`.
  4. Call `onState({ remaining, duration, companion, clickUrl })` about once a second so the music UI can draw the ad state.
  5. `abort()` (returned alongside the promise) stops the ad, for example when the user plays a different playlist mid-ad. It resolves `aborted`, and the session closes.
- The module checks `element.volume` and `element.muted`; when the listener has muted the player, it does not request an ad at all (`no_fill` locally) and the timer is not reset. Muting mid-ad is allowed and recorded as a `mute` event.

### 5. Music player (55GMS repo)

`static/assets/js/music-player.js`:

- **Listening clock.** Count seconds of actual music playback (from the existing ticker, only while a real track is playing, not during ads, pauses or buffering). Keep it in `localStorage` (`gms-music-ad-clock`: `{ listened, lastAdAt }`) so a reload or a new tab does not reset it. A break is **due** when `listened >= 900`.
- **When it runs.** At the start of `next()` (both `auto` and user-pressed), if a break is due, run it before `load()`. Never on `prev()`, `seek()`, `jump()` back within the same song, or the first `play()` of a new queue. A new `play(tracks)` while due does run the break first, since starting a new playlist is a track change.
- **Premium.** The page already knows if the account is Premium; when it is, the player never calls `audioBreak` (saves a request). The server's `premium` check is still the authority.
- **Loading the embed.** `script.js` loads `ads.min.js` (with `data-video-endpoint="/api/_ads"`) only on pages with a slot or a rewarded hook, and the player lives on every page through page swaps. `fillAdSlots` is split so the player can call a new `window.GMSAds.ensure()` that loads the embed on demand (same tag, SRI and endpoints) the first time a break is due, then waits for `window.__gmsAdsVideo`. It does not load when ads are turned off for the site (`ads.banners` and video both off).
- **During the ad.**
  - `GMSMusic` state gains `ad: { remaining, duration, companion, clickUrl } | null` and emits `changed`. The bar, mini player, full player and lyrics view show "Ad · 0:22" and the companion when present (clicking it opens `clickUrl` in a new tab through `/api/_ads/v/click`), and hide the song's title, art and lyrics.
  - The seek bar is disabled; next, previous and shuffle are disabled; play/pause and volume work.
  - Media Session metadata is `{ title: 'Advertisement', artist: '55GMS Music' }` plus the companion as artwork if there is one; `nexttrack`, `previoustrack`, `seekto`, `seekforward` and `seekbackward` handlers are set to no-ops, then restored.
  - `saveSession()` does not save the ad as the current track. A reload during an ad restores the next song paused, with the break still due.
  - History (`HISTORY_AFTER`) never records ad playback.
- **After the break.**
  - `completed` → `listened = 0`, `lastAdAt = now`.
  - `no_fill`, `too_soon`, `error`, `premium` → keep the music going; set `listened = 600` so the next try is about 5 minutes of music later, not at every song.
  - `aborted` → break stays due.
  - Then `load(0, true)` for the next song, exactly as today. The player's `error`/`stalled` recovery must ignore errors raised while `ad` is set, so an ad error never triggers `skipBroken()`.

### 6. Stats

- `video_stats_hourly` already keys on `format`, so audio rows land there with `format = 'audio'`. Its counters cover requests, fills, starts, quartiles, completes and clicks.
- Admin dashboard: an **Audio** tab next to Video with requests, fill rate, starts, completes, listen-through rate (completes / starts) and companion clicks, per campaign, creative and domain.
- Advertiser portal: audio campaigns show impressions (starts), listen-through rate, companion clicks and spend.
- `advertiser_delivery` (migration 007) counts video starts as billable; it counts audio starts the same way, since they live in the same table.

### 7. Pricing and paid delivery

- `paid.js`: `CPM_KEYS` gains `audio`; `DEFAULT_PRICING.audio = 500` (placeholder, admins set the real price in Settings).
- `paidServingState()` adds an `on_audio` check (an approved, active audio creative with a ready asset). Since audio campaigns are audio-only, the whole cap goes to an `audio` surface; the session service reads it the way it reads `video` today.

### 8. Data model (migration `008_audio.sql`)

Additive only:

- `campaigns_formats_check`: add `'audio'`; add a check that a campaign containing `'audio'` has `formats = '{audio}'`.
- `creatives.kind`: add `'audio'`; extend `creatives_check` with `(kind = 'audio' AND source = 'upload')`.
- `CREATE TABLE audio_assets (...)` as in section 2, with an index on `status`.
- `ad_sessions.format` check: add `'audio'`.
- `ad_providers.formats` stays as is (no external audio providers yet).
- Pricing setting gains the `audio` key, defaulting as above.

### 9. Security and safety

- Uploads: size limit, `file-type` sniffing, ffmpeg run with an argument array (no shell), a 30 s time limit, input written to a temp file the process owns, output named by its own sha256.
- The edge serves only names matching `^[a-f0-9]{64}\.m4a$`.
- Companion click URLs go through the existing click URL validation and review.
- Audio content review is manual, as for images and video; reviewers listen to the whole ad. The review screen notes that the audience skews young.

## Work in the 55GMS repo

- `music-player.js`: listening clock, break in `next()`/`play()`, ad state, Media Session swap, error-recovery guard, session save rule.
- `music-bar.js`, `music-mini.js`, the full player in `music-views.js`, and `music-lyrics.js`: draw the ad state and the companion.
- `script.js`: `GMSAds.ensure()` to load the embed on demand; bump the `ads.min.js` tag and SRI hash once the new embed is released.
- No change to `utils/ads.js`: Premium already reaches the edge under `/api/_ads`.

## New configuration (ad server)

- `FFMPEG_PATH` (optional): ffmpeg binary, default `ffmpeg`.
- `AUDIO_ADS_ENABLED` (default `false`): when off, audio sessions answer `fill: false, reason: 'disabled'` and the audio forms are hidden. Turned on after house audio has run on the Music page.

## Rollout

1. Ad server and edge: format, migration, upload and processing, sessions, edge media with `Range`, admin forms and stats. House audio campaigns only, flag off.
2. Embed: `audioBreak` in `video.min.js`, release a new tag.
3. 55GMS: player changes, behind the flag on the ad server (no fill means no ads, so the player can ship first).
4. Turn the flag on with house ads; watch fill, errors and listen-through for a week.
5. Self-serve: Audio campaign type in the advertiser portal with the audio CPM.

## Later

- **VAST audio fallback.** `vast.js` can already parse VAST; picking an `audio/*` `MediaFile` and adding `audio` to a VAST provider's formats would let an audio network fill unsold breaks.
- **Rewarded ad-free time.** Offer "listen to one ad, get an hour without ads" using the existing reward grants.
- **Pods of two** for longer listening sessions.

## Left to the builder

- Whether `selectVideo` is generalized or a sibling `selectAudio` is added; whichever keeps `selection.js` readable.
- Exact layout of the ad state in each player view, following the existing music UI.
- Whether the reviewer waveform is drawn with the Web Audio API or from a waveform image made at upload.

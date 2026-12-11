# Self-serve advertisers — design

Date: 2026-12-10
Status: draft, awaiting approval (pricing: fixed CPM; sign-in: 55GMS handoff; Google first; same Stripe account)

## Intent

gms-ads today is an internal ad server: 55GMS staff sign in with Authometry, upload creatives, and run house campaigns that are picked by a fixed weight. Nothing is priced or charged.

This adds a self-serve side, in the spirit of Google Ads, so **outside brands and game developers** can buy reach on 55GMS: they sign in with their **55GMS account**, buy **credits through Stripe**, upload creatives easily, create campaigns that spend those credits, and work as a **team**. Every creative and campaign is **reviewed before it serves**, because the audience skews young and outside advertisers will try to run things that do not belong there.

## Goals

- An advertiser signs in with an existing 55GMS account, with no separate password.
- Advertisers belong to an **organization** with several members and roles.
- Organizations buy credits with Stripe Checkout and see their balance and a full transaction history.
- Pricing is **fixed CPM** set by 55GMS admins, per format.
- Campaigns have a budget; spend is deducted from the org balance as impressions are reported, and serving stops when the budget or the balance runs out.
- Uploading creatives is easy: drag and drop several files, sizes detected automatically, instant preview at the real slot size.
- Every creative and click URL passes automated checks and then manual approval before serving. Editing an approved creative or click URL sends it back to review.
- House campaigns keep working exactly as today and share inventory with paid campaigns.

## Non-goals (for this version)

- Auctions or bidding (CPM is fixed).
- Pay per click.
- Self-serve refunds of credits to a card. Admins can adjust a balance manually (recorded in the ledger); actual Stripe refunds are done by hand in Stripe.
- Advertiser payouts or publisher revenue share (no Stripe Connect).
- Geographic, device, or audience targeting beyond what the edge already knows (format and site/domain).
- Invoicing / net terms. Prepaid only.

## Anti-goals (would be a failure even if it works)

- Anything an advertiser uploads serving before a human approved it.
- An org being charged for impressions it was not served, or materially more than its balance (more than one flush window of overspend at worst; see Spend).
- A 55GMS session token or password ever reaching the ad server.
- House campaigns or the existing admin dashboard getting worse or harder to use.
- The edge module gaining dependencies or advertiser-specific logic beyond what selection already needs.

## Constraints found in the code

- **Identity is split.** Admins use Authometry (OIDC, `users` keyed on `(iss, sub)`). 55GMS players use 55GMS's own accounts (`services/accounts.js` in the 55GMS repo, Postgres or the Cloudflare Worker backend) with an HMAC-signed `session` token (`utils/sessionToken.js`). 55GMS accounts have a **uuid and username/handle, no email**.
- **Stats arrive hourly** from each edge as aggregates per campaign/creative/domain/hour (`stats_hourly`, `services/ingest.js`). That is the only reliable source of served impressions, so billing is driven by ingest.
- **The edge already enforces per-instance remaining caps.** `buildManifest` splits `total_impression_cap` / `daily_impression_cap` minus what is already counted across live edge instances and sends a remaining count each manifest pull (~1 min). Budgets can reuse that mechanism by converting money into an impression cap.
- **Selection is weighted** (`edge/lib/selection.js`, `pickWeighted` by `campaign.weight`, 1–100).
- **Video creatives** go through Bunny Stream with a tus upload and a poller (`services/video/*`). Image creatives are processed with Sharp, stored by sha256, served by the edge from its own origin.
- **Stripe already exists in 55GMS** (`services/billing.js`, webhook route with signature check on raw body), which is the pattern to follow.

## Approaches considered

### Pricing and competition

1. **Fixed CPM — chosen.** Admin sets a price per 1,000 impressions per format. Simple to explain, predictable, fits the weighted selection with small changes.
2. CPM bidding — more revenue under demand, but needs an auction in the edge, floors, and explaining losses. Too much for v1.
3. CPC — invites click fraud; bot filtering is not strong enough to charge real money per click.

### How a 55GMS login reaches the ad server

1. **"Sign in with 55GMS" handoff — chosen.** A new route on 55GMS reads the player's existing session (or makes them log in), then redirects back to the ad server with a short-lived signed assertion. The ad server issues its own session. 55GMS gains one small route and a shared secret; everything else lives in gms-ads.
2. Portal served through the edge on 55GMS domains — 55GMS cookies would work directly, but the zero-dependency edge would have to proxy uploads, Stripe, and the dashboard on every host.
3. Move 55GMS accounts into Authometry — one identity, but a migration of every player account.

## Design

### 1. Sign in with 55GMS

Flow (Authorization-Code-like, but minimal):

1. `GET ads.lsjc.dev/advertise/auth/login` creates a random `state`, stores it in an encrypted, HTTP-only, 10-minute cookie (same pattern as the Authometry attempt cookie in `server/auth/oidc.js`), and redirects to `https://<55gms host>/ads/authorize?state=…&return=<ads callback>`.
2. 55GMS `/ads/authorize`:
   - Checks `return` against an allowlist (`ADS_ADVERTISER_CALLBACKS` env) — never an open redirect.
   - If not signed in, shows the normal 55GMS login and comes back.
   - Shows a one-click consent screen ("Sign in to 55GMS Ads as @handle?") so a third-party page cannot silently log someone in.
   - On confirm, redirects to `return?code=<assertion>&state=<state>`.
3. The assertion is a compact token signed with **Ed25519** (55GMS holds the private key, the ad server holds only the public key, so a leak of the ad server cannot forge logins): `{ iss: "55gms", aud: "gms-ads", sub: <55GMS uuid>, handle, iat, exp: iat+60s, jti, state }`.
4. Ad server callback verifies signature, `aud`, `exp`, `state` equals the cookie, and `jti` not seen before (stored in a small table with expiry). It upserts an **advertiser user** keyed on the 55GMS uuid and issues its usual access + refresh cookies.

Data: advertiser users go in the existing `users` table with `iss = '55gms'`, `sub = <uuid>`, and a new `kind` column (`'staff' | 'advertiser'`). Staff routes require `kind = 'staff'`; advertiser routes require `kind = 'advertiser'`. One person can be both only by having two rows, which is fine and keeps permissions from leaking across.

The handle is refreshed on every sign-in. The 55GMS uuid is the stable key.

### 2. Organizations and members

Tables:
- `advertiser_orgs` — id, name, website, status (`active | suspended`), balance_cents (a cache of the ledger, see Credits and Stripe), stripe_customer_id, billing_email, created_at.
- `advertiser_members` — org_id, user_id, role (`owner | manager | viewer`), created_at. PK (org_id, user_id).
- `advertiser_invites` — org_id, invited handle, role, token hash, invited_by, expires_at (7 days), accepted_at.

Roles:
- **owner** — everything, including billing (top up, see receipts) and managing members. At least one owner per org must remain.
- **manager** — create and edit campaigns and creatives, see stats and balance; no billing actions, no member changes.
- **viewer** — read-only.

Invites are **single-use links** (my call; 55GMS handles can change and be freed, so matching on handle could add the wrong person to an org holding money). An owner creates an invite with a role and an optional note such as the intended @handle. The link is valid for 7 days, and the first signed-in 55GMS account that opens it and accepts joins, bound by 55GMS uuid. Owners see who accepted and can remove them. No email is sent. A user can belong to several orgs and switches between them in the portal header.

First sign-in with no org and no invite lands on "Create your organization": name, website, and two required checkboxes, "I am 18 or older and authorized to act for this business" and the advertising policy (my call, since 55GMS accounts carry no age). New orgs start `active`, but nothing they create serves until reviewed. The review queue also shows the org itself the first time one of its campaigns comes up, so a reviewer looks at the advertiser as well as the ad.

### 3. Credits and Stripe

- Money is stored as **integer cents** in USD.
- `credit_ledger` — id, org_id, amount_cents (positive for top-up/adjustment credit, negative for spend/adjustment debit), kind (`topup | spend | adjustment | refund`), reference (Stripe Checkout session id, or `campaign_id + hour` for spend), created_by, created_at, note. Unique index on `(kind, reference)` so webhook replays and ingest replays cannot double-apply.
- Balance = `SUM(amount_cents)` per org. A cached `advertiser_orgs.balance_cents` column is updated in the same transaction as each ledger insert (with `SELECT … FOR UPDATE` on the org row) so reads are cheap; the ledger stays the source of truth.
- Top up: owner picks a preset ($25, $50, $100, $250) or a custom amount ($10–$5,000), the server creates a **Stripe Checkout Session** (mode `payment`, `customer` created on first purchase, `metadata.org_id`, `client_reference_id`), and redirects. Credits are added **only from the `checkout.session.completed` webhook** with `payment_status = paid` (and `checkout.session.async_payment_succeeded` for delayed methods), never from the success redirect.
- **Same Stripe account as 55GMS** (decided). Every Checkout Session and Customer the ad server creates carries `metadata.app = "gms-ads"`. The ad server has its own webhook endpoint in that account, subscribed only to the events it needs, and it ignores any event whose object lacks that tag. 55GMS's existing webhook handlers must ignore `app = "gms-ads"` objects in the same way (small change in `55GMS/services/billing.js` and `onev1Coins.js`, checked during the build). Receipts carry the account's 55GMS branding. The Checkout line item reads "55GMS Ads credits". No Stripe Tax in v1.
- Webhook: `POST /stripe/webhook` with `express.raw`, signature checked with `STRIPE_WEBHOOK_SECRET`, mounted before the JSON body parser. Disputes (`charge.dispute.created`) suspend the org and notify admins in the dashboard; they do not auto-debit.
- Receipts: Stripe-hosted receipt emailed to the billing email Checkout collects. The portal lists top-ups with links to Stripe receipts.

### 4. Pricing

- `pricing` setting (admin-editable, in existing settings): CPM in cents per format — `banner`, `video_embedded`, `video_fullscreen`, `video_rewarded`. Defaults are a placeholder to be set by admins before launch.
- A campaign's CPM is **locked when it is submitted for review** (stored on the campaign) so a later price change does not reprice running campaigns. Admins can reprice explicitly.

### 5. Campaigns (advertiser side)

Paid campaigns reuse the `campaigns` table, with new columns:
- `org_id` (NULL for house campaigns),
- `budget_cents` (lifetime) and optional `daily_budget_cents`,
- `cpm_cents` (locked price),
- `spent_cents` (cached, from ledger),
- `review_status` (`draft | in_review | approved | rejected | changes_requested`) and `review_note`.

Advertiser-editable fields: name, formats, click URL, start/end dates, budget, daily budget, which **sites** to run on (include/exclude from the existing domains list — the advertiser sees friendly site names, not raw hostnames if admins prefer), creatives. Weight, impression caps, skip settings, and providers stay admin-only.

A paid campaign serves only when: `review_status = approved`, `status = active`, the org is `active`, the org balance > 0, and the campaign has budget left. Pausing is always allowed without review.

### 6. Spend and selection

- **Converting money to impressions.** When building the manifest, for each paid campaign compute `remaining_cents = min(budget_cents − spent_cents, org_balance_cents_shared)`, then an impression cap `floor(remaining_cents * 1000 / cpm_cents)`, and feed it through the existing remaining-cap mechanism (split across live instances). Daily budget works the same way with today's spend. The edge needs no new concept.
- **Org balance shared by several campaigns**: split the org balance across that org's serving campaigns proportionally to their remaining budget before converting, so the sum of caps cannot exceed the balance.
- **What is billable (my call).** One billable impression is one impression as the edge already counts it: the signed serve id beacon, deduped and bot-filtered by the edge. For video, the existing impression is counted when playback starts, not on completion; rewarded completion is not billed extra. No viewability measurement in v1. The policy page and the portal's help text state this definition, so a dispute can point to it.
- **Charging.** During ingest, in the same transaction that upserts `stats_hourly`, insert one `spend` ledger row per (batch, campaign) for the newly added impressions: `floor((impressions * cpm_cents + carry) / 1000)` cents. Each campaign keeps a sub-cent `spend_carry` remainder, so rounding never overcharges over time. The ledger reference is `batch_id:campaign_id`, so a second edge's batch for the same hour gets its own row, and the existing batch idempotency (`ingest_batches`) plus the unique `(kind, reference)` index make replays safe. The batch-ordering fix from `85ed142` must be kept for the new rows too (lock org rows in a fixed order).
- **Overspend bound.** Edges see a new remaining cap every manifest pull (~1 min) and stop at their share of it, so overspend is bounded by how many impressions an edge serves between its last pull and running out. Spend that would take the balance below zero is still recorded (the impressions were served) and the org simply stops serving; a small negative balance is absorbed on the next top-up. Admins see orgs with negative balance.
- **Google comes first (decided).** On hosts where the Google provider is approved, the edge keeps handing banner slots to AdSense first. Paid and house campaigns only get a slot there when Google leaves it unfilled (`fallback=1`), exactly as today. The edge's Google branch does not change. On every other host, and for video formats Google does not serve, paid campaigns compete as below. Because Google-host inventory is leftover, the portal's impression estimate is labelled an upper bound ("up to N impressions"). It is not a promise of delivery.
- **Share of inventory.** Paid campaigns are given a selection weight derived from their CPM-equivalent remaining budget rate (admin-tunable multiplier), and house campaigns keep their admin weights. An admin setting "**paid share**" (0–100%) decides how much of each slot's weight pool paid campaigns get in total when both kinds are eligible; default 100% (paid first, house fills the rest when no paid campaign is eligible). Exact weighting formula is left to the builder as long as: a paid campaign with budget left is never starved by house campaigns when paid share is 100%, and between paid campaigns serving is roughly proportional to remaining daily (or lifetime, if no daily) budget so budgets pace instead of one campaign draining first.

### 7. Creatives and the upload experience

- Advertiser portal "Creatives" page: drop zone that accepts many images (PNG, JPEG, GIF, WebP) and videos at once. Each file is validated client-side for quick feedback and server-side for real (existing `file-type` + Sharp pipeline; existing Bunny tus flow for video).
- Images: size detected from pixels and matched to a standard ad size; files that match no size are rejected with a list of the accepted sizes. 2x (retina) files are accepted and matched to their 1x slot.
- Live preview of each creative inside a mock 55GMS page at real slot size.
- A campaign shows which sizes it covers and which common sizes are missing ("Add a 728×90 to show on desktop leaderboards").
- Creatives belong to an org library (`creatives.org_id`) and can be attached to several of that org's campaigns through a new `campaign_creatives` join table (my call). For paid campaigns the join replaces `creatives.campaign_id`; house campaigns keep using `campaign_id` as today. Each creative has its own `review_status`, so one approval covers every campaign that uses it.
- **Creatives are immutable** (my call). To change one, upload a new file. It goes to review, and the old one keeps serving until the new one is approved and the advertiser swaps it in. No versioning model is needed.
- **Click URL changes** are stored as `pending_click_url` next to the serving `click_url`. On approval the pending URL is copied over; until then the approved URL keeps serving.
- Advertiser-uploaded creatives cannot use external URLs (uploads only), so what was reviewed is what serves.
- Storage is the existing media store; no new storage for this work.

### 8. Review and filtering

Automated checks on submit (any failure blocks submission with a clear message):
- File type, dimensions, max bytes, animated GIF/WebP length (≤ 15s), video duration within existing limits.
- Click URL: https only, existing `urlGuard` SSRF checks, no redirects to a different registrable domain on a HEAD/GET, not on an admin-maintained **blocked domains** list, and checked against **Google Safe Browsing** (if an API key is configured; skipped otherwise with a flag for the reviewer).
- Campaign: name and click URL not empty, at least one creative per selected format.

Manual review:
- New admin dashboard page **Review queue** listing campaigns and creatives in `in_review`, with the creative preview, click URL (opened in a sandboxed new tab), org name and history, and approve / reject / request changes with a note. Every decision goes in the existing `audit_log`.
- Edits to an approved campaign's click URL or creatives send just the changed parts back to review; the rest of the campaign keeps serving with the previously approved version until the change is approved.
- A published **advertising policy** page (no gambling, crypto, adult, weapons, misleading claims, malware, political ads; ads must be suitable for a young audience). Accepting it is required to create an org.
- Admins can suspend an org, which stops all its campaigns at the next manifest pull.

### 9. Advertiser portal (frontend)

Lives in the same Vite SPA under `/advertise`, with its own shell (separate from the admin `AppShell`) using the same UI kit:
- **Overview** — balance, spend today/7d, impressions, clicks, CTR, campaigns needing attention.
- **Campaigns** — list, create/edit wizard (basics → formats & creatives → sites & schedule → budget → review summary showing "up to" budget / CPM × 1000 impressions and the sites it can run on).
- **Creatives** — library with drop zone and review status.
- **Reports** — reuses stats queries scoped to the org's campaigns; CSV export.
- **Billing** (owners) — balance, top up, ledger history, receipts.
- **Team** (owners) — members, roles, invites.

Admin dashboard gains: Review queue, Advertisers (orgs, balances, suspend, adjust credits), Pricing settings, Blocked domains.

### 10. Security

- Every advertiser API route checks the user is a member of the org in the URL with a sufficient role; all queries filter by `org_id` (no ID-guessing across orgs).
- Existing CSRF, rate limits, and Helmet apply; uploads have per-org rate limits and a per-org storage quota.
- Stripe webhook verifies signature; Checkout amounts are computed on the server.
- The 55GMS handoff uses Ed25519 assertions, 60-second expiry, single-use `jti`, `state` bound to a cookie, and a callback allowlist on the 55GMS side.

## Work in the 55GMS repo

- `GET /ads/authorize` route with consent screen, callback allowlist, and Ed25519 signing (`ADS_SIGNIN_PRIVATE_KEY`, `ADS_ADVERTISER_CALLBACKS`).
- Endpoint to look up a user by handle is already in the accounts service (`getUserByUsername`); the ad server does not call 55GMS for invites — invites store the handle and are matched when that user signs in.

## New configuration (ad server)

`GMS_SIGNIN_URL`, `GMS_SIGNIN_PUBLIC_KEY`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `SAFE_BROWSING_API_KEY` (optional), `ADVERTISER_PORTAL_ENABLED` (feature flag, default off so nothing changes in production until turned on).

## Left to the builder

- Exact selection weighting formula within the rules in section 6.
- Exact table/column names and migration split (additive only; `005_…` onward).
- Portal visual design within the existing Geist-style UI kit.
- Whether to show advertisers raw hostnames or admin-named site groups for site targeting (start with raw hostnames if simpler).
- Default CPM placeholders.

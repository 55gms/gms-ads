# Self-serve advertisers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let outside brands and game devs sign in with a 55GMS account, buy credits through Stripe, upload creatives, and run reviewed fixed-CPM campaigns as a team, alongside the existing house campaigns.

**Architecture:** Everything advertiser-facing lives in gms-ads: new tables (orgs, members, invites, ledger, campaign_creatives), an `/api/advertiser` router scoped by org membership, a Stripe Checkout + webhook service, a paid-serving module that turns money into impression caps and weights for the existing manifest and video snapshot, and a once-a-minute billing sweep that charges served impressions to the ledger. 55GMS gains one signed sign-in handoff route and a webhook filter. The edge module is not changed.

**Tech Stack:** Node 22, Express 4, pg, Stripe Node SDK, `node:crypto` Ed25519, React 19 + React Router 7 + Tailwind 4 (existing UI kit in `web/src/ui`).

**Spec:** `docs/superpowers/specs/2026-12-10-self-serve-advertisers-design.md`

## Global Constraints

- **No automated tests are written or run** (user's standing instruction overrides TDD). Each task is verified with `npm run lint` and, for web tasks, `npm run build`; server tasks also run `node --check` on changed files.
- Commit after every task with a semantic message (`feat:`, `fix:`, `chore:`, `docs:`), in the repo the task changes.
- Migrations are additive only, in `server/db/migrations/005_*.sql` onward. House campaigns, their creatives (`creatives.campaign_id`), and the admin dashboard keep working unchanged.
- The edge module (`edge/`) is not modified. Google keeps first claim on approved hosts.
- Money is integer **cents**, USD. CPM is cents per 1,000 impressions.
- A billable impression is one row's `impressions` in `stats_hourly`, or one `starts` in `video_stats_hourly` with `provider = 'first_party'`.
- Every Stripe object gms-ads creates carries `metadata.app = "gms-ads"` (Checkout Session, Customer, and `payment_intent_data.metadata`). Line item name: `55GMS Ads credits`. No Stripe Tax.
- Top-up presets: $25, $50, $100, $250; custom $10–$5,000.
- Invites are single-use links valid 7 days, bound to the accepting 55GMS uuid.
- Org creation requires both checkboxes: "I am 18 or older and authorized to act for this business" and the advertising policy.
- Advertiser creatives are uploads only (no external URLs), immutable, and serve only when `review_status = 'approved'`.
- Feature flag `ADVERTISER_PORTAL_ENABLED` (default `false`): when false, `/api/advertiser`, `/advertise/auth/*` and `/stripe/webhook` answer 404, and the manifest/video snapshot ignore paid campaigns.
- Advertiser click URLs: absolute `https` only (no `/premium` site paths).

## Review Focus

1. **Two sweeps or a sweep racing an ingest double-charge.** Charging must be idempotent per (campaign, billable total) and serialized by an advisory lock. Owned by Task 8, which pins it with `pg_advisory_xact_lock` and the unique `(kind, reference)` index.
2. **A member of org A reaching org B's data by changing an ID in the URL.** Every advertiser query filters by `org_id` from the membership check, never from the body. Owned by Task 5 (`loadOrg` middleware) and every later advertiser route.
3. **The Stripe success redirect arriving before the webhook.** The balance must not be credited by the redirect; the billing page shows "Payment received, credits appear in a few seconds" and refetches. Owned by Tasks 6 and 15.
4. **An org whose balance runs out while several of its campaigns serve.** The sum of their impression caps must not exceed the balance. Owned by Task 7 (`paidServingState` splits the balance across that org's campaigns).
5. **Replayed or stale 55GMS sign-in assertions, or a callback to a foreign host.** Owned by Tasks 3 (allowlist, consent POST token) and 4 (`jti` single use, 60 s expiry, `state` cookie).

---

## File structure

gms-ads, new:
- `server/db/migrations/005_self_serve.sql` — all new schema.
- `server/auth/gms.js` — 55GMS handoff: begin (state cookie, redirect URL) and complete (verify Ed25519 assertion).
- `server/auth/advertiserRoutes.js` — `/advertise/auth/login`, `/advertise/auth/callback`.
- `server/middleware/advertiser.js` — `requireAdvertiser`, `loadOrg(minRole)`, `requirePortal`.
- `server/services/ledger.js` — `applyLedger`, `orgBalance`.
- `server/services/stripe.js` — client, `createTopUpSession`, `handleStripeWebhook`.
- `server/services/paid.js` — pricing settings, `paidServingState`, `weightsFor`.
- `server/services/billing.js` — `runBillingSweep`, `startBillingSweep`.
- `server/services/review/checks.js` — automated creative and click URL checks.
- `server/routes/advertiser/index.js`, `orgs.js`, `team.js`, `billing.js`, `creatives.js`, `campaigns.js`, `stats.js`.
- `server/routes/admin/advertisers.js`, `server/routes/admin/review.js`.
- `server/routes/stripe.js` — raw-body webhook route.
- `web/src/advertise/` — the portal: `router.jsx` (route objects merged into the main router), `Shell.jsx`, `session.js`, `pages/*.jsx`.
- `web/src/pages/Review.jsx`, `web/src/pages/Advertisers.jsx` — admin pages.
- `web/public/advertising-policy.html` — static policy page (or `web/src/advertise/pages/Policy.jsx`, builder's choice).

gms-ads, modified: `server/config.js`, `server/app.js`, `server/routes/admin/index.js`, `server/auth/routes.js` (staff upsert sets `kind`), `server/services/manifest.js`, `server/services/video/sessions.js`, `server/services/ingest.js` (kick the sweep), `server/index.js` (start sweep), `server/services/creatives.js`, `server/services/video/assets.js`, `web/src/router.jsx`, `web/src/layout/AppShell.jsx`, `web/src/pages/Settings.jsx`, `.env.example`, `README.md`, `package.json`.

55GMS, new: `routes/adsSignin.js`, `utils/adsAssertion.js`. Modified: `index.js`, `services/billing.js`, `EXAMPLE.env`.

---

### Task 1: Schema

**Files:**
- Create: `server/db/migrations/005_self_serve.sql`

**Interfaces:**
- Produces (tables/columns every later task uses):
  - `users.kind text NOT NULL DEFAULT 'staff' CHECK (kind IN ('staff','advertiser'))`; `users.handle text`.
  - `advertiser_orgs(id uuid pk, name text, website text, status text CHECK IN ('active','suspended') DEFAULT 'active', balance_cents bigint NOT NULL DEFAULT 0, stripe_customer_id text UNIQUE, billing_email text, reviewed_at timestamptz, suspended_reason text, created_by uuid → users, created_at)`.
  - `advertiser_members(org_id → orgs ON DELETE CASCADE, user_id → users ON DELETE CASCADE, role CHECK IN ('owner','manager','viewer'), created_at, PK(org_id,user_id))`, index on `user_id`.
  - `advertiser_invites(id uuid pk, org_id, role, note text, token_hash text UNIQUE, invited_by, expires_at, accepted_by uuid, accepted_at, revoked_at, created_at)`.
  - `credit_ledger(id bigserial pk, org_id → orgs, campaign_id uuid NULL, amount_cents bigint NOT NULL, kind CHECK IN ('topup','spend','adjustment','refund'), reference text NOT NULL, note text, created_by uuid NULL, created_at, UNIQUE(kind, reference))`, indexes `(org_id, created_at DESC)` and `(campaign_id, created_at) WHERE kind='spend'`.
  - `campaigns` add: `org_id uuid NULL → advertiser_orgs`, `budget_cents bigint`, `daily_budget_cents bigint`, `cpm_cents integer`, `spent_cents bigint NOT NULL DEFAULT 0`, `billed_impressions bigint NOT NULL DEFAULT 0`, `spend_carry integer NOT NULL DEFAULT 0` (thousandths of a cent, 0–999), `review_status text NOT NULL DEFAULT 'approved' CHECK IN ('draft','in_review','approved','rejected','changes_requested')`, `review_note text`, `pending_click_url text`, `submitted_at timestamptz`. CHECK `budget_cents IS NULL OR budget_cents > 0` (drafts may have no budget yet; submit enforces one). Index `campaigns (org_id)`.
    (House campaigns default to `review_status = 'approved'`; advertiser inserts set `'draft'` explicitly.)
  - `creatives` add: `org_id uuid NULL → advertiser_orgs ON DELETE CASCADE`, `review_status text NOT NULL DEFAULT 'approved'` (same CHECK set minus `draft`), `review_note text`. Index `(org_id) WHERE org_id IS NOT NULL`.
  - `campaign_creatives(campaign_id → campaigns ON DELETE CASCADE, creative_id → creatives ON DELETE CASCADE, PK(campaign_id, creative_id))`, index on `creative_id`.
  - `blocked_click_domains(hostname text pk, note text, created_by, created_at)`.
  - `gms_assertions(jti text pk, expires_at timestamptz)` for single-use sign-in.
  - `app_settings(key text pk, value jsonb, updated_at)` seeded with `('pricing', '{"banner":200,"video_embedded":600,"video_fullscreen":800,"video_rewarded":1000,"paidShare":100}')` (placeholder CPMs; admins set real ones).

- [ ] **Step 1:** Write the migration with the tables, columns, checks, and indexes above.
- [ ] **Step 2:** Verify: `npm run migrate` against the dev database (`DATABASE_URL` from `.env`) prints the migration as applied and a second run applies nothing.
- [ ] **Step 3:** Commit: `feat(db): schema for advertiser orgs, credits ledger, review, and paid campaigns`

---

### Task 2: Config, dependency, and feature flag

**Files:**
- Modify: `server/config.js`, `package.json`, `.env.example`
- Create: `server/middleware/advertiser.js` (only `requirePortal` in this task)

**Interfaces:**
- Produces: `config.advertiser = { enabled: boolean, gmsSigninUrl: string, gmsPublicKey: KeyObject|null, stripeSecretKey: string, stripeWebhookSecret: string, safeBrowsingKey: string }` from `ADVERTISER_PORTAL_ENABLED === 'true'`, `GMS_SIGNIN_URL`, `GMS_SIGNIN_PUBLIC_KEY` (PEM, `\n` escapes allowed, parsed with `crypto.createPublicKey`), `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `SAFE_BROWSING_API_KEY`.
- Produces: `requirePortal(req, res, next)` → 404 `HttpError(404,'not_found')` when `!config.advertiser.enabled`.

- [ ] **Step 1:** `npm install stripe` (runtime dependency).
- [ ] **Step 2:** Add the config block and document every variable in `.env.example` with one-line comments.
- [ ] **Step 3:** Verify: `npm run lint` passes; `node -e "import('./server/config.js').then(m=>console.log(m.config.advertiser.enabled))"` prints `false`.
- [ ] **Step 4:** Commit: `chore(config): advertiser portal flag, Stripe and 55GMS sign-in settings`

---

### Task 3: 55GMS — "Sign in to 55GMS Ads" route and webhook filter (55GMS repo)

**Files (in `/Users/jiayang/Documents/Github/55GMS`):**
- Create: `utils/adsAssertion.js`, `routes/adsSignin.js`
- Modify: `index.js` (mount router), `services/billing.js` (ignore gms-ads events), `EXAMPLE.env`

**Interfaces:**
- Produces: `signAdsAssertion({ uuid, handle, state, now? }) → string` in `utils/adsAssertion.js`: payload `{ iss:'55gms', aud:'gms-ads', sub:uuid, handle, state, iat, exp: iat+60, jti: randomUUID() }` (seconds), token = `base64url(JSON) + '.' + base64url(crypto.sign(null, Buffer.from(payloadPart), privateKey))`, key from `ADS_SIGNIN_PRIVATE_KEY` (PKCS8 PEM, `\n` escapes allowed).
- Produces: routes
  - `GET /ads/authorize?state&return` — `return` must exactly equal one entry of `ADS_ADVERTISER_CALLBACKS` (comma-separated absolute URLs), else 400 page. `state` must match `/^[A-Za-z0-9_-]{16,128}$/`. No session (`readSession(req)` null) → 302 to `/login?next=<this path+query>`. Signed in → HTML consent page: "Sign in to 55GMS Ads as @handle?", Continue (POST form) and Cancel (link to `return?error=access_denied&state=…`). The form carries `state`, `return`, and a `confirm` token = HMAC-SHA256(`ADMIN_TOKEN_SECRET`, `uuid|state|return|expMinute`) valid 5 minutes. Response headers: `X-Frame-Options: DENY`, `Cache-Control: no-store`.
  - `POST /ads/authorize` (urlencoded) — re-checks session, allowlist, state, and the `confirm` token, then 302 to `return?code=<assertion>&state=<state>`.
  - Accounts still choosing a handle (`handlePending`) get redirected to `/choose-handle?next=…` first.
- Modify `handleWebhook` in `services/billing.js`: right after `constructEvent`, `if (event.data.object?.metadata?.app === 'gms-ads') return;` (Checkout Sessions, PaymentIntents and Charges all carry it).

- [ ] **Step 1:** Write `utils/adsAssertion.js` with `signAdsAssertion`.
- [ ] **Step 2:** Write `routes/adsSignin.js` (`createAdsSigninRouter()`), and mount it in `index.js` next to the other page routes, only when `ADS_SIGNIN_PRIVATE_KEY` is set.
- [ ] **Step 3:** Add the webhook early-return and document `ADS_SIGNIN_PRIVATE_KEY`, `ADS_ADVERTISER_CALLBACKS` in `EXAMPLE.env` with the keygen command: `openssl genpkey -algorithm ed25519 -out ads-signin.pem && openssl pkey -in ads-signin.pem -pubout`.
- [ ] **Step 4:** Verify: the repo's linter (`npx eslint routes/adsSignin.js utils/adsAssertion.js services/billing.js` if configured, else `node --check` on each).
- [ ] **Step 5:** Commit in the 55GMS repo: `feat(ads): sign in to 55GMS Ads with a signed one-minute handoff`

---

### Task 4: gms-ads — 55GMS sign-in and staff/advertiser separation

**Files:**
- Create: `server/auth/gms.js`, `server/auth/advertiserRoutes.js`
- Modify: `server/middleware/advertiser.js`, `server/middleware/auth.js` (load `kind`, `handle`), `server/routes/admin/index.js`, `server/auth/routes.js`, `server/app.js`, `server/routes/admin/settings.js` (members list filters `kind='staff'`)

**Interfaces:**
- Consumes: Task 2 `config.advertiser`, Task 3 token format.
- Produces:
  - `beginGmsLogin(res, returnTo: string) → URL` — random 32-byte base64url `state`, sealed into a new cookie `COOKIES.gmsAttempt` (`ads_gms_attempt`, 10 min, HTTP-only, Lax) together with `returnTo`, using the existing `seal`/`unseal` from `server/auth/cookies.js`; URL = `${gmsSigninUrl}?state=…&return=${publicBaseUrl}/advertise/auth/callback`.
  - `completeGmsLogin(req, res) → { claims: { sub, handle }, returnTo }` — clears the cookie; throws `HttpError(400,'signin', …)` unless: cookie present, `req.query.state === cookie.state`, signature valid under `config.advertiser.gmsPublicKey`, `aud==='gms-ads'`, `iss==='55gms'`, `exp > now`, `iat <= now+30`, `state` claim equals cookie state, and `INSERT INTO gms_assertions (jti, expires_at) … ON CONFLICT DO NOTHING` inserted a row.
  - `upsertAdvertiser({ sub, handle }) → user` — `users` row with `iss='55gms'`, `sub`, `kind='advertiser'`, `status='active'`, `role='viewer'`, `name='@'+handle`, `handle`; updates `handle`, `name`, `last_login_at` on conflict.
  - `requireAdvertiser` — after `requireUser`; 403 unless `req.user.kind === 'advertiser'`.
  - `requireStaff` — exported from `server/middleware/auth.js`; 403 `'forbidden'` unless `kind === 'staff'`. Added to `adminRouter` right after `requireUser` (so `/api/admin/me` also rejects advertisers).
  - Routes (mounted at `/advertise/auth` with `cookies`, `authLimiter`, `requirePortal`): `GET /login?returnTo` → redirect; `GET /callback` → on success `startSession` and redirect to `safeReturnPath(returnTo, '/advertise')`; on `error=access_denied` or a thrown exposed error, redirect to `/advertise/login?error=<message>`.
- Staff upsert in `server/auth/routes.js` passes `kind='staff'` explicitly (default already covers it).
- `requireUser` SELECT adds `kind, handle`.
- Prune expired `gms_assertions` in the same place `pruneRefreshTokens` runs.

- [ ] **Step 1:** Implement `server/auth/gms.js` and `upsertAdvertiser` (in `advertiserRoutes.js`).
- [ ] **Step 2:** Add `requireStaff`, wire it into `adminRouter`, filter staff members list by `kind='staff'`.
- [ ] **Step 3:** Mount `/advertise/auth` in `server/app.js` after `cookies` and before the SPA fallback; add `/advertise/auth` to the `notFound` prefixes.
- [ ] **Step 4:** Verify: `npm run lint`; `node --check` on the new files.
- [ ] **Step 5:** Commit: `feat(auth): sign in advertisers with their 55GMS account`

---

### Task 5: Advertiser API foundation — orgs, members, invites

**Files:**
- Create: `server/routes/advertiser/index.js`, `orgs.js`, `team.js`
- Modify: `server/middleware/advertiser.js`, `server/app.js`

**Interfaces:**
- Consumes: Task 4 `requireAdvertiser`.
- Produces:
  - `loadOrg(minRole: 'viewer'|'manager'|'owner')` middleware for `/orgs/:orgId/*`: 404 unless `:orgId` is a uuid and `advertiser_members` has `(orgId, req.user.id)`; 403 if the member's role ranks below `minRole` (owner > manager > viewer). Sets `req.org = { id, name, status, balance_cents, … }` and `req.member = { role }`. Write methods additionally require `minRole` ≥ `manager` unless the route says otherwise.
  - `advertiserRouter` at `/api/advertiser`: `requirePortal, adminLimiter, cookies already applied, requireUser, requireAdvertiser, csrf, express.json({ limit: '1mb' })`.
  - `GET /me` → `{ user: { id, handle }, orgs: [{ id, name, role, status, balance_cents }], invites: [] , config: { pricing, topUp: { presets:[2500,5000,10000,25000], min:1000, max:500000 }, maxUploadBytes, video } }` and sets the CSRF cookie like `/api/admin/me`.
  - `POST /orgs` body `{ name (1–80), website (https URL), acceptAge: true, acceptPolicy: true }` → creates org + owner member in one `tx`; 400 field errors when either checkbox is not `true`. Audit `org.created`.
  - `PATCH /orgs/:orgId` (owner) `{ name?, website? }`.
  - Team (`team.js`): `GET /orgs/:orgId/members` (viewer); `PATCH /orgs/:orgId/members/:userId` `{ role }` (owner; cannot leave zero owners — same check pattern as staff settings); `DELETE /orgs/:orgId/members/:userId` (owner, or self-leave by any role; last owner cannot leave); `GET/POST /orgs/:orgId/invites` (owner) — POST `{ role, note? }` returns `{ invite, url: `${publicBaseUrl}/advertise/invite/<token>` }` once, stores only `sha256(token)`; `DELETE /orgs/:orgId/invites/:id` (owner) revokes; `GET /invites/:token` (any advertiser) → `{ orgName, role, expiresAt }` or 404 when unknown/expired/used/revoked; `POST /invites/:token/accept` → in one `tx` with `FOR UPDATE` on the invite: marks accepted, inserts member (`ON CONFLICT DO NOTHING`; if already a member keep the higher role), returns `{ orgId }`.
- Mount in `server/app.js` after `cookies`: `app.use('/api/advertiser', advertiserRouter)`.

- [ ] **Step 1:** Implement `loadOrg` and the router skeleton with `/me`.
- [ ] **Step 2:** Implement org create/update and team routes.
- [ ] **Step 3:** Verify: `npm run lint`.
- [ ] **Step 4:** Commit: `feat(api): advertiser orgs, roles, and invite links`

---

### Task 6: Credits ledger and Stripe top-ups

**Files:**
- Create: `server/services/ledger.js`, `server/services/stripe.js`, `server/routes/stripe.js`, `server/routes/advertiser/billing.js`
- Modify: `server/app.js` (mount webhook with `express.raw({ type: 'application/json' })` **before** any JSON parser), `server/routes/advertiser/index.js`

**Interfaces:**
- Produces:
  - `applyLedger(db, { orgId, amountCents, kind, reference, campaignId = null, userId = null, note = null }) → { applied: boolean, balanceCents: number }` — `db` is a client inside `tx`; locks `advertiser_orgs` row `FOR UPDATE`; `INSERT … ON CONFLICT (kind, reference) DO NOTHING RETURNING id`; when inserted, `UPDATE advertiser_orgs SET balance_cents = balance_cents + amountCents`. Callers must lock orgs in ascending id order when touching several.
  - `createTopUpSession({ org, amountCents, user }) → { url }` — validates amount (preset or 1000–500000, integer); creates the Stripe Customer on first purchase (`metadata { app:'gms-ads', org_id }`, saved to `stripe_customer_id`); `checkout.sessions.create({ mode:'payment', customer, client_reference_id: org.id, line_items:[{ quantity:1, price_data:{ currency:'usd', unit_amount: amountCents, product_data:{ name:'55GMS Ads credits' } } }], metadata:{ app:'gms-ads', org_id, user_id }, payment_intent_data:{ metadata:{ app:'gms-ads', org_id } }, success_url: `${publicBaseUrl}/advertise/billing?topup=success`, cancel_url: `${publicBaseUrl}/advertise/billing?topup=cancelled`, customer_update:{ name:'auto' }, billing_address_collection:'auto' })`. Stripe idempotency key: `topup:${org.id}:${user.id}:${amountCents}:${minute}`.
  - `handleStripeWebhook(rawBody, signature) → void` — `constructEvent` with `STRIPE_WEBHOOK_SECRET` (bad signature → throws `HttpError(400)`); returns early unless `event.data.object.metadata?.app === 'gms-ads'` (for `charge.*`/`charge.dispute.*` retrieve the charge and read its metadata). Handles:
    - `checkout.session.completed` with `payment_status === 'paid'`, and `checkout.session.async_payment_succeeded` → `applyLedger(topup, +amount_total, reference: session.id)`; store `customer_details.email` as `billing_email` if empty.
    - `charge.refunded` → `applyLedger(refund, −(amount_refunded), reference: `${charge.id}:${amount_refunded}`)` (my call: a refund issued by hand in Stripe takes the credits back automatically).
    - `charge.dispute.created` → org `status='suspended'`, `suspended_reason='Payment disputed'`; audit `org.suspended`.
  - `POST /stripe/webhook` → 200 `{ received: true }`; 400 on signature error; 500 on anything else so Stripe retries. Behind `requirePortal`.
  - Advertiser billing routes: `GET /orgs/:orgId/billing` (viewer) → `{ balanceCents, ledger: [...latest 200, campaign name joined], hasStripeCustomer }`; `POST /orgs/:orgId/billing/topup` (owner) `{ amountCents }` → `{ url }`; `GET /orgs/:orgId/billing/receipts` (owner) → list Checkout Sessions' charges' `receipt_url` for this customer (Stripe `charges.list({ customer, limit: 50 })`).

- [ ] **Step 1:** Implement `ledger.js`.
- [ ] **Step 2:** Implement `stripe.js` and the webhook route; mount it in `app.js` before `cookies` and before any JSON body parser.
- [ ] **Step 3:** Implement the billing routes.
- [ ] **Step 4:** Verify: `npm run lint`; `node --check` on the new files.
- [ ] **Step 5:** Document in `README.md`: create a webhook endpoint `https://ads.lsjc.dev/stripe/webhook` in the 55GMS Stripe account for `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `charge.refunded`, `charge.dispute.created`.
- [ ] **Step 6:** Commit: `feat(billing): credit ledger and Stripe Checkout top-ups`

---

### Task 7: Pricing and paid serving in the manifest and video snapshot

**Files:**
- Create: `server/services/paid.js`
- Modify: `server/services/manifest.js`, `server/services/video/sessions.js`

**Interfaces:**
- Produces:
  - `getPricing() → { banner, video_embedded, video_fullscreen, video_rewarded, paidShare }` (cents per mille, paidShare 0–100), cached 30 s, from `app_settings`; `setPricing(next)` validates integers 1–100000 and paidShare 0–100, clears cache.
  - `paidServingState() → Map<campaignId, { impressionsLeft: number, cents: number }>` — only campaigns with `org_id IS NOT NULL`, `status='active'`, `review_status='approved'`, schedule not ended, org `status='active'` and `balance_cents > 0`, `spent_cents < budget_cents`. Algorithm:
    ```
    for each org: avail = balance_cents
      rem_i  = budget_cents − spent_cents
      dRem_i = daily_budget_cents == null ? Infinity : daily_budget_cents − spentToday_i   // spentToday from credit_ledger kind='spend' since UTC midnight
      share_i = avail * rem_i / Σrem
      cents_i = max(0, min(rem_i, dRem_i, share_i))
      impressionsLeft_i = floor(cents_i * 1000 / cpm_cents_i)
    ```
    Campaigns with `impressionsLeft = 0` are omitted.
  - `weightsFor({ house: [{id, weight}], paid: [{id, cents}] }, paidShare) → Map<id, number>` — paid raw weight = `cents` (remaining spendable today, so budgets pace); if no paid → house weights unchanged; if `paidShare === 100` → house weights × 1e-6 (house only wins when no paid campaign is eligible for that request); if `paidShare === 0` → paid omitted; otherwise scale paid so Σpaid = Σhouse × paidShare / (100 − paidShare).
- Manifest (`buildManifest`):
  - When `config.advertiser.enabled` is false, add `AND org_id IS NULL` to the campaigns query (today's behavior exactly).
  - Otherwise campaigns = house campaigns (as today) ∪ paid campaigns present in `paidServingState()`.
  - Paid creatives come from `campaign_creatives` joined to `creatives` with `review_status='approved' AND status='active' AND kind='image'`; house creatives keep `cr.campaign_id`.
  - Paid campaign `budget.total = floor(impressionsLeft / instances)`, `budget.daily = null`; `weight` from `weightsFor`; `clickUrl` is the approved `click_url` (never `pending_click_url`).
- Video snapshot (`loadCandidates` in `sessions.js`): same inclusion and creative rules (video creatives via `campaign_creatives`, asset `ready`); paid campaigns get `caps = { total: impressionsLeft, daily: null, usedTotal: 0, usedToday: 0 }` so the existing `remainingFor` + `startedSince` keep them within budget between reloads; weights from `weightsFor`.

- [ ] **Step 1:** Implement `paid.js`.
- [ ] **Step 2:** Update `buildManifest`.
- [ ] **Step 3:** Update the video snapshot.
- [ ] **Step 4:** Verify: `npm run lint`; with the flag off, `node -e` importing `buildManifest` against the dev DB returns the same campaign list as `git stash`ed code (compare `version` hashes).
- [ ] **Step 5:** Commit: `feat(serving): paid campaigns share inventory by remaining budget at fixed CPM`

---

### Task 8: Billing sweep (charging served impressions)

**Files:**
- Create: `server/services/billing.js`
- Modify: `server/index.js` (start/stop alongside the video poller), `server/services/ingest.js` (call `kickBillingSweep()` after an accepted, non-replayed batch commits)

**Interfaces:**
- Consumes: Task 6 `applyLedger`.
- Produces:
  - `runBillingSweep() → { campaigns: number, cents: number }` — in one `tx`: `pg_advisory_xact_lock(5519010)`; billable totals per paid campaign = `Σ stats_hourly.impressions + Σ video_stats_hourly.starts WHERE provider='first_party'`; for each campaign with `billable > billed_impressions`, ordered by `(org_id, id)`: lock campaign `FOR UPDATE`; `delta = billable − billed_impressions`; `units = delta * cpm_cents + spend_carry`; `cents = floor(units / 1000)`; `carry = units % 1000`; `applyLedger(spend, −cents, reference: `${campaign.id}:${billable}`, campaignId)` (skip the ledger row when `cents = 0` but still advance counters); update `billed_impressions = billable, spend_carry = carry, spent_cents += cents`.
    Spend may take a balance below zero (impressions were served). When a campaign reaches `spent_cents >= budget_cents`, set `status='ended'`.
  - `startBillingSweep(intervalMs = 60_000)`, `stopBillingSweep()`, `kickBillingSweep()` (debounced 5 s, never overlapping).
  - Only runs when `config.advertiser.enabled`.

- [ ] **Step 1:** Implement the sweep.
- [ ] **Step 2:** Wire start/stop and the ingest kick.
- [ ] **Step 3:** Verify: `npm run lint`; run `node -e "import('./server/services/billing.js').then(m=>m.runBillingSweep()).then(console.log)"` twice against the dev DB with the flag on; the second run reports `cents: 0`.
- [ ] **Step 4:** Commit: `feat(billing): charge served impressions to the credit ledger every minute`

---

### Task 9: Automated checks

**Files:**
- Create: `server/services/review/checks.js`

**Interfaces:**
- Produces:
  - `checkClickUrl(url: string) → Promise<{ ok: true, finalUrl, flags: string[] } | { ok: false, message }>` — `https:` only; `safeFetch(url, { maxBytes: 5 * 1024 * 1024 })` (a too-large body still counts as reachable: catch the size error and accept the last hop); final host must equal the original host or be a sub/parent domain of it after stripping `www.` (my call instead of a public-suffix list); neither host may match `blocked_click_domains` (exact or subdomain); if `SAFE_BROWSING_API_KEY` is set, POST `https://safebrowsing.googleapis.com/v4/threatMatches:find?key=…` with threat types `MALWARE, SOCIAL_ENGINEERING, UNWANTED_SOFTWARE, POTENTIALLY_HARMFUL_APPLICATION` for both URLs → any match fails; if unset or the call errors, add flag `safe_browsing_unchecked`.
  - `checkCampaignForSubmit(campaign, creatives) → string[]` (problems): name and click URL present, `budget_cents ≥ 1000`, `daily_budget_cents` null or ≥ 100 and ≤ budget, at least one approved-or-in-review creative per selected format (`banner` → an image; any `video_*` → a video whose placements include it), end date in the future if set.
  - Image limits reuse `processUpload` (type, size); add animated GIF/WebP duration ≤ 15 s via `sharp(buffer, { animated:true }).metadata()` `delay` sum, exported as `checkAnimation(buffer) → string|null`.

- [ ] **Step 1:** Implement `checks.js`.
- [ ] **Step 2:** Verify: `npm run lint`; `node -e` calling `checkClickUrl('https://example.com')` prints `ok: true`.
- [ ] **Step 3:** Commit: `feat(review): automated click URL, blocklist, Safe Browsing, and campaign checks`

---

### Task 10: Advertiser creatives and campaigns API

**Files:**
- Create: `server/routes/advertiser/creatives.js`, `server/routes/advertiser/campaigns.js`
- Modify: `server/services/creatives.js`, `server/services/video/assets.js`, `server/routes/admin/videos.js` (use the extracted function), `server/routes/advertiser/index.js`

**Interfaces:**
- Consumes: Tasks 5, 7 (`getPricing`), 9.
- Produces:
  - `createFromUploadAuto({ buffer, orgId, userId, altText }) → { creative }` in `services/creatives.js` — `inspectImage(buffer)`; match an `ad_sizes` row where `(w,h)` equals the image or equals half of it (2x file → `processUpload(..., { resize: true })` down to 1x); no match → `ImageError('This image is W×H. Accepted sizes: …', 'unknown_size')` listing standard sizes; `checkAnimation`; inserts with `org_id`, `campaign_id NULL`, `review_status='in_review'`.
  - `createVideoUpload({ title, fileSize, fileType, placements, campaignId = null, orgId = null, userId }) → { creative, upload }` extracted from the `POST /` handler in `routes/admin/videos.js` (admin route keeps identical behavior); advertiser videos get `org_id` and `review_status='in_review'`.
  - Advertiser creatives routes (`/orgs/:orgId/creatives`): `GET` (viewer) list with `review_status`, `review_note`, preview URL, size or video info, and the campaigns using each; `POST /upload` (manager; multer single `file`, `uploadLimiter`, per-org quota 200 active creatives) → `createFromUploadAuto`; `POST /videos` (manager) → `createVideoUpload` + ticket, and `POST /videos/:id/complete` mirroring the admin "upload finished" step scoped by `org_id`; `PATCH /:id` (manager) `{ altText }` only; `DELETE /:id` (manager) archives (`status='archived'`) and removes it from `campaign_creatives`.
  - Advertiser campaigns routes (`/orgs/:orgId/campaigns`):
    - `GET` (viewer) list with spend, budget, review state, impressions/clicks totals; `GET /:id` detail incl. attached creative ids, site targeting, `pending_click_url`.
    - `POST` (manager) `{ name, clickUrl, formats, startsAt?, endsAt?, budgetCents, dailyBudgetCents?, targetingMode, domainIds, creativeIds }` → inserts with `org_id`, `review_status='draft'`, `status='paused'`, `weight=50`; creativeIds must belong to the org.
    - `PATCH /:id` (manager): while `draft|rejected|changes_requested` any field; while `in_review` → 409; while `approved`: name, dates, budgets, targeting, and status `active|paused` apply directly; `clickUrl` change → `pending_click_url` + campaign stays approved; adding creatives attaches them (they serve once approved). `budgetCents` may not go below `spent_cents`.
    - `POST /:id/submit` (manager) → runs `checkCampaignForSubmit` and `checkClickUrl` (on `pending_click_url` if set for approved campaigns, else `click_url`); on success sets `review_status='in_review'` (for a never-approved campaign), `submitted_at=now()`, and locks `cpm_cents` = max CPM over the selected formats from `getPricing()`; returns `{ problems }` with 422 on failure.
    - `POST /:id/pause` / `/resume` (manager) toggle `status`; resume requires `review_status='approved'`.
    - `GET /estimate?formats=…&budgetCents=…` → `{ cpmCents, maxImpressions: floor(budget*1000/cpm) }`.
  - Advertiser-visible sites: `GET /sites` → enabled `domains` rows (`id, hostname`).

- [ ] **Step 1:** Extract `createVideoUpload` and add `createFromUploadAuto`.
- [ ] **Step 2:** Implement creatives routes.
- [ ] **Step 3:** Implement campaigns routes.
- [ ] **Step 4:** Verify: `npm run lint`.
- [ ] **Step 5:** Commit: `feat(api): advertiser creatives with size detection and reviewed campaigns`

---

### Task 11: Admin review queue, advertisers, pricing, blocked domains (API)

**Files:**
- Create: `server/routes/admin/review.js`, `server/routes/admin/advertisers.js`
- Modify: `server/routes/admin/index.js`, `server/routes/admin/settings.js` (pricing + blocked domains), `server/routes/admin/campaigns.js` (list excludes `org_id IS NOT NULL` unless `?include=paid`)

**Interfaces:**
- Produces:
  - `GET /api/admin/review` → `{ campaigns: [...in_review or with pending_click_url, org {id,name,website,reviewed_at, created_at, member handles}], creatives: [...in_review with preview], orgsNew: [...orgs with reviewed_at NULL that have something in review] }`.
  - `POST /api/admin/review/campaigns/:id` `{ decision: 'approve'|'reject'|'changes', note? }` — approve: `review_status='approved'`, copy `pending_click_url` → `click_url` and clear it; reject/changes require a note; when a pending URL is rejected, clear only the pending URL and keep the campaign approved. Sets the org's `reviewed_at` on first approval. Audit `review.campaign`.
  - `POST /api/admin/review/creatives/:id` same decisions → creative `review_status`.
  - Advertisers: `GET /api/admin/advertisers` (orgs with balance, spend 30d, members, status); `GET /:id` (ledger, campaigns); `POST /:id/suspend` `{ reason }` / `POST /:id/reinstate`; `POST /:id/adjust` `{ amountCents (±, non-zero, |x| ≤ 10,000,000), note (required) }` → `applyLedger(adjustment, reference: `adj:${uuid}`)`. Owner/admin only (`writersOnly` already applies).
  - Settings: `GET/PUT /api/admin/settings/pricing` via `getPricing`/`setPricing`; `GET/POST/DELETE /api/admin/settings/blocked-click-domains` (hostname validated with `cleanHostname`).
  - Every decision calls `invalidateVideoCache()` so video serving sees it at once.

- [ ] **Step 1:** Implement review and advertisers routers and mount them in `adminRouter`.
- [ ] **Step 2:** Add pricing and blocked-domains settings routes; hide paid campaigns from the house campaigns list by default.
- [ ] **Step 3:** Verify: `npm run lint`.
- [ ] **Step 4:** Commit: `feat(admin): review queue, advertiser accounts, pricing, and blocked click domains`

---

### Task 12: Advertiser reports API

**Files:**
- Create: `server/routes/advertiser/stats.js`

**Interfaces:**
- Produces: `GET /orgs/:orgId/stats?from&to&granularity=hour|day&campaignId?` (viewer) → `{ totals: { impressions, clicks, ctr, spendCents }, series: [{ t, impressions, clicks, spendCents }], byCampaign: [...], bySite: [...] }`, reusing the range parsing and query shapes in `server/routes/admin/stats.js` (factor a shared helper if it avoids duplication), always constrained by `campaign_id IN (SELECT id FROM campaigns WHERE org_id = $org)`. Spend series comes from `credit_ledger` `kind='spend'` bucketed by `created_at`. `GET /orgs/:orgId/stats.csv` with the same filters.

- [ ] **Step 1:** Implement the stats routes.
- [ ] **Step 2:** Verify: `npm run lint`.
- [ ] **Step 3:** Commit: `feat(api): advertiser reports and CSV export`

---

### Task 13: Portal shell, sign-in, onboarding, invites (web)

**Files:**
- Create: `web/src/advertise/routes.jsx`, `web/src/advertise/Shell.jsx`, `web/src/advertise/session.js`, `web/src/advertise/pages/SignIn.jsx`, `pages/Onboarding.jsx`, `pages/Invite.jsx`, policy page
- Modify: `web/src/router.jsx`, `web/src/lib/api.js` (401 redirect targets `/advertise/login` when the path starts with `/advertise`)

**Interfaces:**
- Produces:
  - `advertiseRoutes` (array merged into `createBrowserRouter`): `/advertise/login`, `/advertise/invite/:token`, `/advertise/policy`, and `id: 'advertise'` root `/advertise` with loader `get('/api/advertiser/me')` (401 → `/advertise/login?returnTo=…`); children `index` (Overview), `campaigns`, `campaigns/new`, `campaigns/:id`, `creatives`, `reports`, `billing`, `team`, `settings`.
  - `useAdvertiser()` → `{ user, orgs, config }`; `useOrg()` → the current org from `?org=` or `localStorage['ads-org']`, falling back to the first org; `orgApi(path)` → `/api/advertiser/orgs/${orgId}${path}`.
  - Shell: same visual language as `AppShell` (header, org switcher, nav, balance pill linking to Billing, sign out via `POST /auth/logout` then `/advertise/login`). With no orgs → Onboarding (name, website, two required checkboxes linking `/advertise/policy`). Pending invites are not listed (links only).
  - SignIn: "Sign in with 55GMS" button → `/advertise/auth/login?returnTo=…`; shows `?error=`.
  - Invite page: shows org and role from `GET /invites/:token`, Accept → `POST …/accept` → `/advertise?org=<id>`; signed-out visitors go through sign-in and come back.
  - Policy page text: the categories from spec §8 (no gambling, crypto, adult, weapons, misleading claims, malware, political ads; suitable for a young audience) plus the billable impression definition from spec §6.

- [ ] **Step 1:** Session helpers, routes, shell, sign-in, onboarding, invite, policy.
- [ ] **Step 2:** Verify: `npm run lint && npm run build`.
- [ ] **Step 3:** Commit: `feat(web): advertiser portal shell, 55GMS sign-in, onboarding, and invites`

---

### Task 14: Campaigns wizard and creatives library (web)

**Files:**
- Create: `web/src/advertise/pages/Campaigns.jsx`, `CampaignWizard.jsx`, `Creatives.jsx`, `web/src/advertise/components/DropZone.jsx`, `SlotPreview.jsx`

**Interfaces:**
- Consumes: Task 10 endpoints; existing `web/src/lib/tus.js` for video uploads.
- Produces:
  - DropZone: multiple files, client pre-checks (type, ≤ `config.maxUploadBytes` for images / video max), one upload per file in parallel (max 3), each row shows progress, detected size, and the server's error message.
  - SlotPreview: renders a creative inside a simplified 55GMS page frame at its real pixel size (scaled down only if wider than the container).
  - Campaigns list: status, review badge (with `review_note` on hover), budget bar (spent/budget), impressions, clicks, pause/resume.
  - Wizard steps: Basics (name, click URL) → Formats & creatives (pick from library, upload inline; shows "Missing common sizes: 728×90, 300×250, 320×50" for banner) → Sites & schedule (all / include / exclude from `GET /sites`; start/end) → Budget (total, optional daily, shows "up to N impressions at $X CPM" from `/estimate`) → Review summary → Submit. Server `problems` from submit are listed inline. Editing an approved campaign shows which changes need review (click URL, new creatives).
  - Creatives page: library grid filterable by review status, with DropZone at top.

- [ ] **Step 1:** DropZone and SlotPreview.
- [ ] **Step 2:** Creatives page.
- [ ] **Step 3:** Campaigns list and wizard.
- [ ] **Step 4:** Verify: `npm run lint && npm run build`.
- [ ] **Step 5:** Commit: `feat(web): campaign wizard and drag-and-drop creative library for advertisers`

---

### Task 15: Overview, reports, billing, team (web)

**Files:**
- Create: `web/src/advertise/pages/Overview.jsx`, `Reports.jsx`, `Billing.jsx`, `Team.jsx`, `OrgSettings.jsx`

**Interfaces:**
- Consumes: Tasks 5, 6, 12.
- Produces:
  - Overview: balance, spend today / 7 days, impressions, clicks, CTR (`StatCard`), campaigns needing attention (rejected, changes requested, out of budget, low balance < $5).
  - Reports: `DateRangePicker` + `LineChart` (impressions, clicks, spend), tables by campaign and by site, CSV download.
  - Billing (viewer sees balance and ledger; owner also sees top-up and receipts): preset buttons + custom amount → `POST topup` → `window.location.assign(url)`; on `?topup=success` show "Payment received. Credits appear in a few seconds." and refetch every 3 s up to 30 s until the balance changes; ledger table with kind, amount, campaign, date.
  - Team (owner): members with role select and remove; create invite (role, note) → show the link once with `CopyButton`; pending invites with revoke. Non-owners see the member list read-only and a Leave button.
  - Org settings (owner): name, website.

- [ ] **Step 1:** Overview and Reports.
- [ ] **Step 2:** Billing.
- [ ] **Step 3:** Team and org settings.
- [ ] **Step 4:** Verify: `npm run lint && npm run build`.
- [ ] **Step 5:** Commit: `feat(web): advertiser overview, reports, billing, and team pages`

---

### Task 16: Admin review queue, advertisers, pricing (web)

**Files:**
- Create: `web/src/pages/Review.jsx`, `web/src/pages/Advertisers.jsx`
- Modify: `web/src/router.jsx`, `web/src/layout/AppShell.jsx` (nav: Review with a count badge, Advertisers), `web/src/pages/Settings.jsx` (Pricing and Blocked click domains tabs)

**Interfaces:**
- Consumes: Task 11 endpoints.
- Produces:
  - Review: two lists (campaigns, creatives); each item shows preview (`SlotPreview`-like at real size, video player for videos), click URL (current and pending) opened with `rel="noopener noreferrer"` `target="_blank"`, automated-check flags (e.g. `safe_browsing_unchecked`), org card (name, website, age of org, first-time badge when `reviewed_at` is null), and Approve / Request changes / Reject with a required note for the last two.
  - Advertisers: table (org, status, balance, 30-day spend, members); detail sheet with ledger, campaigns, suspend/reinstate, adjust credits (amount ± and required note, `ConfirmModal`).
  - Settings → Pricing: CPM per format in dollars (stored as cents) and the paid share slider (0–100). Settings → Blocked click domains: add/remove hostnames.

- [ ] **Step 1:** Review page and nav badge.
- [ ] **Step 2:** Advertisers page.
- [ ] **Step 3:** Pricing and blocked-domains settings.
- [ ] **Step 4:** Verify: `npm run lint && npm run build`.
- [ ] **Step 5:** Commit: `feat(web): admin review queue, advertiser accounts, and pricing settings`

---

### Task 17: Documentation and rollout notes

**Files:**
- Modify: `README.md`, `.env.example`

- [ ] **Step 1:** README section "Self-serve advertisers": what it is, the flag, key generation and where each key goes (`ADS_SIGNIN_PRIVATE_KEY` on 55GMS, `GMS_SIGNIN_PUBLIC_KEY` on gms-ads), `ADS_ADVERTISER_CALLBACKS=https://ads.lsjc.dev/advertise/auth/callback,http://localhost:3000/advertise/auth/callback`, Stripe webhook endpoint and events, setting CPM prices before turning the flag on, the billable impression definition, and that nothing here has been exercised end to end yet.
- [ ] **Step 2:** Verify: `npm run lint`.
- [ ] **Step 3:** Commit: `docs: self-serve advertiser setup and rollout`

---

## Notes for the executor

- **Deviation from the spec, on purpose:** the spec charges spend inside ingest. Video starts never pass through ingest (they are written by `server/services/video/sessions.js`), so charging is a separate once-a-minute sweep over both stats tables, also kicked after each batch (Task 8). The ledger reference `campaign_id:billable_total` keeps it idempotent.
- Lock order whenever orgs and campaigns are both locked: orgs ascending by id, then campaigns ascending by id.
- `invalidateVideoCache()` after any change that affects serving: review decisions, pause/resume, suspension, budget edits.

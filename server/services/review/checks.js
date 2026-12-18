import sharp from 'sharp';
import { config } from '../../config.js';
import { query } from '../../db/pool.js';
import { checkUrlShape, safeFetch, UrlGuardError } from '../urlGuard.js';

const hostname = (url) => url.hostname.toLowerCase().replace(/\.$/, '');
const stripWww = (host) => host.replace(/^www\./, '');
const within = (host, parent) => host === parent || host.endsWith(`.${parent}`);

async function safeBrowsing(urls) {
  if (!config.advertiser.safeBrowsingKey) return 'unchecked';
  try {
    const endpoint = new URL('https://safebrowsing.googleapis.com/v4/threatMatches:find');
    endpoint.searchParams.set('key', config.advertiser.safeBrowsingKey);
    const response = await fetch(endpoint, {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json' },
      signal: AbortSignal.timeout(6000),
      body: JSON.stringify({
        client: { clientId: '55gms-ads', clientVersion: '1' },
        threatInfo: {
          threatTypes: ['MALWARE', 'SOCIAL_ENGINEERING', 'UNWANTED_SOFTWARE', 'POTENTIALLY_HARMFUL_APPLICATION'],
          platformTypes: ['ANY_PLATFORM'],
          threatEntryTypes: ['URL'],
          threatEntries: [...new Set(urls)].map((url) => ({ url })),
        },
      }),
    });
    if (!response.ok) return 'unchecked';
    const result = await response.json();
    if (!result || typeof result !== 'object' || Array.isArray(result)) return 'unchecked';
    if (result.matches === undefined) return 'clear';
    if (!Array.isArray(result.matches)) return 'unchecked';
    return result.matches.length ? 'unsafe' : 'clear';
  } catch {
    return 'unchecked';
  }
}

export async function checkClickUrl(raw) {
  let original;
  let finalUrl;
  try {
    original = checkUrlShape(raw);
    ({ finalUrl } = await safeFetch(original.href, { headersOnly: true }));
  } catch (err) {
    return { ok: false, message: err instanceof UrlGuardError ? err.message : 'Click URL could not be checked' };
  }
  const start = hostname(original);
  const end = hostname(new URL(finalUrl));
  if (!within(stripWww(start), stripWww(end)) && !within(stripWww(end), stripWww(start))) {
    return { ok: false, message: 'Click URL redirects to a different domain' };
  }
  const { rows } = await query('SELECT hostname FROM blocked_click_domains');
  if (rows.some(({ hostname: blocked }) => within(start, blocked) || within(end, blocked))) {
    return { ok: false, message: 'This click domain is blocked' };
  }
  const safety = await safeBrowsing([original.href, finalUrl]);
  if (safety === 'unsafe') return { ok: false, message: 'Google Safe Browsing flagged this click URL' };
  return { ok: true, finalUrl, flags: safety === 'unchecked' ? ['safe_browsing_unchecked'] : [] };
}

export function checkCampaignForSubmit(campaign, creatives) {
  const problems = [];
  if (!campaign.name?.trim()) problems.push('Enter a campaign name.');
  if (!campaign.click_url) problems.push('Enter an HTTPS click URL.');
  if (!(campaign.budget_cents >= 1000)) problems.push('Set a total budget of at least $10.');
  if (campaign.daily_budget_cents != null && (campaign.daily_budget_cents < 100 || campaign.daily_budget_cents > campaign.budget_cents)) {
    problems.push('Set a daily budget of at least $1 and no more than the total budget.');
  }
  const available = creatives.filter((c) => ['approved', 'in_review'].includes(c.review_status));
  for (const format of campaign.formats) {
    const covered = available.some((c) =>
      format === 'banner' ? c.kind === 'image' : format === 'audio' ? c.kind === 'audio' : c.kind === 'video' && c.placements?.includes(format));
    if (!covered) problems.push(`Attach an approved or pending creative for ${format}.`);
  }
  if (campaign.ends_at && new Date(campaign.ends_at).getTime() <= Date.now()) problems.push('Choose an end date in the future.');
  return problems;
}

export async function checkAnimation(buffer) {
  const meta = await sharp(buffer, { animated: true }).metadata();
  if ((meta.format === 'gif' || meta.format === 'webp') && meta.delay?.reduce((ms, frame) => ms + frame, 0) > 15000) {
    return 'Animated images must be at most 15 seconds long.';
  }
  return null;
}

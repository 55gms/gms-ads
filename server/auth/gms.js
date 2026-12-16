// Sign in with 55GMS. 55GMS redirects back with a one-minute Ed25519-signed
// assertion: base64url(JSON payload) + '.' + base64url(signature over the
// ASCII bytes of the first part). Only the public key lives here, so a leak of
// the ad server cannot forge sign-ins.

import crypto from 'node:crypto';
import { config } from '../config.js';
import { query } from '../db/pool.js';
import { HttpError } from '../middleware/auth.js';
import { COOKIES, clearCookie, seal, setCookie, unseal } from './cookies.js';

const ATTEMPT_TTL_SECONDS = 10 * 60;
const ATTEMPT_PATH = '/advertise/auth';
// Allowed clock difference between 55GMS and the ad server.
const SKEW_SECONDS = 30;
// Assertions are issued with exp = iat + 60; anything living longer is rejected.
const MAX_LIFETIME_SECONDS = 60;
const MAX_TOKEN_LENGTH = 4096;
const B64URL = /^[A-Za-z0-9_-]+$/;

export const gmsCallbackUrl = () => `${config.publicBaseUrl}/advertise/auth/callback`;

const signinError = (message) => new HttpError(400, 'signin', message);
const unavailable = () => new HttpError(503, 'signin_unavailable', '55GMS sign-in is not configured');

const sameString = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

const isInt = (v) => Number.isSafeInteger(v);

function signinUrl() {
  if (!config.advertiser.gmsSigninUrl || config.advertiser.gmsPublicKey?.asymmetricKeyType !== 'ed25519') throw unavailable();
  try {
    const url = new URL(config.advertiser.gmsSigninUrl);
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) throw unavailable();
    return url;
  } catch {
    throw unavailable();
  }
}

export function beginGmsLogin(res, returnTo) {
  const url = signinUrl();
  const state = crypto.randomBytes(32).toString('base64url');
  setCookie(res, COOKIES.gmsAttempt, seal({ state, returnTo, exp: Date.now() + ATTEMPT_TTL_SECONDS * 1000 }), {
    maxAgeSeconds: ATTEMPT_TTL_SECONDS,
    path: ATTEMPT_PATH,
  });
  url.searchParams.set('state', state);
  url.searchParams.set('return', gmsCallbackUrl());
  return url;
}

// Verifies the Ed25519 signature first and only then parses the payload.
function verifyAssertion(token) {
  const key = config.advertiser.gmsPublicKey;
  if (!key || key.asymmetricKeyType !== 'ed25519') throw unavailable();
  if (typeof token !== 'string' || !token || token.length > MAX_TOKEN_LENGTH) throw signinError('Sign-in response is missing its assertion');
  const parts = token.split('.');
  if (parts.length !== 2 || !B64URL.test(parts[0]) || !B64URL.test(parts[1])) throw signinError('Sign-in assertion is malformed');
  const signature = Buffer.from(parts[1], 'base64url');
  if (signature.length !== 64) throw signinError('Sign-in assertion is malformed');
  let valid = false;
  try {
    valid = crypto.verify(null, Buffer.from(parts[0], 'ascii'), key, signature);
  } catch {
    valid = false;
  }
  if (!valid) throw signinError('Sign-in assertion signature is invalid');
  let payload;
  try {
    payload = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
  } catch {
    throw signinError('Sign-in assertion is malformed');
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw signinError('Sign-in assertion is malformed');
  return payload;
}

export async function completeGmsLogin(req, res) {
  const attempt = unseal(req.cookies?.[COOKIES.gmsAttempt] || '');
  clearCookie(res, COOKIES.gmsAttempt, { path: ATTEMPT_PATH });
  if (!attempt || typeof attempt.state !== 'string' || !attempt.state || !(attempt.exp > Date.now())) {
    throw signinError('Sign-in expired. Try again.');
  }
  const state = typeof req.query.state === 'string' ? req.query.state : '';
  if (!state || !sameString(state, attempt.state)) throw signinError('Sign-in state does not match. Try again.');
  if (req.query.error !== undefined) {
    throw signinError(req.query.error === 'access_denied' ? 'Sign-in was cancelled' : 'Sign-in failed');
  }

  const claims = verifyAssertion(req.query.code);
  const now = Math.floor(Date.now() / 1000);
  if (claims.iss !== '55gms') throw signinError('Sign-in assertion has the wrong issuer');
  if (claims.aud !== 'gms-ads') throw signinError('Sign-in assertion has the wrong audience');
  if (!isInt(claims.iat) || !isInt(claims.exp)) throw signinError('Sign-in assertion is malformed');
  if (claims.exp <= now) throw signinError('Sign-in assertion has expired. Try again.');
  if (claims.iat > now + SKEW_SECONDS || claims.exp - claims.iat > MAX_LIFETIME_SECONDS || claims.exp <= claims.iat) {
    throw signinError('Sign-in assertion has an invalid lifetime');
  }
  if (typeof claims.state !== 'string' || !sameString(claims.state, attempt.state)) throw signinError('Sign-in state does not match. Try again.');
  if (typeof claims.sub !== 'string' || !/^[A-Za-z0-9-]{1,128}$/.test(claims.sub)) throw signinError('Sign-in assertion is malformed');
  // eslint-disable-next-line no-control-regex
  if (typeof claims.handle !== 'string' || !claims.handle || claims.handle.length > 64 || /[\s\u0000-\u001f\u007f]/.test(claims.handle)) {
    throw signinError('Sign-in assertion is malformed');
  }
  if (typeof claims.jti !== 'string' || !claims.jti || claims.jti.length > 200) throw signinError('Sign-in assertion is malformed');

  // Single use: a second callback with the same assertion inserts nothing.
  const { rowCount } = await query(
    'INSERT INTO gms_assertions (jti, expires_at) VALUES ($1, to_timestamp($2)) ON CONFLICT (jti) DO NOTHING',
    [claims.jti, claims.exp]
  );
  if (rowCount !== 1) throw signinError('Sign-in assertion was already used. Try again.');

  return { claims: { sub: claims.sub, handle: claims.handle }, returnTo: typeof attempt.returnTo === 'string' ? attempt.returnTo : '' };
}

// Expired assertions are already refused by the exp check; the margin covers clock drift.
export const pruneGmsAssertions = () => query("DELETE FROM gms_assertions WHERE expires_at < now() - interval '1 hour'");

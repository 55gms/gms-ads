import { config } from '../config.js';
import { HttpError } from './auth.js';

// Hides the whole advertiser portal while the feature flag is off.
export function requirePortal(_req, _res, next) {
  if (!config.advertiser.enabled) return next(new HttpError(404, 'not_found'));
  next();
}

// Use after requireUser: staff accounts cannot act in the advertiser portal.
export function requireAdvertiser(req, _res, next) {
  if (req.user?.kind !== 'advertiser') return next(new HttpError(403, 'forbidden', 'Sign in with your 55GMS account to use the advertiser portal'));
  next();
}

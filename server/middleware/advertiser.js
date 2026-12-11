import { config } from '../config.js';
import { HttpError } from './auth.js';

// Hides the whole advertiser portal while the feature flag is off.
export function requirePortal(_req, _res, next) {
  if (!config.advertiser.enabled) return next(new HttpError(404, 'not_found'));
  next();
}

import { HttpError } from '../../middleware/auth.js';

const DAY = 24 * 60 * 60 * 1000;

export function reportRange(q) {
  const to = q.to ? Date.parse(q.to) : Date.now();
  const from = q.from ? Date.parse(q.from) : to - 7 * DAY;
  if (Number.isNaN(from) || Number.isNaN(to) || to <= from) throw new HttpError(400, 'bad_range', 'Pick a valid date range');
  if (to - from > 800 * DAY) throw new HttpError(400, 'bad_range', 'Date range is too long');
  return { from, to };
}

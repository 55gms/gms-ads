import { useCallback, useEffect, useState } from 'react';
import { errorMessage, http } from '../lib/api.js';

// Cancel obsolete requests when the organization, campaign, or estimate changes.
export function useRead(url) {
  const [result, setResult] = useState(null);
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((n) => n + 1), []);
  useEffect(() => {
    if (!url) return undefined;
    const controller = new AbortController();
    http.get(url, { signal: controller.signal }).then(({ data }) => {
      if (!controller.signal.aborted) setResult({ url, data });
    }).catch((error) => {
      if (!controller.signal.aborted) setResult({ url, error });
    });
    return () => controller.abort();
  }, [url, revision]);
  const current = result?.url === url ? result : null;
  return { ...current, message: current?.error ? errorMessage(current.error) : null, refresh };
}

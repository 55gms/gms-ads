import { useCallback } from 'react';
import { redirect, useRouteLoaderData, useSearchParams } from 'react-router';
import { http } from '../lib/api.js';

export const advertiserApi = (path) => `/api/advertiser${path}`;
export const orgApi = (orgId, path) => advertiserApi(`/orgs/${encodeURIComponent(orgId)}${path}`);

export async function advertiserLoader({ request }) {
  try {
    return (await http.get(advertiserApi('/me'), { signal: request.signal, skipAuthRedirect: true })).data;
  } catch (error) {
    if (error.response?.status === 401) {
      const url = new URL(request.url);
      throw redirect(`/advertise/login?returnTo=${encodeURIComponent(url.pathname + url.search)}`);
    }
    throw error;
  }
}

export const useAdvertiser = () => useRouteLoaderData('advertise');

export function useOrg() {
  const { orgs } = useAdvertiser();
  const [params] = useSearchParams();
  let saved;
  try {
    saved = localStorage.getItem('ads-org');
  } catch { /* Storage can be unavailable in a restricted browser. */ }
  return orgs.find((org) => org.id === params.get('org')) || orgs.find((org) => org.id === saved) || orgs[0];
}

export function useOrgApi() {
  const id = useOrg()?.id;
  return useCallback((path) => orgApi(id, path), [id]);
}

export const dollars = (cents) => (Number(cents || 0) / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });

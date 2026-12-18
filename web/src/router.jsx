import { createBrowserRouter, redirect } from 'react-router';
import { AppShell, RouteError, ShellFallback } from './layout/AppShell.jsx';
import { advertiseRoutes } from './advertise/routes.jsx';
import { api, get } from './lib/api.js';
import { Review, reviewLoader } from './pages/Review.jsx';
import { Advertisers, advertisersLoader } from './pages/Advertisers.jsx';
import { Analytics, analyticsLoader } from './pages/Analytics.jsx';
import { Campaigns, campaignsLoader } from './pages/Campaigns.jsx';
import { Creatives, creativesLoader } from './pages/Creatives.jsx';
import { Domains, domainsLoader } from './pages/Domains.jsx';
import { Overview, overviewLoader } from './pages/Overview.jsx';
import { ApiKeys, AuditLog, BlockedDomains, Ingestion, Members, Pricing, Settings, Sizes, auditLoader, blockedDomainsLoader, pricingLoader, ingestLoader, keysLoader, membersLoader, sizesLoader } from './pages/Settings.jsx';
import { SignIn } from './pages/SignIn.jsx';
import { Snippet } from './pages/Snippet.jsx';
import { Providers, providersLoader } from './pages/Providers.jsx';
import { VideoAnalytics, videoAnalyticsLoader } from './pages/VideoAnalytics.jsx';
import { AudioAnalytics, audioAnalyticsLoader } from './pages/AudioAnalytics.jsx';
import { Videos, videosLoader } from './pages/Videos.jsx';
import { Audio, audioLoader } from './pages/Audio.jsx';

// Signed-out visitors go to the sign-in page and come back afterwards.
async function rootLoader({ request }) {
  try {
    return await get(api('/me'));
  } catch (error) {
    if (error.response?.status === 401) {
      const url = new URL(request.url);
      const returnTo = url.pathname + url.search;
      throw redirect(returnTo === '/' ? '/login' : `/login?returnTo=${encodeURIComponent(returnTo)}`);
    }
    throw error;
  }
}

export const router = createBrowserRouter([
  ...advertiseRoutes,
  { path: '/login', element: <SignIn /> },
  {
    id: 'root',
    path: '/',
    loader: rootLoader,
    element: <AppShell />,
    errorElement: <RouteError />,
    HydrateFallback: ShellFallback,
    // The signed-in user rarely changes; skip refetching it on every navigation.
    shouldRevalidate: ({ formMethod }) => Boolean(formMethod),
    children: [
      {
        errorElement: <RouteError inline />,
        children: [
          { index: true, loader: overviewLoader, element: <Overview /> },
          { path: 'campaigns', loader: campaignsLoader, element: <Campaigns /> },
          { path: 'creatives', loader: creativesLoader, element: <Creatives /> },
          { path: 'creatives/videos', loader: videosLoader, element: <Videos /> },
          { path: 'creatives/audio', loader: audioLoader, element: <Audio /> },
          { path: 'analytics', loader: analyticsLoader, element: <Analytics /> },
          { path: 'analytics/video', loader: videoAnalyticsLoader, element: <VideoAnalytics /> },
          { path: 'analytics/audio', loader: audioAnalyticsLoader, element: <AudioAnalytics /> },
          { path: 'review', id: 'review', loader: reviewLoader, element: <Review /> },
          { path: 'advertisers', loader: advertisersLoader, element: <Advertisers /> },
          { path: 'domains', loader: domainsLoader, element: <Domains /> },
          { path: 'snippet', element: <Snippet /> },
          {
            path: 'settings',
            element: <Settings />,
            children: [
              { index: true, loader: () => redirect('/settings/members') },
              { path: 'members', loader: membersLoader, element: <Members /> },
              { path: 'sizes', loader: sizesLoader, element: <Sizes /> },
              { path: 'keys', loader: keysLoader, element: <ApiKeys /> },
              { path: 'providers', loader: providersLoader, element: <Providers /> },
              { path: 'pricing', loader: pricingLoader, element: <Pricing /> },
              { path: 'blocked-click-domains', loader: blockedDomainsLoader, element: <BlockedDomains /> },
              { path: 'ingestion', loader: ingestLoader, element: <Ingestion /> },
              { path: 'audit', loader: auditLoader, element: <AuditLog /> },
            ],
          },
          { path: '*', element: <RouteError inline notFound /> },
        ],
      },
    ],
  },
]);

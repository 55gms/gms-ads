import { RouteError, ShellFallback } from '../layout/AppShell.jsx';
import { get } from '../lib/api.js';
import Shell from './Shell.jsx';
import Campaigns from './pages/Campaigns.jsx';
import CampaignWizard from './pages/CampaignWizard.jsx';
import Creatives from './pages/Creatives.jsx';
import Invite from './pages/Invite.jsx';
import Onboarding from './pages/Onboarding.jsx';
import Policy from './pages/Policy.jsx';
import Overview from './pages/Overview.jsx';
import Billing from './pages/Billing.jsx';
import Reports from './pages/Reports.jsx';
import Team from './pages/Team.jsx';
import OrgSettings from './pages/OrgSettings.jsx';
import Landing from './pages/Landing.jsx';
import { advertiserApi, advertiserLoader } from './session.js';

export const advertiseRoutes = [
  { path: '/advertise/start', element: <Landing /> },
  { path: '/advertise/login', element: <Landing /> },
  { path: '/advertise/policy', element: <Policy /> },
  {
    path: '/advertise/invite/:token',
    loader: async (args) => {
      await advertiserLoader(args);
      return get(advertiserApi('/invites/' + encodeURIComponent(args.params.token)));
    },
    element: <Invite />,
    errorElement: <RouteError />,
    HydrateFallback: ShellFallback,
  },
  {
    id: 'advertise', path: '/advertise', loader: advertiserLoader, element: <Shell />,
    errorElement: <RouteError />, HydrateFallback: ShellFallback,
    children: [
      { index: true, element: <Overview /> },
      { path: 'billing', element: <Billing /> },
      { path: 'reports', element: <Reports /> },
      { path: 'team', element: <Team /> },
      { path: 'settings', element: <OrgSettings /> },
      { path: 'campaigns', element: <Campaigns /> },
      { path: 'campaigns/new', element: <CampaignWizard /> },
      { path: 'campaigns/:id', element: <CampaignWizard /> },
      { path: 'creatives', element: <Creatives /> },
      { path: 'organizations/new', element: <Onboarding /> },
      { path: '*', element: <RouteError inline notFound /> },
    ],
  },
];

import { LogOut, Wallet } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useNavigate, useNavigation } from 'react-router';
import { errorMessage, post } from '../lib/api.js';
import { Button } from '../ui/Button.jsx';
import { Select } from '../ui/Field.jsx';
import { Toaster } from '../ui/Toast.jsx';
import { dollars, useAdvertiser, useOrg } from './session.js';
import Onboarding from './pages/Onboarding.jsx';

const sections = [
  ['', 'Overview'], ['/campaigns', 'Campaigns'], ['/creatives', 'Creatives'],
  ['/reports', 'Reports'], ['/billing', 'Billing'], ['/team', 'Team'], ['/settings', 'Settings'],
];

export default function Shell() {
  const { user, orgs } = useAdvertiser();
  const org = useOrg();
  const navigate = useNavigate();
  const navigation = useNavigation();
  const [signoutError, setSignoutError] = useState('');
  const query = org ? `?org=${org.id}` : '';
  useEffect(() => {
    if (org) {
      try { localStorage.setItem('ads-org', org.id); } catch { /* The URL also selects this organization. */ }
    }
  }, [org]);
  async function logout() {
    try {
      await post('/auth/logout');
      window.location.assign('/advertise/login');
    } catch (error) {
      setSignoutError(errorMessage(error, 'Could not sign out. Try again.'));
    }
  }

  return <>
    <a href="#advertiser-main" className="sr-only focus:not-sr-only">Skip to content</a>
    <header className="border-b border-gray-400 bg-background-100">
      <div className="mx-auto flex max-w-[1200px] flex-wrap items-center gap-3 px-4 py-3 md:px-6">
        <Link to={'/advertise' + query} className="heading-16">55GMS Ads</Link>
        {org && <Select size="sm" aria-label="Organization" value={org.id} className="max-w-52" onChange={(event) => navigate(event.target.value === 'new' ? '/advertise/organizations/new' + query : '/advertise?org=' + event.target.value)}>
          {orgs.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          <option value="new">Create organization…</option>
        </Select>}
        <div className="ml-auto flex items-center gap-2">
          {org && <Button as={Link} to={'/advertise/billing' + query} icon={Wallet} size="sm" aria-label={'Billing, balance ' + dollars(org.balance_cents)}>{dollars(org.balance_cents)}</Button>}
          <span className="hidden copy-13 text-gray-900 sm:inline">@{user.handle}</span>
          <Button onClick={logout} icon={LogOut} size="sm" variant="tertiary">Sign out</Button>
        </div>
      </div>
      {org && <nav aria-label="Advertiser portal" className="mx-auto flex max-w-[1200px] overflow-x-auto px-4 md:px-6">
        {sections.map(([path, name]) => <NavLink key={name} end={!path} to={'/advertise' + path + query} className={({ isActive }) =>
          'shrink-0 border-b-2 px-3 py-3 copy-14 ' + (isActive ? 'border-gray-1000 font-medium' : 'border-transparent text-gray-900 hover:text-gray-1000')}>{name}</NavLink>)}
      </nav>}
    </header>
    <main id="advertiser-main" aria-busy={navigation.state === 'loading'} className="mx-auto max-w-[1200px] px-4 pb-24 md:px-6">
      {signoutError && <p role="alert" className="py-3 text-red-text">{signoutError}</p>}
      {org?.status === 'suspended' && <p role="status" className="mt-4 rounded-sm border border-amber-border bg-amber-soft p-3 copy-14 text-amber-text">This organization is suspended. Its campaigns have stopped serving.</p>}
      {org ? <Outlet key={org.id} /> : <Onboarding />}
    </main>
    <Toaster />
  </>;
}

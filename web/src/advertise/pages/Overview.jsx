import { Check } from 'lucide-react';
import { Link } from 'react-router';
import { num, pct } from '../../lib/format.js';
import { rangeParams, resolveRange } from '../../lib/range.js';
import { Button } from '../../ui/Button.jsx';
import { Card, PageHeader, StatCard } from '../../ui/Misc.jsx';
import { dollars, useOrg, useOrgApi } from '../session.js';
import { useRead } from '../useRead.js';

// Shown until the organization has a campaign that was approved: the rest of
// the onboarding that started on /advertise/start.
function GettingStarted({ org, campaigns }) {
  const q = '?org=' + org.id;
  const steps = [
    ['Add credit', 'Campaigns spend from your balance.', org.balance_cents > 0, '/advertise/billing' + q, 'Add credit'],
    ['Create a campaign', 'Upload a banner or video, set a link and a budget, and submit it.', campaigns.length > 0, '/advertise/campaigns/new' + q, 'New campaign'],
    ['Get approved', 'We review every creative and link before it serves. Your campaign starts as soon as it is approved.', campaigns.some((c) => c.review_status === 'approved'), null],
  ];
  return <Card title="Get your first ad running" className="mb-6">
    <ol className="grid gap-4">
      {steps.map(([title, body, done, to, action]) => <li key={title} className="flex items-start gap-3">
        <span className={'mt-0.5 grid size-6 shrink-0 place-items-center rounded-full border ' + (done ? 'border-gray-1000 bg-gray-1000 text-background-100' : 'border-gray-500')}>
          {done && <Check size={14} strokeWidth={2} aria-label="Done" />}
        </span>
        <div className="min-w-0 flex-1"><p className={'font-medium' + (done ? ' text-gray-900 line-through' : '')}>{title}</p><p className="copy-13 text-gray-900">{body}</p></div>
        {!done && to && <Button as={Link} size="sm" to={to}>{action}</Button>}
      </li>)}
    </ol>
  </Card>;
}

function reportPath(preset) {
  return '/stats?' + new URLSearchParams(rangeParams(resolveRange({ preset })));
}

export default function Overview() {
  const org = useOrg();
  const api = useOrgApi();
  const week = useRead(api(reportPath('7d')));
  const today = useRead(api(reportPath('today')));
  const campaigns = useRead(api('/campaigns'));
  const alerts = (campaigns.data?.campaigns || []).filter((c) =>
    ['rejected', 'changes_requested'].includes(c.review_status) || (c.budget_cents != null && c.spent_cents >= c.budget_cents)
  );
  const error = week.message || today.message || campaigns.message;
  const totals = week.data?.totals;
  return <>
    <PageHeader title="Overview" description={org.name} />
    {error && <p role="alert" className="mb-4 text-red-text">{error}</p>}
    {campaigns.data && !campaigns.data.campaigns.some((c) => c.review_status === 'approved') && <GettingStarted org={org} campaigns={campaigns.data.campaigns} />}
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      <StatCard label="Available balance" value={org.balance_cents} format={dollars} exact={dollars(org.balance_cents)} />
      <StatCard label="Spend today" loading={!today.data} value={today.data?.totals.spendCents} format={dollars} />
      <StatCard label="Spend · last 7 days" loading={!totals} value={totals?.spendCents} format={dollars} />
      <StatCard label="Impressions · last 7 days" loading={!totals} value={totals?.impressions} format={num} />
      <StatCard label="Clicks · last 7 days" loading={!totals} value={totals?.clicks} format={num} />
      <StatCard label="CTR · last 7 days" loading={!totals} value={totals?.ctr} format={pct} />
    </div>
    <Card title="Needs attention" className="mt-6">
      {org.balance_cents < 500 && <p className="mb-3">Your balance is below $5. <Link className="underline" to={'/advertise/billing?org=' + org.id}>View billing</Link></p>}
      {alerts.map((c) => <div key={c.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-gray-400 py-3">
        <div><p className="font-medium">{c.name}</p><p className="copy-13">{c.review_note || (c.spent_cents >= c.budget_cents && c.budget_cents != null ? 'Budget exhausted' : c.review_status.replaceAll('_', ' '))}</p></div>
        <Button as={Link} size="sm" to={'/advertise/campaigns/' + c.id + '?org=' + org.id}>View campaign</Button>
      </div>)}
      {campaigns.data && !alerts.length && <p className="copy-14 text-gray-900">No campaigns need attention.</p>}
    </Card>
  </>;
}

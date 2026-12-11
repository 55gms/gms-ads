import { Link } from 'react-router';
import { num, pct } from '../../lib/format.js';
import { rangeParams, resolveRange } from '../../lib/range.js';
import { Button } from '../../ui/Button.jsx';
import { Card, PageHeader, StatCard } from '../../ui/Misc.jsx';
import { dollars, useOrg, useOrgApi } from '../session.js';
import { useRead } from '../useRead.js';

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

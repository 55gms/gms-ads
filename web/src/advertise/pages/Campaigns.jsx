import { Plus } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { errorMessage, post } from '../../lib/api.js';
import { campaignState } from '../../lib/campaign.js';
import { num } from '../../lib/format.js';
import { StatusDot } from '../../ui/Badge.jsx';
import { Button } from '../../ui/Button.jsx';
import { PageHeader, Progress } from '../../ui/Misc.jsx';
import { Table } from '../../ui/Table.jsx';
import ReviewBadge from '../components/ReviewBadge.jsx';
import { dollars, useOrg, useOrgApi } from '../session.js';
import { useRead } from '../useRead.js';

export default function Campaigns() {
  const org = useOrg();
  const api = useOrgApi();
  const { data, error, refresh } = useRead(api('/campaigns'));
  const [actionError, setActionError] = useState('');
  const [busy, setBusy] = useState(null);
  const canManage = org.role !== 'viewer';
  const link = (id) => '/advertise/campaigns/' + id + '?org=' + org.id;

  async function toggle(item) {
    setActionError('');
    setBusy(item.id);
    try {
      await post(api('/campaigns/' + item.id + (item.status === 'active' ? '/pause' : '/resume')));
      refresh();
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }
  const columns = [
    { key: 'name', header: 'Campaign', render: (item) => <Link to={link(item.id)} className="font-medium hover:underline">{item.name}</Link> },
    { key: 'status', header: 'Delivery', render: (item) => <StatusDot state={campaignState(item)} /> },
    { key: 'review_status', header: 'Review', render: (item) => <ReviewBadge status={item.review_status} note={item.review_note} /> },
    { key: 'budget', header: 'Budget used', render: (item) => <div className="min-w-28 space-y-1">
      <p>{dollars(item.spent_cents)} / {item.budget_cents ? dollars(item.budget_cents) : 'Unset'}</p>
      {item.budget_cents && <Progress value={Number(item.spent_cents)} max={Number(item.budget_cents)} label={'Budget used by ' + item.name} />}
    </div> },
    { key: 'impressions', header: 'Impressions', render: (item) => num(item.impressions), align: 'right' },
    { key: 'clicks', header: 'Clicks', render: (item) => num(item.clicks), align: 'right' },
    // Audio: the share of plays heard to the end. Video shows its own completion elsewhere.
    { key: 'listen', header: 'Listen-through', align: 'right', render: (item) => item.formats?.includes('audio') && Number(item.plays) > 0 ? `${Math.round((Number(item.completes) / Number(item.plays)) * 100)}%` : '—' },
  ];
  if (canManage) columns.push({ key: 'actions', header: '', align: 'right', render: (item) => {
    const running = item.status === 'active';
    if (!running && (item.review_status !== 'approved' || org.status !== 'active')) return null;
    return <Button size="sm" disabled={!!busy} loading={busy === item.id} onClick={() => toggle(item)}>{running ? 'Pause' : 'Resume'}</Button>;
  } });
  return <>
    <PageHeader title="Campaigns" actions={canManage && org.status === 'active' && <Button as={Link} to={link('new')} icon={Plus} variant="primary">Create campaign</Button>} />
    {(error || actionError) && <p role="alert" className="mb-4 copy-14 text-red-text">{actionError || errorMessage(error)} {error && <Button size="sm" onClick={refresh}>Retry</Button>}</p>}
    <Table columns={columns} rows={data?.campaigns || []} loading={!data && !error} caption="Organization campaigns" empty={<p className="text-center copy-14">No campaigns yet.</p>} />
  </>;
}

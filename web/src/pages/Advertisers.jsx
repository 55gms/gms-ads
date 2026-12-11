import { useState } from 'react';
import { useLoaderData, useRevalidator, useSearchParams } from 'react-router';
import { api, errorMessage, get, post } from '../lib/api.js';
import { absoluteTime } from '../lib/format.js';
import { useCanWrite } from '../lib/session.js';
import { toast } from '../lib/stores.js';
import { Badge } from '../ui/Badge.jsx';
import { Button } from '../ui/Button.jsx';
import { Field, Input, Textarea } from '../ui/Field.jsx';
import { PageHeader } from '../ui/Misc.jsx';
import { ConfirmModal, Sheet } from '../ui/Overlay.jsx';
import { Table } from '../ui/Table.jsx';

const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const money = (cents) => currency.format(cents / 100);
const status = (org) => <Badge tone={org.status === 'active' ? 'green' : 'red'}>{org.status}</Badge>;

export async function advertisersLoader({ request }) {
  const id = new URL(request.url).searchParams.get('org');
  const [{ orgs }, detail] = await Promise.all([get(api('/advertisers')), id ? get(api(`/advertisers/${encodeURIComponent(id)}`)) : null]);
  return { orgs, detail };
}

function AccountActions({ org }) {
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');
  const [confirm, setConfirm] = useState(null);
  const revalidator = useRevalidator();
  const adjust = confirm === 'adjust';
  const amountCents = Math.round(Number(amount) * 100);
  const valid = /^-?\d+(\.\d{1,2})?$/.test(amount) && amountCents !== 0 && Math.abs(amountCents) <= 10_000_000;
  const submit = async () => {
    try {
      await post(api(`/advertisers/${org.id}/${confirm}`), adjust ? { amountCents, note } : { reason });
      if (adjust) { setNote(''); setAmount(''); } else setReason('');
      await revalidator.revalidate();
      toast.success(adjust ? 'Credit adjustment recorded' : 'Account status updated');
    } catch (err) { toast.error(errorMessage(err)); }
  };
  return <>
    <section className="space-y-3 rounded-md border border-gray-400 p-4">
      <h3 className="heading-16">Adjust balance</h3>
      <Field label="Adjustment (USD)" hint="Use a negative amount to deduct credits.">{(p) => <Input {...p} type="number" step="0.01" min="-100000" max="100000" value={amount} onChange={(e) => setAmount(e.target.value)} />}</Field>
      <Field label="Ledger note">{(p) => <Input {...p} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
      <Button disabled={!valid || !note.trim()} onClick={() => setConfirm('adjust')}>Adjust credits</Button>
    </section>
    <section className="space-y-3 rounded-md border border-gray-400 p-4">
      <h3 className="heading-16">Account access</h3>
      {org.status === 'active' ? <>
        <Field label="Suspension reason">{(p) => <Textarea {...p} rows={2} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
        <Button variant="error" disabled={!reason.trim()} onClick={() => setConfirm('suspend')}>Suspend account</Button>
      </> : <Button onClick={() => setConfirm('reinstate')}>Reinstate account</Button>}
    </section>
    <ConfirmModal open={!!confirm} onClose={() => setConfirm(null)} onConfirm={submit}
      title={adjust ? `Adjust ${org.name}’s balance by ${money(amountCents)}?` : `${confirm === 'suspend' ? 'Suspend' : 'Reinstate'} ${org.name}?`}
      description={adjust ? note : confirm === 'suspend' ? reason : 'Approved campaigns can serve again when they have available credit.'}
      confirmLabel={adjust ? 'Record adjustment' : confirm === 'suspend' ? 'Suspend account' : 'Reinstate account'} tone={confirm === 'suspend' ? 'error' : 'primary'} />
  </>;
}

function Detail({ detail, close }) {
  const canWrite = useCanWrite();
  const { org, campaigns, ledger, members } = detail;
  return <Sheet open onClose={close} title={org.name} description={org.website}>
    <div className="space-y-6">
      <div className="flex items-center justify-between"><div><p className="copy-13 text-gray-900">Available balance</p><p className="heading-24">{money(org.balance_cents)}</p></div>{status(org)}</div>
      {org.suspended_reason && <p className="rounded-md border border-red-border bg-red-soft p-3 copy-14 text-red-text">{org.suspended_reason}</p>}
      <section><h3 className="mb-2 heading-16">Members</h3><p className="copy-14">{members.map((m) => `@${m.handle} (${m.role})`).join(', ')}</p></section>
      <section><h3 className="mb-2 heading-16">Campaigns</h3><Table rows={campaigns} caption="Advertiser campaigns" empty="No campaigns yet." columns={[
        { key: 'name', header: 'Campaign' }, { key: 'status', header: 'Status' }, { key: 'review_status', header: 'Review', render: (c) => c.review_status.replaceAll('_', ' ') },
      ]} /></section>
      <section><h3 className="mb-2 heading-16">Latest ledger entries</h3><Table rows={ledger} caption="Latest 100 ledger entries" empty="No transactions yet." columns={[
        { key: 'kind', header: 'Entry', render: (l) => <><p>{l.kind}</p><p className="text-gray-900">{l.note || l.campaign_name}</p></> },
        { key: 'created_at', header: 'Date', render: (l) => absoluteTime(l.created_at) },
        { key: 'amount_cents', header: 'Amount', align: 'right', render: (l) => money(l.amount_cents) },
      ]} /></section>
      {canWrite && <AccountActions org={org} />}
    </div>
  </Sheet>;
}

export function Advertisers() {
  const { orgs, detail } = useLoaderData();
  const [, setParams] = useSearchParams();
  return <>
    <PageHeader title="Advertisers" />
    <Table rows={orgs} caption="Advertiser accounts" empty="No advertiser organizations yet." columns={[
      { key: 'name', header: 'Organization', render: (o) => <button className="text-left font-medium text-blue-text hover:underline" onClick={() => setParams({ org: o.id })}>{o.name}</button> },
      { key: 'status', header: 'Status', render: status }, { key: 'balance_cents', header: 'Balance', align: 'right', render: (o) => money(o.balance_cents) },
      { key: 'spend_30d_cents', header: 'Spend · 30 days', align: 'right', render: (o) => money(o.spend_30d_cents) }, { key: 'member_count', header: 'Members', align: 'right' },
    ]} />
    {detail && <Detail key={detail.org.id} detail={detail} close={() => setParams({})} />}
  </>;
}

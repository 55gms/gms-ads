import { useEffect, useState } from 'react';
import { useRevalidator, useSearchParams } from 'react-router';
import { errorMessage, http, post } from '../../lib/api.js';
import { absoluteTime } from '../../lib/format.js';
import { Button } from '../../ui/Button.jsx';
import { Field, Input } from '../../ui/Field.jsx';
import { Card, PageHeader } from '../../ui/Misc.jsx';
import { Table } from '../../ui/Table.jsx';
import { dollars, useAdvertiser, useOrg, useOrgApi } from '../session.js';
import { useRead } from '../useRead.js';

export default function Billing() {
  const api = useOrgApi();
  const org = useOrg();
  const { config } = useAdvertiser();
  const [params] = useSearchParams();
  const success = params.get('topup') === 'success';
  const { revalidate } = useRevalidator();
  const [arrivalBalance] = useState(org.balance_cents);
  const [amount, setAmount] = useState('10');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [cursors, setCursors] = useState([]);
  const cursor = cursors.at(-1);
  const owner = org.role === 'owner';
  const billing = useRead(api('/billing' + (cursor ? '?before=' + cursor : '')));
  const receipts = useRead(owner && billing.data?.hasStripeCustomer ? api('/billing/receipts') : null);
  const { refresh: reload } = billing;
  const reloadReceipts = receipts.refresh;
  useEffect(() => {
    if (!success) return;
    const controller = new AbortController();
    let pending = false;
    let ticks = 0;
    const timer = setInterval(async () => {
      ticks += 1;
      if (ticks >= 10) clearInterval(timer);
      if (pending) return;
      pending = true;
      try {
        const { data } = await http.get(api('/billing'), { signal: controller.signal });
        if (controller.signal.aborted) return;
        if (data.balanceCents !== arrivalBalance) {
          clearInterval(timer);
          reload();
          reloadReceipts();
          revalidate();
        }
      } catch (err) {
        if (!controller.signal.aborted) setProblem(errorMessage(err));
      } finally {
        pending = false;
      }
    }, 3000);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [api, success, arrivalBalance, reload, reloadReceipts, revalidate]);
  async function checkout(e) {
    e.preventDefault();
    setBusy(true);
    setProblem('');
    try {
      const { url } = await post(api('/billing/topup'), { amountCents: Math.round(Number(amount) * 100) });
      window.location.assign(url);
    } catch (err) {
      setProblem(errorMessage(err));
      setBusy(false);
    }
  }
  const data = billing.data;
  return <>
    <PageHeader title="Billing" />
    {success && <p role="status" className="mb-4 rounded-sm bg-green-soft p-3">Payment received. Credits appear in a few seconds.</p>}
    {(problem || billing.message) && <p role="alert" className="mb-4 text-red-text">{problem || billing.message}</p>}
    <Card title="Available credit"><p className="heading-32 tabular">{dollars(data?.balanceCents ?? org.balance_cents)}</p></Card>
    {owner && org.status === 'active' && <Card title="Buy credits" className="mt-5">
      <form onSubmit={checkout} className="flex max-w-xl flex-col gap-4">
        <div className="flex flex-wrap gap-2">{config.topUp.presets.map((cents) =>
          <Button key={cents} size="sm" aria-pressed={Number(amount) * 100 === cents} variant={Number(amount) * 100 === cents ? 'primary' : 'secondary'} onClick={() => setAmount(String(cents / 100))}>{dollars(cents)}</Button>)}</div>
        <Field label="Amount in USD" hint={dollars(config.topUp.min) + ' to ' + dollars(config.topUp.max)}>
          {(props) => <Input {...props} type="number" min={config.topUp.min / 100} max={config.topUp.max / 100} step=".01" required value={amount} onChange={(e) => setAmount(e.target.value)} />}
        </Field>
        <Button variant="primary" className="self-start" type="submit" loading={busy}>Continue to Stripe</Button>
      </form>
    </Card>}
    <h2 className="mt-6 mb-3 heading-16">Transaction history</h2>
    <Table rows={data?.ledger || []} loading={!data && !billing.message} empty="No transactions yet." columns={[
      { key: 'created_at', header: 'Date', render: (r) => absoluteTime(r.created_at) },
      { key: 'kind', header: 'Type' }, { key: 'campaign_name', header: 'Campaign' },
      { key: 'note', header: 'Note' }, { key: 'amount_cents', header: 'Amount', align: 'right', render: (r) => dollars(r.amount_cents) },
    ]} footer={(cursor || data?.nextCursor) && <div className="flex gap-2">
      <Button size="sm" disabled={!cursor} onClick={() => setCursors(cursors.slice(0, -1))}>Newer</Button>
      <Button size="sm" disabled={!data?.nextCursor} onClick={() => setCursors([...cursors, data.nextCursor])}>Older</Button>
    </div>} />
    {owner && <><h2 className="mt-6 mb-3 heading-16">Receipts</h2>
      {receipts.message && <p role="alert">{receipts.message}</p>}
      <Table rows={receipts.data?.receipts || []} empty="No receipts yet." loading={data?.hasStripeCustomer && !receipts.data && !receipts.message}
        columns={[{ key: 'created', header: 'Date', render: (r) => absoluteTime(r.created) },
          { key: 'amountCents', header: 'Paid', render: (r) => dollars(r.amountCents) },
          { key: 'receiptUrl', header: 'Receipt', render: (r) => <a href={r.receiptUrl} target="_blank" rel="noopener noreferrer" className="underline">Open receipt</a> }]} /></>}
  </>;
}

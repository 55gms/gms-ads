import { useState } from 'react';
import { errorMessage, http } from '../../lib/api.js';
import { useSearchParams } from 'react-router';
import { num, pct, timezone } from '../../lib/format.js';
import { buckets, rangeParams, readRange, resolveRange, writeRange } from '../../lib/range.js';
import { Button } from '../../ui/Button.jsx';
import { LineChart } from '../../ui/Chart.jsx';
import { DateRangePicker } from '../../ui/DateRangePicker.jsx';
import { Select } from '../../ui/Field.jsx';
import { Card, PageHeader } from '../../ui/Misc.jsx';
import { Table } from '../../ui/Table.jsx';
import { dollars, useOrgApi } from '../session.js';
import { useRead } from '../useRead.js';

const series = [
  { key: 'impressions', label: 'Impressions', color: 'var(--ds-blue)' },
  { key: 'clicks', label: 'Clicks', color: 'var(--ds-purple)' },
  { key: 'spendCents', label: 'Spend (¢)', color: 'var(--ds-green)' },
];
const metrics = [
  { key: 'impressions', header: 'Impressions', align: 'right', render: (r) => num(r.impressions) },
  { key: 'clicks', header: 'Clicks', align: 'right', render: (r) => num(r.clicks) },
  { key: 'ctr', header: 'CTR', align: 'right', render: (r) => pct(r.ctr) },
];

export default function Reports() {
  const api = useOrgApi();
  const [params, setParams] = useSearchParams();
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState('');
  const range = readRange(params);
  const resolved = resolveRange(range);
  const campaignId = params.get('campaignId') || '';
  const filters = new URLSearchParams({ ...rangeParams(resolved), granularity: resolved.granularity, tz: timezone() });
  if (campaignId) filters.set('campaignId', campaignId);
  const { data, message: error } = useRead(api('/stats?' + filters));
  const campaigns = useRead(api('/campaigns'));
  const byTime = new Map(data?.series.map((v) => [+new Date(v.t), v]));
  const points = data ? buckets(resolved).map((t) => ({ impressions: 0, clicks: 0, spendCents: 0, ...byTime.get(+t), t })) : [];
  async function downloadCsv() {
    setDownloading(true);
    setDownloadError('');
    try {
      const { data } = await http.get(api('/stats.csv?' + filters), { responseType: 'blob' });
      const url = URL.createObjectURL(data);
      const link = document.createElement('a');
      link.href = url;
      link.download = '55gms-advertiser-report.csv';
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setDownloadError(errorMessage(err, 'Could not download this report. Try again.'));
    } finally {
      setDownloading(false);
    }
  }
  return <>
    <PageHeader title="Reports" actions={<>
      <Select aria-label="Filter by campaign" value={campaignId} onChange={(e) => {
        const next = new URLSearchParams(params);
        if (e.target.value) next.set('campaignId', e.target.value); else next.delete('campaignId');
        setParams(next);
      }}>
        <option value="">All campaigns</option>
        {campaigns.data?.campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
      </Select>
      <DateRangePicker value={range} onChange={(r) => setParams(writeRange(params, r))} />
      <Button onClick={downloadCsv} loading={downloading}>Download CSV</Button>
    </>} />
    {(downloadError || error || campaigns.message) && <p role="alert" className="mb-4 text-red-text">{downloadError || error || campaigns.message}</p>}
    <Card title="Delivery and spend" description={resolved.label}>
      {data ? <LineChart points={points} series={series} granularity={resolved.granularity} rangeKey={filters.toString()} /> : <p>Loading report…</p>}
    </Card>
    <div className="mt-6 grid gap-6">
      <section><h2 className="mb-3 heading-16">By campaign</h2>
        <Table rows={data?.byCampaign || []} loading={!data && !error} empty="No campaign activity in this period." columns={[
          { key: 'name', header: 'Campaign' }, ...metrics, { key: 'spendCents', header: 'Spend', align: 'right', render: (r) => dollars(r.spendCents) },
        ]} /></section>
      <section><h2 className="mb-3 heading-16">By site</h2>
        <Table rows={data?.bySite || []} rowKey="domain" loading={!data && !error} empty="No site activity in this period."
          columns={[{ key: 'domain', header: 'Site' }, ...metrics]} /></section>
    </div>
  </>;
}

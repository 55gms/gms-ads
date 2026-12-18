import { AudioLines } from 'lucide-react';
import { useLoaderData, useNavigation, useSearchParams } from 'react-router';
import { api, get } from '../lib/api.js';
import { num, pct, short, timezone } from '../lib/format.js';
import { buckets, rangeParams, readRange, resolveRange, writeRange } from '../lib/range.js';
import { LineChart } from '../ui/Chart.jsx';
import { DateRangePicker } from '../ui/DateRangePicker.jsx';
import { Select } from '../ui/Field.jsx';
import { Card, EmptyState, PageHeader, StatCard } from '../ui/Misc.jsx';
import { Segmented } from '../ui/Tabs.jsx';
import { Table } from '../ui/Table.jsx';
import { AnalyticsTabs } from './VideoAnalytics.jsx';

const SERIES = [
  { key: 'starts', label: 'Plays', color: 'var(--ds-blue)' },
  { key: 'completes', label: 'Listened through', color: 'var(--ds-purple)' },
];
const LISTEN_THROUGH = { label: 'Listen-through rate', num: 'completes', den: 'starts' };
const BY = [
  { value: 'campaign', label: 'Campaign' },
  { value: 'domain', label: 'Domain' },
];

const rate = (n, d) => (d > 0 ? (n / d) * 100 : 0);

export async function audioAnalyticsLoader({ request }) {
  const sp = new URL(request.url).searchParams;
  const range = readRange(sp, '7d');
  const resolved = resolveRange(range);
  const campaignId = sp.get('campaignId') || '';
  const by = BY.some((b) => b.value === sp.get('by')) ? sp.get('by') : 'campaign';
  const params = { ...rangeParams(resolved), format: 'audio', ...(campaignId ? { campaignId } : {}), tz: timezone() };
  const [summary, series, breakdown, campaigns] = await Promise.all([
    get(api('/stats/video/summary'), params),
    get(api('/stats/video/timeseries'), { ...params, granularity: resolved.granularity }),
    get(api('/stats/video/breakdown'), { ...params, by }),
    get(api('/campaigns'), { include: 'paid' }),
  ]);
  const minute = (t) => Math.round(new Date(t).getTime() / 60_000);
  const byTime = new Map(series.points.map((p) => [minute(p.t), p]));
  const step = resolved.granularity === 'hour' ? 3_600_000 : 86_400_000;
  const points = buckets(resolved).map((t) => {
    const hit = byTime.get(minute(t));
    return { t, starts: hit?.starts || 0, completes: hit?.completes || 0, incomplete: t.getTime() + step > Date.now() };
  });
  return { range, resolved, campaignId, by, totals: summary.totals, points, rows: breakdown.rows, campaigns: campaigns.campaigns.filter((c) => c.formats?.includes('audio')) };
}

export function AudioAnalytics() {
  const { range, resolved, campaignId, by, totals: t, points, rows, campaigns } = useLoaderData();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigation = useNavigation();
  const loading = navigation.state === 'loading' && navigation.location?.pathname === '/analytics/audio';
  const setParam = (changes) => {
    const next = new URLSearchParams(searchParams);
    for (const [k, v] of Object.entries(changes)) (v ? next.set(k, v) : next.delete(k));
    setSearchParams(next, { replace: true });
  };

  return (
    <>
      <PageHeader
        title="Analytics"
        description="Audio ads between songs in 55GMS Music. An impression is counted when the ad starts playing; listen-through is the share of plays heard to the end."
        actions={<DateRangePicker key={JSON.stringify(range)} value={range} onChange={(next) => setSearchParams(writeRange(searchParams, next), { replace: true })} />}
      />
      <AnalyticsTabs active="audio" />

      <div className="mb-6 max-w-sm">
        <Select aria-label="Campaign" value={campaignId} onChange={(e) => setParam({ campaignId: e.target.value })}>
          <option value="">All audio campaigns</option>
          {campaigns.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Requests" loading={loading} value={t.requests} format={short} exact={`${num(t.requests)} breaks asked for an ad`} />
        <StatCard label="Fill rate" loading={loading} value={rate(t.fills, t.requests)} format={pct} exact={`${num(t.fills)} of ${num(t.requests)} requests`} />
        <StatCard label="Plays" loading={loading} value={t.starts} format={short} exact={`${num(t.starts)} ads started playing (impressions)`} />
        <StatCard label="Listen-through rate" loading={loading} value={rate(t.completes, t.starts)} format={pct} exact={`${num(t.completes)} of ${num(t.starts)} plays`} />
      </div>
      <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-3 rounded-md border border-gray-400 px-4 py-3 copy-13 md:grid-cols-4">
        {[
          ['Quartiles', `${num(t.q1)} / ${num(t.midpoints)} / ${num(t.q3)}`, '25 / 50 / 75%'],
          ['Companion clicks', num(t.clicks), `${pct(rate(t.clicks, t.starts))} of plays`],
          ['Errors', num(t.errors), `${pct(rate(t.errors, t.starts + t.errors))} of plays`],
          ['Completes', num(t.completes), 'heard to the end'],
        ].map(([label, value, note]) => (
          <div key={label}>
            <dt className="text-gray-900">{label}</dt>
            <dd className="font-mono tabular">{value}</dd>
            <dd className="copy-12 text-gray-700">{note}</dd>
          </div>
        ))}
      </dl>

      <Card title="Plays and listen-throughs" description={`${resolved.label} · the current ${resolved.granularity} is still filling and is drawn dashed`} className="mt-6">
        <LineChart points={points} granularity={resolved.granularity} rangeKey={JSON.stringify([range, campaignId])} series={SERIES} ratio={LISTEN_THROUGH} drawIn />
      </Card>

      <div className="mt-8 mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="heading-16">Breakdown</h2>
        <Segmented label="Group by" size="sm" value={by} options={BY} onChange={(value) => setParam({ by: value })} />
      </div>
      <Table
        caption="Audio ad events by group"
        loading={loading}
        rows={rows.map((r) => ({ ...r, id: `${r.key}` }))}
        columns={[
          { key: 'label', header: BY.find((b) => b.value === by).label, render: (r) => r.label },
          { key: 'requests', header: 'Requests', align: 'right', render: (r) => num(r.requests) },
          { key: 'starts', header: 'Plays', align: 'right', render: (r) => num(r.starts) },
          { key: 'listen', header: 'Listen-through', align: 'right', render: (r) => pct(rate(r.completes, r.starts)) },
          { key: 'clicks', header: 'Companion clicks', align: 'right', render: (r) => num(r.clicks) },
          { key: 'errors', header: 'Errors', align: 'right', render: (r) => num(r.errors) },
        ]}
        empty={<EmptyState icon={AudioLines} title="No audio ad events in this range" description="Events appear once listeners hear audio ads in 55GMS Music." />}
      />
    </>
  );
}

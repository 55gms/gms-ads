import { Check, ExternalLink, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { useLoaderData, useRevalidator } from 'react-router';
import SlotPreview from '../advertise/components/SlotPreview.jsx';
import { AudioPreview } from '../advertise/components/AudioPreview.jsx';
import { api, errorMessage, get, invalidate, post } from '../lib/api.js';
import { absoluteTime } from '../lib/format.js';
import { useCanWrite } from '../lib/session.js';
import { toast } from '../lib/stores.js';
import { Badge } from '../ui/Badge.jsx';
import { Button } from '../ui/Button.jsx';
import { Field, Textarea } from '../ui/Field.jsx';
import { Card, PageHeader, RelativeTime } from '../ui/Misc.jsx';

export const reviewLoader = () => get(api('/review'));

function Destination({ href }) {
  if (!href || !href.startsWith('https://')) return <span>{href || '—'}</span>;
  return <a href={href} target="_blank" rel="noopener noreferrer" className="break-all text-blue-text underline underline-offset-2">{href}<ExternalLink size={13} className="ml-1 inline" aria-hidden="true" /></a>;
}

function Organization({ org }) {
  return <aside className="rounded-md border border-gray-400 bg-background-200 p-3 copy-13">
    <div className="flex flex-wrap items-center gap-2"><strong>{org.name}</strong>{!org.reviewed_at && <Badge tone="amber">First review</Badge>}{org.status === 'suspended' && <Badge tone="red">Suspended</Badge>}</div>
    <p className="mt-1"><Destination href={org.website} /></p>
    <p className="mt-1 text-gray-900">Created <RelativeTime value={org.created_at} />{org.reviewed_at && ` · First approved ${absoluteTime(org.reviewed_at)}`}</p>
    {org.handles.length > 0 && <p className="mt-1 break-words text-gray-900">{org.handles.map((h) => `@${h}`).join(', ')}</p>}
  </aside>;
}

function Decision({ item, collection }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const revalidator = useRevalidator();
  const decide = async (decision) => {
    if (busy) return;
    setBusy(true);
    try {
      await post(api(`/review/${collection}/${item.id}`), { decision, note: note.trim(), reviewedVersion: item.review_version });
      await revalidator.revalidate();
      toast.success('Review decision saved');
    } catch (err) {
      toast.error(errorMessage(err));
      if (err.response?.status === 409) { invalidate(); await revalidator.revalidate(); }
    } finally { setBusy(false); }
  };
  return <div className="mt-4 space-y-3 border-t border-gray-400 pt-4">
    <Field label="Note to advertiser" hint="Required when rejecting or requesting changes.">{(p) => <Textarea {...p} value={note} rows={2} maxLength={2000} onChange={(e) => setNote(e.target.value)} />}</Field>
    <div className="flex flex-wrap gap-2">
      <Button variant="primary" icon={Check} disabled={busy || (item.kind === 'video' && item.video_status !== 'ready') || (item.kind === 'audio' && item.audio?.status !== 'ready')} onClick={() => decide('approve')}>Approve</Button>
      <Button disabled={busy || !note.trim()} onClick={() => decide('changes')}>Request changes</Button>
      <Button variant="error" disabled={busy || !note.trim()} onClick={() => decide('reject')}>Reject</Button>
    </div>
  </div>;
}

function ReviewItem({ collection, item, canWrite }) {
  const campaign = collection === 'campaigns';
  const creatives = campaign ? item.creatives : [item];
  return <Card title={item.name || item.title || item.alt_text || `${item.width}×${item.height} creative`}>
    <div className="grid min-w-0 gap-4 md:grid-cols-[minmax(0,1fr)_minmax(180px,30%)]">
      <div className="min-w-0 space-y-3">
        {campaign && <dl className="grid gap-2 copy-13">
          <div><dt className="font-medium">Current destination</dt><dd><Destination href={item.click_url} /></dd></div>
          {item.pending_click_url && <div><dt className="font-medium text-amber-text">Proposed destination</dt><dd><Destination href={item.pending_click_url} /></dd></div>}
          {!!item.review_flags?.length && <div><dt className="font-medium">Automated checks</dt><dd>{item.review_flags.map((flag) => <Badge key={flag} tone="amber">{flag === 'safe_browsing_unchecked' ? 'Safe Browsing unchecked' : flag.replaceAll('_', ' ')}</Badge>)}</dd></div>}
        </dl>}
        {creatives.map((creative) => <div key={creative.id}>
          {creative.kind === 'audio' ? <AudioPreview audio={creative.audio} title={creative.title} /> : creative.kind === 'video' && !creative.preview ? <p className="copy-13 text-gray-900">Video preview unavailable · {creative.video_status}</p> : <SlotPreview creative={creative} />}
        </div>)}
      </div>
      <div><Organization org={item.org} /></div>
    </div>
    {canWrite && <Decision item={item} collection={collection} />}
  </Card>;
}

export function Review() {
  const data = useLoaderData();
  const canWrite = useCanWrite();
  const revalidator = useRevalidator();
  return <>
    <PageHeader title="Review queue" actions={<Button icon={RefreshCw} disabled={revalidator.state === 'loading'} onClick={() => { invalidate(); revalidator.revalidate(); }}>Refresh</Button>} />
    <div className="space-y-8">{['campaigns', 'creatives'].map((collection) => <section key={collection}>
      <h2 className="mb-3 flex items-center gap-2 heading-20">{collection === 'campaigns' ? 'Campaigns' : 'Creatives'} <Badge>{data[collection].length}</Badge></h2>
      <div className="space-y-3">{data[collection].map((item) => <ReviewItem key={`${item.id}-${item.review_version || ''}`} collection={collection} item={item} canWrite={canWrite} />)}</div>
      {!data[collection].length && <p className="rounded-md border border-gray-400 p-4 copy-14 text-gray-900">No {collection} awaiting review.</p>}
    </section>)}</div>
  </>;
}

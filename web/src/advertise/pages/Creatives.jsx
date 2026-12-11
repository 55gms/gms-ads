import { useEffect, useState } from 'react';
import { errorMessage } from '../../lib/api.js';
import { bytes } from '../../lib/format.js';
import { Button } from '../../ui/Button.jsx';
import { Select } from '../../ui/Field.jsx';
import { Card, PageHeader } from '../../ui/Misc.jsx';
import DropZone from '../components/DropZone.jsx';
import ReviewBadge from '../components/ReviewBadge.jsx';
import SlotPreview from '../components/SlotPreview.jsx';
import { useOrg, useOrgApi } from '../session.js';
import { useRead } from '../useRead.js';

export default function Creatives() {
  const org = useOrg();
  const api = useOrgApi();
  const { data, error, refresh } = useRead(api('/creatives'));
  const [status, setStatus] = useState('');
  const all = data?.creatives || [];
  const visible = all.filter((item) => !status || item.review_status === status);
  const processing = all.some((item) => ['uploaded', 'processing'].includes(item.video_status));
  useEffect(() => {
    if (!processing) return;
    const timer = setInterval(refresh, 15000);
    return () => clearInterval(timer);
  }, [processing, refresh]);
  return <>
    <PageHeader title="Creative library" actions={<Select aria-label="Filter by review status" value={status} onChange={(event) => setStatus(event.target.value)}>
      <option value="">All reviews</option><option value="in_review">In review</option><option value="approved">Approved</option>
      <option value="changes_requested">Changes requested</option><option value="rejected">Rejected</option>
    </Select>} />
    {org.role !== 'viewer' && org.status === 'active' && <DropZone onUploaded={refresh} />}
    {error && <p role="alert" className="mt-4 copy-14 text-red-text">{errorMessage(error)} <Button size="sm" onClick={refresh}>Retry</Button></p>}
    {!data && !error && <p role="status" className="py-6 copy-14">Loading creatives…</p>}
    {data && !visible.length && <p className="py-6 copy-14 text-gray-900">{status ? 'No creatives with this review status.' : 'Your organization has no uploaded creatives yet.'}</p>}
    <div className="mt-6 grid items-start gap-4 md:grid-cols-2 xl:grid-cols-3">
      {visible.map((item) => <Card key={item.id}><SlotPreview creative={item} />
        <div className="mt-3 flex flex-wrap items-start justify-between gap-2">
          <h2 className="heading-16 break-words">{item.title || item.alt_text || `${item.width}×${item.height} banner`}</h2><ReviewBadge status={item.review_status} note={item.review_note} />
        </div>
        <p className="mt-1 copy-13 text-gray-900">{item.mime} · {bytes(item.bytes)}{item.width > 0 && ` · ${item.width}×${item.height}`}</p>
        {item.review_note && <p className="mt-2 copy-13">{item.review_note}</p>}
        {item.error && <p className="mt-2 copy-13 text-red-text">{item.error}</p>}
        {!!item.campaigns?.length && <p className="mt-2 copy-13 text-gray-900">Used in {item.campaigns.map((campaign) => campaign.name).join(', ')}</p>}
      </Card>)}
    </div>
  </>;
}

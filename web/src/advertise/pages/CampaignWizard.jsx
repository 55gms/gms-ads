import { useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { errorMessage, fieldErrors, patch, post } from '../../lib/api.js';
import { FORMAT_LABELS } from '../../lib/campaign.js';
import { absoluteTime, fromLocalInput, num, timezone, toLocalInput } from '../../lib/format.js';
import { useDebounced } from '../../lib/hooks.js';
import { toast } from '../../lib/stores.js';
import { Button } from '../../ui/Button.jsx';
import { Checkbox, RadioGroup } from '../../ui/Controls.jsx';
import { Field, Input } from '../../ui/Field.jsx';
import { Card, PageHeader } from '../../ui/Misc.jsx';
import DropZone from '../components/DropZone.jsx';
import { AudioPreview } from '../components/AudioPreview.jsx';
import ReviewBadge from '../components/ReviewBadge.jsx';
import SlotPreview from '../components/SlotPreview.jsx';
import { advertiserApi, dollars, useAdvertiser, useOrg, useOrgApi } from '../session.js';
import { useRead } from '../useRead.js';

const steps = ['Basics', 'Formats & creatives', 'Sites & schedule', 'Budget', 'Review'];
const common = ['728×90', '300×250', '320×50'];
const usdInput = (cents) => cents == null ? '' : (Number(cents) / 100).toFixed(2);
const cents = (value) => value === '' ? null : Math.round(Number(value) * 100);

function initial(campaign) {
  return {
    name: campaign?.name || '', clickUrl: campaign?.pending_click_url || campaign?.click_url || '',
    formats: campaign?.formats || ['banner'], creativeIds: campaign?.creative_ids || [],
    targetingMode: campaign?.targeting_mode || 'all', domainIds: campaign?.domain_ids || [],
    start: toLocalInput(campaign?.starts_at), end: toLocalInput(campaign?.ends_at),
    budget: usdInput(campaign?.budget_cents), daily: usdInput(campaign?.daily_budget_cents),
  };
}

function payload(form) {
  return {
    name: form.name.trim(), clickUrl: form.clickUrl.trim(), formats: form.formats, creativeIds: form.creativeIds,
    targetingMode: form.targetingMode, domainIds: form.targetingMode === 'all' ? [] : form.domainIds,
    startsAt: fromLocalInput(form.start), endsAt: fromLocalInput(form.end), budgetCents: cents(form.budget), dailyBudgetCents: cents(form.daily),
  };
}

function includesFormat(item, formats) {
  if (item.kind === 'audio') return formats.includes('audio');
  return item.kind === 'video' ? item.placements?.some((format) => formats.includes(format)) : formats.includes('banner');
}

function Editor({ campaign, creativeData, siteData, refreshLibrary }) {
  const org = useOrg();
  const api = useOrgApi();
  const { config } = useAdvertiser();
  const navigate = useNavigate();
  const approved = campaign?.review_status === 'approved';
  const priceLocked = approved || campaign?.review_status === 'in_review';
  const readOnly = org.role === 'viewer' || org.status !== 'active' || campaign?.review_status === 'in_review';
  const [form, setForm] = useState(() => initial(campaign));
  const [step, setStep] = useState(readOnly ? 4 : 0);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [problems, setProblems] = useState([]);
  const saved = useRef({ id: campaign?.id, fields: campaign && payload(initial(campaign)) });
  const set = (key, value) => setForm((prev) => ({ ...prev, [key]: value }));
  const toggle = (key, value, on) => setForm((prev) => ({ ...prev, [key]: on ? [...new Set([...prev[key], value])] : prev[key].filter((entry) => entry !== value) }));
  // Audio campaigns are audio-only: picking audio clears the other formats, and the reverse.
  const toggleFormat = (value, on) => setForm((prev) => ({
    ...prev,
    formats: !on ? prev.formats.filter((entry) => entry !== value) : value === 'audio' ? ['audio'] : [...new Set([...prev.formats.filter((entry) => entry !== 'audio'), value])],
  }));
  const selected = creativeData.filter((item) => form.creativeIds.includes(item.id));
  const missing = common.filter((size) => !selected.some((item) => item.kind === 'image' && `${item.width}×${item.height}` === size));
  const amount = cents(form.budget);
  const needsEstimate = !priceLocked && [3, 4].includes(step) && amount > 0 && form.formats.length > 0;
  const estimateUrl = needsEstimate ? api('/campaigns/estimate?') + new URLSearchParams({ formats: form.formats.join(','), budgetCents: String(amount) }) : null;
  const delayed = useDebounced(estimateUrl);
  const estimate = useRead(delayed);
  const rate = priceLocked ? Number(campaign.cpm_cents) : delayed === estimateUrl && estimate.data?.cpmCents;
  const max = priceLocked ? Math.floor(amount * 1000 / rate) : estimate.data?.maxImpressions;
  const estimateText = rate && amount > 0 ? `Up to ${num(max)} impressions at ${dollars(rate)} CPM` : '';
  const campaignsUrl = '/advertise/campaigns?org=' + org.id;
  const selectedHosts = siteData.filter((site) => form.domainIds.includes(site.id)).map((site) => site.hostname);
  const sitesLabel = form.targetingMode === 'all' ? 'All enabled sites' : (form.targetingMode === 'include' ? 'Only ' : 'All except ') + (selectedHosts.join(', ') || '—');
  const validation = () => {
    if (step === 1 && !form.formats.length) return 'Select at least one format.';
    if (step === 2 && form.targetingMode !== 'all' && !form.domainIds.length) return 'Select at least one site.';
    if (step === 2 && form.start && form.end && form.end <= form.start) return 'Set the end after the start.';
    return null;
  };

  async function persist(submit) {
    if (busy || uploading || readOnly) return;
    setBusy(true);
    setProblems([]);
    try {
      const fields = payload(form);
      if (!saved.current.id) {
        const { campaign: created } = await post(api('/campaigns'), fields);
        saved.current = { id: created.id, fields };
      } else {
        const changed = Object.fromEntries(Object.entries(fields).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(saved.current.fields[key])));
        if (Object.keys(changed).length) await patch(api('/campaigns/' + saved.current.id), changed);
        saved.current.fields = fields;
      }
      if (submit && !approved) await post(api('/campaigns/' + saved.current.id + '/submit'));
      toast.success(approved ? 'Campaign updated' : submit ? 'Campaign submitted for review' : 'Draft saved');
      await navigate(campaignsUrl);
    } catch (error) {
      const issues = error.response?.data?.problems || Object.values(fieldErrors(error));
      setProblems(issues.length ? issues : [errorMessage(error)]);
    } finally {
      setBusy(false);
    }
  }
  function advance(event) {
    event.preventDefault();
    if (uploading || busy) return;
    if (step === 4) return persist(true);
    const issue = validation();
    if (issue) return setProblems([issue]);
    setProblems([]);
    setStep((n) => n + 1);
  }
  const formatNames = form.formats.map((format) => FORMAT_LABELS[format]).join(', ');
  return <>
    <PageHeader title={campaign ? campaign.name : 'Create campaign'} actions={<Button as={Link} to={campaignsUrl}>Back to campaigns</Button>} />
    {campaign && <div className="mb-4 space-y-2"><ReviewBadge status={campaign.review_status} note={campaign.review_note} />
      {campaign.review_note && <p className="copy-14">{campaign.review_note}</p>}
      {approved && <p className="copy-14 text-gray-900">A new destination needs approval. The current URL keeps serving during review. New creatives can serve once approved.</p>}
      {campaign.pending_click_url && <p className="break-all copy-13">Current destination · {campaign.click_url}<br />Pending review · {campaign.pending_click_url}</p>}
    </div>}
    <ol aria-label="Campaign editor steps" className="mb-6 flex flex-wrap gap-x-4 gap-y-2">
      {steps.map((name, index) => <li key={name}><button type="button" aria-current={index === step ? 'step' : undefined}
        className={'rounded-sm py-1 copy-13 ' + (step === index ? 'font-semibold underline underline-offset-4' : 'text-gray-900')}
        disabled={busy || uploading || (!readOnly && index > step)} onClick={() => { setProblems([]); setStep(index); }}>{index + 1}. {name}</button></li>)}
    </ol>
    <Card title={steps[step]}><form onSubmit={advance}>
      <fieldset disabled={readOnly || busy} className="min-w-0 space-y-5">
        {step === 0 && <>
          <Field label="Campaign name">{(props) => <Input {...props} required maxLength={120} value={form.name} onChange={(event) => set('name', event.target.value)} />}</Field>
          <Field label="Click destination" hint="Enter the HTTPS page visitors should reach.">{(props) => <Input {...props} required type="url" pattern="https://.*" placeholder="https://" value={form.clickUrl} onChange={(event) => set('clickUrl', event.target.value)} />}</Field>
        </>}
        {step === 1 && <>
          <fieldset className="flex flex-wrap gap-4"><legend className="pb-2 copy-13 font-medium">Ad formats</legend>
            {Object.entries(FORMAT_LABELS).filter(([value]) => value === 'banner' || form.formats.includes(value) || (value === 'audio' ? config.audio?.enabled : config.video.enabled)).map(([value, label]) =>
              <Checkbox key={value} disabled={approved || readOnly} checked={form.formats.includes(value)} onChange={(on) => toggleFormat(value, on)}>{label}</Checkbox>)}
          </fieldset>
          {form.formats.includes('audio') && <p className="copy-13 text-gray-900">Audio ads play between songs in 55GMS Music, at most once per 15 minutes of listening, and cannot be skipped. They run alone, without other formats. Listeners can click only when the ad has a companion image; set one in the creative library.</p>}
          {!readOnly && <DropZone onBusy={setUploading} onUploaded={(item) => { toggle('creativeIds', item.id, true); refreshLibrary(); }} />}
          {form.formats.includes('banner') && missing.length > 0 && <p className="copy-13 text-gray-900">Missing common sizes · {missing.join(', ')}</p>}
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {creativeData.filter((item) => includesFormat(item, form.formats) || form.creativeIds.includes(item.id)).map((item) => <div key={item.id} className="space-y-2">
              {item.kind === 'audio' ? <AudioPreview audio={{ ...item.audio, duration_seconds: item.duration_seconds }} title={item.title} /> : <SlotPreview creative={item} />}<Checkbox checked={form.creativeIds.includes(item.id)} onChange={(on) => toggle('creativeIds', item.id, on)}>{item.title || item.alt_text || `${item.width}×${item.height} banner`}</Checkbox>
              <div><ReviewBadge status={item.review_status} note={item.review_note} /></div>
            </div>)}
          </div>
        </>}
        {step === 2 && <>
          <RadioGroup label="Run on" value={form.targetingMode} onChange={(value) => set('targetingMode', value)} options={[
            { value: 'all', label: 'All enabled sites' }, { value: 'include', label: 'Only selected sites' }, { value: 'exclude', label: 'All except selected sites' },
          ]} />
          {form.targetingMode !== 'all' && <fieldset className="grid gap-2"><legend className="mb-2 copy-13 font-medium">Sites</legend>
            {!siteData.length && <p className="copy-13 text-gray-900">No enabled sites available.</p>}
            {siteData.map((site) => <Checkbox key={site.id} checked={form.domainIds.includes(site.id)} onChange={(on) => toggle('domainIds', site.id, on)}>{site.hostname}</Checkbox>)}
          </fieldset>}
          <div className="grid gap-4 sm:grid-cols-2">{[['start', 'Start'], ['end', 'End']].map(([key, label]) => <Field key={key} label={label} optional hint={timezone()}>{(props) =>
            <Input {...props} type="datetime-local" value={form[key]} onChange={(event) => set(key, event.target.value)} />}</Field>)}</div>
        </>}
        {step === 3 && <>
          <div className="grid max-w-xl gap-4 sm:grid-cols-2">
            <Field label="Lifetime budget" hint="At least $10 to submit for review.">{(props) => <Input {...props} prefix="$" type="number" step="0.01" min={Math.max(10, Number(campaign?.spent_cents || 0) / 100)} required value={form.budget} onChange={(event) => set('budget', event.target.value)} />}</Field>
            <Field label="Daily budget" optional hint="At least $1, up to the lifetime budget.">{(props) => <Input {...props} prefix="$" type="number" step="0.01" min="1" max={form.budget || undefined} value={form.daily} onChange={(event) => set('daily', event.target.value)} />}</Field>
          </div>
          <p role="status" className="copy-14">{estimateText || (needsEstimate && !estimate.error ? 'Estimating delivery…' : '')}</p>
        </>}
        {step === 4 && <dl className="grid gap-3 copy-14">
          {[['Campaign', form.name], ['Destination', form.clickUrl], ['Formats', formatNames], ['Creatives', selected.map((item) => item.title || item.alt_text || `${item.width}×${item.height} banner`).join(', ')],
            ['Sites', sitesLabel], ['From', form.start ? absoluteTime(fromLocalInput(form.start)) : 'When active'], ['Until', form.end ? absoluteTime(fromLocalInput(form.end)) : 'No end date'],
            ['Lifetime budget', form.budget ? dollars(amount) : 'Unset'], ['Daily budget', form.daily ? dollars(cents(form.daily)) : 'No daily limit'],
            ['Delivery estimate', estimateText || 'Unavailable']].map(([name, value]) => <div key={name} className="grid gap-1 sm:grid-cols-[10rem_1fr]">
              <dt className="text-gray-900">{name}</dt><dd className="break-words">{value || 'None selected'}</dd></div>)}
        </dl>}
      </fieldset>
      {delayed && estimate.error && [3, 4].includes(step) && <p role="alert" className="mt-3 copy-13 text-red-text">{errorMessage(estimate.error, 'Could not load the delivery estimate.')}</p>}
      {!!problems.length && <ul role="alert" className="mt-4 list-disc space-y-1 pl-5 copy-14 text-red-text">{problems.map((issue) => <li key={issue}>{issue}</li>)}</ul>}
      <div className="mt-6 flex flex-wrap items-center justify-end gap-2 border-t border-gray-400 pt-4">
        {step > 0 && <Button disabled={busy || uploading} onClick={() => { setStep((n) => n - 1); setProblems([]); }}>Back</Button>}
        {!readOnly && !approved && <Button variant="tertiary" disabled={busy || uploading || !form.name.trim() || !form.clickUrl.trim()} onClick={() => persist(false)}>Save draft</Button>}
        {(!readOnly || step < 4) && <Button variant="primary" type="submit" loading={busy} disabled={uploading}>{step < 4 ? 'Continue' : approved ? 'Save changes' : 'Submit for review'}</Button>}
      </div>
    </form></Card>
  </>;
}

export default function CampaignWizard() {
  const { id } = useParams();
  const org = useOrg();
  const api = useOrgApi();
  const detail = useRead(id ? api('/campaigns/' + id) : null);
  const creatives = useRead(api('/creatives'));
  const sites = useRead(advertiserApi('/sites'));
  const failed = [detail, creatives, sites].find((r) => r.error);
  if (!id && (org.role === 'viewer' || org.status !== 'active')) return <PageHeader title="Campaign creation unavailable" description="An active organization and a manager or owner role are required." />;
  if (failed) return <div className="space-y-3 py-6"><p role="alert">{errorMessage(failed.error)}</p><Button onClick={failed.refresh}>Retry</Button></div>;
  if (!creatives.data || !sites.data || (id && !detail.data)) return <p role="status" className="py-6 copy-14">Loading campaign editor…</p>;
  return <Editor key={id || 'new'} campaign={detail.data?.campaign} creativeData={creatives.data.creatives} refreshLibrary={creatives.refresh} siteData={sites.data.sites} />;
}

import { AudioLines, CircleAlert, Ellipsis, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { useLoaderData, useRevalidator } from 'react-router';
import { api, del, errorMessage, fieldErrors, get, http, invalidate, patch } from '../lib/api.js';
import { bytes } from '../lib/format.js';
import { useCanWrite } from '../lib/session.js';
import { toast } from '../lib/stores.js';
import { Badge } from '../ui/Badge.jsx';
import { Button, IconButton } from '../ui/Button.jsx';
import { Field, Input, Select } from '../ui/Field.jsx';
import { Menu } from '../ui/Floating.jsx';
import { EmptyState, PageHeader } from '../ui/Misc.jsx';
import { ConfirmModal, Modal } from '../ui/Overlay.jsx';
import { LibraryTabs } from './Videos.jsx';

const ACCEPT = 'audio/mpeg,audio/mp4,audio/x-m4a,audio/aac,audio/wav,audio/x-wav,audio/ogg,audio/opus,audio/flac,.mp3,.m4a,.aac,.wav,.ogg,.opus,.flac';
const COMPANION_SIZES = ['300x250', '250x250'];

const STATUS = {
  processing: { tone: 'amber', label: 'Processing' },
  ready: { tone: 'green', label: 'Ready' },
  failed: { tone: 'red', label: 'Failed' },
  archived: { tone: 'gray', label: 'Archived' },
};

const length = (s) => (s ? `0:${String(Math.round(s)).padStart(2, '0')}` : '—');

export async function audioLoader() {
  const [audio, campaigns, creatives] = await Promise.all([get(api('/audio')), get(api('/campaigns')), get(api('/creatives'))]);
  return {
    ...audio,
    // Only audio campaigns can serve audio ads.
    campaigns: campaigns.campaigns.filter((c) => c.formats?.includes('audio')),
    companions: creatives.creatives.filter((c) => COMPANION_SIZES.includes(c.size)),
  };
}

function CampaignSelect({ campaigns, ...props }) {
  return (
    <Select {...props}>
      <option value="">No campaign yet</option>
      {campaigns.map((c) => (
        <option key={c.id} value={c.id}>
          {c.name}
        </option>
      ))}
    </Select>
  );
}

function CompanionSelect({ companions, ...props }) {
  return (
    <Select {...props}>
      <option value="">No companion</option>
      {companions.map((c) => (
        <option key={c.id} value={c.id}>
          {c.size} · {c.alt_text || c.id.slice(0, 8)}
        </option>
      ))}
    </Select>
  );
}

function UploadModal({ open, onClose, campaigns, companions, limits, onDone }) {
  const inputRef = useRef(null);
  const empty = { title: '', campaignId: '', companionId: '' };
  const [file, setFile] = useState(null);
  const [form, setForm] = useState(empty);
  const [errors, setErrors] = useState({});
  const [progress, setProgress] = useState(null);

  const reset = () => {
    setFile(null);
    setForm(empty);
    setErrors({});
    setProgress(null);
  };
  const close = () => {
    if (progress != null) return;
    reset();
    onClose();
  };
  const pick = (f) => {
    if (!f) return;
    setErrors(f.size > limits.maxUploadBytes ? { file: `Audio files can be at most ${bytes(limits.maxUploadBytes)}` } : {});
    setFile(f);
    if (!form.title) setForm((prev) => ({ ...prev, title: f.name.replace(/\.[^.]+$/, '').slice(0, 120) }));
  };
  const submit = async (event) => {
    event.preventDefault();
    const next = {};
    if (!file) next.file = 'Choose an audio file';
    if (!form.title.trim()) next.title = 'Give the audio ad a title';
    setErrors(next);
    if (Object.keys(next).length) return;
    const body = new FormData();
    body.append('title', form.title.trim());
    if (form.campaignId) body.append('campaignId', form.campaignId);
    if (form.companionId) body.append('companionId', form.companionId);
    body.append('file', file);
    setProgress(0);
    try {
      // Normalizing takes a few seconds after the upload itself.
      await http.post(api('/audio'), body, { onUploadProgress: (e) => setProgress(e.total ? e.loaded / e.total : 0) });
      invalidate();
      toast.success('Uploaded and normalized');
      setProgress(null);
      reset();
      onDone();
      onClose();
    } catch (error) {
      setProgress(null);
      setErrors({ ...fieldErrors(error), file: errorMessage(error, 'Upload failed') });
    }
  };
  const busy = progress != null;
  return (
    <Modal
      open={open}
      onClose={close}
      title="Upload audio ad"
      description={`MP3, M4A, WAV, OGG, or FLAC up to ${bytes(limits.maxUploadBytes)}, ${limits.minSeconds} to 30 seconds. Loudness is matched to the music, so the ad is never louder than the songs.`}
      width="max-w-lg"
      footer={
        <>
          <Button onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="audio-upload" loading={busy}>
            Upload
          </Button>
        </>
      }
    >
      <form id="audio-upload" onSubmit={submit} noValidate className="flex flex-col gap-4">
        <div>
          <Button type="button" icon={AudioLines} onClick={() => inputRef.current?.click()} disabled={busy}>
            {file ? 'Choose another file' : 'Choose audio'}
          </Button>
          <input ref={inputRef} type="file" accept={ACCEPT} className="sr-only" tabIndex={-1} aria-label="Choose an audio file" onChange={(e) => pick(e.target.files[0])} />
          {file && (
            <p className="mt-2 font-mono copy-12 text-gray-900">
              {file.name} · {bytes(file.size)}
            </p>
          )}
          {errors.file && (
            <p role="alert" className="mt-1 copy-13 text-red-text">
              {errors.file}
            </p>
          )}
        </div>
        <Field label="Title" error={errors.title}>
          {(props) => <Input {...props} maxLength={120} value={form.title} disabled={busy} onChange={(e) => setForm({ ...form, title: e.target.value })} />}
        </Field>
        <Field label="Campaign" optional hint="Only audio campaigns are listed.">
          {(props) => <CampaignSelect {...props} campaigns={campaigns} value={form.campaignId} disabled={busy} onChange={(e) => setForm({ ...form, campaignId: e.target.value })} />}
        </Field>
        <Field label="Companion image" optional hint="A 300×250 or 250×250 image shown in the player while the ad plays. Without one, the ad has no click.">
          {(props) => <CompanionSelect {...props} companions={companions} value={form.companionId} disabled={busy} onChange={(e) => setForm({ ...form, companionId: e.target.value })} />}
        </Field>
        {busy && (
          <div role="progressbar" aria-label="Upload progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)} className="h-1.5 overflow-hidden rounded-full bg-gray-300">
            <div className="h-full origin-left bg-gray-1000" style={{ transform: `scaleX(${progress})` }} />
          </div>
        )}
      </form>
    </Modal>
  );
}

function EditModal({ audio, campaigns, companions, onClose, onDone }) {
  const [form, setForm] = useState(() => ({ title: audio.title, campaignId: audio.campaign_id || '', companionId: audio.companion?.id || '' }));
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState({});
  const submit = async (event) => {
    event.preventDefault();
    setSaving(true);
    try {
      await patch(api(`/audio/${audio.id}`), { title: form.title.trim(), campaignId: form.campaignId || null, companionId: form.companionId || null });
      toast.success('Saved audio ad');
      onDone();
      onClose();
    } catch (error) {
      setErrors(fieldErrors(error));
      toast.error(errorMessage(error));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal
      open
      onClose={onClose}
      title="Edit audio ad"
      width="max-w-lg"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="audio-edit" loading={saving}>
            Save
          </Button>
        </>
      }
    >
      <form id="audio-edit" onSubmit={submit} noValidate className="flex flex-col gap-4">
        <Field label="Title" error={errors.title}>
          {(props) => <Input {...props} maxLength={120} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />}
        </Field>
        <Field label="Campaign" optional>
          {(props) => <CampaignSelect {...props} campaigns={campaigns} value={form.campaignId} onChange={(e) => setForm({ ...form, campaignId: e.target.value })} />}
        </Field>
        <Field label="Companion image" optional error={errors.companionId}>
          {(props) => <CompanionSelect {...props} companions={companions} value={form.companionId} onChange={(e) => setForm({ ...form, companionId: e.target.value })} />}
        </Field>
      </form>
    </Modal>
  );
}

function AudioRow({ audio, canWrite, onEdit, onArchive, onUnarchive, onDelete }) {
  const meta = STATUS[audio.status] || STATUS.processing;
  return (
    <li className="flex flex-col gap-3 rounded-md border border-gray-400 p-3 sm:flex-row sm:items-center">
      <div className="grid size-16 shrink-0 place-items-center overflow-hidden rounded-sm bg-gray-100">
        {audio.companion ? <img src={audio.companion.imageUrl} alt="" loading="lazy" className="h-full w-full object-cover" /> : <AudioLines size={24} strokeWidth={1.25} aria-hidden="true" className="text-gray-700" />}
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate copy-14 font-medium">{audio.title}</p>
        <p className="truncate copy-13">{audio.campaign_name || <span className="text-gray-700">Unassigned</span>}</p>
        <p className="mt-1 flex flex-wrap items-center gap-1">
          <Badge tone={meta.tone}>{meta.label}</Badge>
          <span className="font-mono copy-12 text-gray-900">
            {length(audio.duration_seconds)} · {bytes(audio.bytes)}
            {audio.loudness_lufs != null ? ` · ${audio.loudness_lufs} LUFS` : ''}
          </span>
        </p>
        {audio.error && (
          <p className="mt-1 flex items-start gap-1 copy-13 text-red-text">
            <CircleAlert size={14} strokeWidth={1.5} aria-hidden="true" className="mt-0.5 shrink-0" /> {audio.error}
          </p>
        )}
      </div>
      {audio.status !== 'failed' && <audio controls preload="none" src={audio.src} className="h-9 w-full sm:w-72" aria-label={`Play ${audio.title}`} />}
      {canWrite && (
        <Menu
          label={`Actions for ${audio.title}`}
          trigger={(props) => <IconButton {...props} icon={Ellipsis} label={`Actions for ${audio.title}`} />}
          items={[
            { label: 'Edit', onSelect: onEdit },
            audio.status !== 'archived' && { label: 'Archive', onSelect: onArchive },
            audio.status === 'archived' && { label: 'Unarchive', onSelect: onUnarchive },
            { label: 'Delete', onSelect: onDelete, danger: true },
          ].filter(Boolean)}
        />
      )}
    </li>
  );
}

export function Audio() {
  const { audio, enabled, limits, campaigns, companions } = useLoaderData();
  const revalidator = useRevalidator();
  const canWrite = useCanWrite();
  const [uploadOpen, setUploadOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [deleting, setDeleting] = useState(null);

  const refresh = () => revalidator.revalidate();
  const action = (fn, done) => async () => {
    try {
      await fn();
      await refresh();
      if (done) toast.success(done);
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };

  return (
    <>
      <PageHeader
        title="Creatives"
        description="Audio ads play between songs in 55GMS Music, once per 15 minutes of listening. They cannot be skipped, and Premium listeners never hear them."
        actions={
          canWrite && (
            <Button variant="primary" icon={Upload} onClick={() => setUploadOpen(true)}>
              Upload audio
            </Button>
          )
        }
      />
      <LibraryTabs active="audio" />

      {!enabled && (
        <div className="mb-6 rounded-md border border-amber-border bg-amber-soft px-4 py-3 copy-14 text-amber-text">
          Audio ads are switched off, so nothing here serves yet. Uploads still work, so house ads can be ready first. Set <code className="font-mono">AUDIO_ADS_ENABLED=true</code> on the ad server to start serving.
        </div>
      )}

      {audio.length === 0 ? (
        <div className="rounded-md border border-gray-400 px-4 py-16">
          <EmptyState icon={AudioLines} title="No audio ads yet" description="Upload a 5 to 30 second clip. It is normalized to the music's loudness and encoded as AAC." />
        </div>
      ) : (
        <ul className="flex flex-col gap-3">
          {audio.map((item) => (
            <AudioRow
              key={item.id}
              audio={item}
              canWrite={canWrite}
              onEdit={() => setEditing(item)}
              onArchive={action(() => patch(api(`/audio/${item.id}`), { status: 'archived' }), 'Archived. It no longer serves.')}
              onUnarchive={action(() => patch(api(`/audio/${item.id}`), { status: 'active' }), 'Unarchived. It serves again.')}
              onDelete={() => setDeleting(item)}
            />
          ))}
        </ul>
      )}

      <UploadModal open={uploadOpen} onClose={() => setUploadOpen(false)} campaigns={campaigns} companions={companions} limits={limits} onDone={refresh} />
      {editing && <EditModal key={editing.id} audio={editing} campaigns={campaigns} companions={companions} onClose={() => setEditing(null)} onDone={refresh} />}
      <ConfirmModal
        open={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        onConfirm={action(() => del(api(`/audio/${deleting.id}`)), 'Deleted audio ad')}
        title="Delete audio ad"
        description="This removes the audio ad and its file. Its stats are kept. Archive instead if you may want it back."
        confirmLabel="Delete audio ad"
      />
    </>
  );
}

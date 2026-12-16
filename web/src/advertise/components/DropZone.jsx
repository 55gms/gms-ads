import { Upload } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { errorMessage, fieldErrors, post } from '../../lib/api.js';
import { bytes } from '../../lib/format.js';
import { tusUpload } from '../../lib/tus.js';
import { Button } from '../../ui/Button.jsx';
import { useAdvertiser, useOrgApi } from '../session.js';

const imageTypes = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif'];
const videoTypes = ['video/mp4', 'video/webm', 'video/quicktime', 'video/x-matroska', 'video/x-msvideo', 'video/mpeg', 'video/ogg', 'video/3gpp'];

function validate(file, config) {
  const video = videoTypes.includes(file.type);
  if (!video && !imageTypes.includes(file.type)) return 'Choose a supported image or video file.';
  if (video && !config.video.enabled) return 'Video uploads are disabled.';
  const limit = video ? config.video.maxUploadBytes : config.maxUploadBytes;
  if (!file.size || file.size > limit) return `Choose a nonempty file no larger than ${bytes(limit)}.`;
  return '';
}

export default function DropZone({ onUploaded, onBusy }) {
  const { config } = useAdvertiser();
  const api = useOrgApi();
  const input = useRef(null);
  const pending = useRef([]);
  const controllers = useRef(new Set());
  const localUrls = useRef([]);
  const [rows, setRows] = useState([]);
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    const active = controllers.current;
    const urls = localUrls.current;
    return () => {
      pending.current = [];
      active.forEach((controller) => controller.abort());
      urls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, []);

  function update(id, fields) {
    setRows((list) => list.map((row) => row.id === id ? { ...row, ...fields } : row));
  }
  async function upload({ id, file }, signal) {
    update(id, { state: 'Uploading' });
    const progress = (fraction) => update(id, { percent: Math.min(99, Math.round(fraction * 100)) });
    let creative;
    if (videoTypes.includes(file.type)) {
      const ticket = await post(api('/creatives/videos'), {
        title: file.name.slice(0, 120), fileSize: file.size, fileType: file.type,
      }, { signal });
      await tusUpload(file, ticket.upload, { signal, onProgress: progress });
      ({ creative } = await post(api('/creatives/videos/' + ticket.creative.id + '/complete'), {}, { signal }));
    } else {
      const data = new FormData();
      data.append('file', file);
      ({ creative } = await post(api('/creatives/upload'), data, {
        signal, onUploadProgress: ({ loaded, total }) => progress(loaded / (total || file.size)),
      }));
    }
    if (signal.aborted) return;
    update(id, { state: 'Uploaded', percent: 100, dimensions: creative.width > 0 ? `${creative.width}×${creative.height}` : 'Video processing' });
    onUploaded?.(creative);
  }
  function pump() {
    while (pending.current.length && controllers.current.size < 3) {
      const job = pending.current.shift();
      const controller = new AbortController();
      controllers.current.add(controller);
      upload(job, controller.signal).catch((err) => {
        if (!controller.signal.aborted) update(job.id, { state: 'Failed', error: Object.values(fieldErrors(err))[0] || errorMessage(err, err.message) });
      }).finally(() => {
        controllers.current.delete(controller);
        if (!controller.signal.aborted) {
          pump();
          if (!pending.current.length && !controllers.current.size) onBusy?.(false);
        }
      });
    }
  }
  function receive(files) {
    const additions = Array.from(files).map((file) => {
      const id = crypto.randomUUID();
      const error = validate(file, config);
      let url;
      if (!error) {
        pending.current.push({ id, file });
        if (imageTypes.includes(file.type)) {
          url = URL.createObjectURL(file);
          localUrls.current.push(url);
        }
      }
      return { id, name: file.name, percent: 0, state: error ? 'Failed' : 'Queued', url, error };
    });
    setRows((list) => [...list, ...additions]);
    if (pending.current.length) onBusy?.(true);
    pump();
  }

  return <section aria-label="Upload creatives">
    <div className={'flex flex-wrap items-center justify-between gap-3 rounded-md border border-dashed p-5 ' + (dragging ? 'border-blue bg-blue-soft' : 'border-gray-500 bg-background-200')}
      onDragOver={(event) => { event.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)}
      onDrop={(event) => { event.preventDefault(); setDragging(false); receive(event.dataTransfer.files); }}>
      <div><p className="heading-16">Drop creative files here</p>
        <p className="mt-1 copy-13 text-gray-900">PNG, JPEG, GIF, WebP, or AVIF up to {bytes(config.maxUploadBytes)}{config.video.enabled ? ` · Video up to ${bytes(config.video.maxUploadBytes)}` : ''}</p></div>
      <input hidden ref={input} type="file" multiple accept={[...imageTypes, ...(config.video.enabled ? videoTypes : [])].join(',')} onChange={(event) => { receive(event.target.files); event.target.value = ''; }} />
      <Button icon={Upload} onClick={() => input.current.click()}>Choose files</Button>
    </div>
    {rows.length > 0 && <ul className="mt-2 divide-y divide-gray-400">
      {rows.map((row) => <li key={row.id} className="flex items-center gap-3 py-2 copy-13">
        {row.url && <img src={row.url} alt="" className="max-h-10 w-12 object-contain" />}
        <div className="min-w-0 flex-1"><div className="break-words">{row.name}</div>
          <p role={row.error ? 'alert' : 'status'} className={row.error ? 'text-red-text' : 'text-gray-900'}>{row.error || [row.state, row.dimensions].filter(Boolean).join(' · ')}</p></div>
        {row.state === 'Uploading' && <progress aria-label={'Uploading ' + row.name} className="max-w-24" value={row.percent} max="100" />}
      </li>)}
    </ul>}
  </section>;
}

import { Gamepad2, Play } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../../ui/Button.jsx';

function Playback({ sources, label }) {
  const ref = useRef(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const player = ref.current;
    let active = true;
    let hls;
    if (sources.mp4) player.src = sources.mp4;
    else if (player.canPlayType('application/vnd.apple.mpegurl')) player.src = sources.hls;
    else {
      import('hls.js').then(({ default: Hls }) => {
        if (!active) return;
        if (!Hls.isSupported()) return setError('This browser cannot play the HLS preview.');
        hls = new Hls({ enableWorker: false });
        hls.on(Hls.Events.ERROR, (_, details) => {
          if (details.fatal) setError('The video preview could not load.');
        });
        hls.loadSource(sources.hls);
        hls.attachMedia(player);
      }).catch(() => { if (active) setError('Could not load the video player.'); });
    }
    return () => {
      active = false;
      hls?.destroy();
      player.removeAttribute('src');
      player.load();
    };
  }, [sources]);
  return <><video ref={ref} controls playsInline preload="metadata" poster={sources.poster} aria-label={label} onError={() => setError('The preview could not be played.')} className="h-auto w-full" />
    {error && <p role="alert" className="p-2 copy-13 text-red-text">{error}</p>}</>;
}

export default function SlotPreview({ creative }) {
  const [playing, setPlaying] = useState(false);
  const { kind, width, height, preview, title, image_url: imageUrl } = creative;
  return <div className="overflow-hidden rounded-sm border border-gray-400 bg-background-200">
    <div aria-hidden="true" className="flex items-center gap-1.5 border-b border-gray-400 px-3 py-1.5 copy-12 font-semibold text-gray-900"><Gamepad2 size={14} />55GMS</div>
    <div className="flex min-h-20 items-center justify-center p-2">
      {kind === 'video' ? <div className="relative max-w-full" style={{ width: width || 640 }}>
        {playing ? <Playback sources={preview} label={title || 'Video preview'} /> : preview?.mp4 || preview?.hls ?
          <div className="relative grid aspect-video place-items-center overflow-hidden rounded-sm bg-gray-200">
            {preview.poster && <img alt="" src={preview.poster} loading="lazy" className="absolute inset-0 h-full w-full object-contain" />}
            <Button size="sm" icon={Play} onClick={() => setPlaying(true)}>Preview video</Button>
          </div> : <p className="py-4 text-center copy-13 text-gray-900">Video {creative.video_status || 'processing'}</p>}
      </div> : <img src={imageUrl} width={width} height={height} alt={creative.alt_text || 'Banner preview'} loading="lazy" className="block h-auto max-w-full" />}
    </div>
  </div>;
}

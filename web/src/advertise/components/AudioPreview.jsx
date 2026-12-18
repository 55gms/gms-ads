import { AudioLines } from 'lucide-react';

// An audio ad as the listener meets it: the clip, its length, and the
// companion image shown in the player while it plays (if any).
export function AudioPreview({ audio, title }) {
  if (!audio) return <p className="copy-13 text-gray-900">Audio preview unavailable</p>;
  const seconds = Math.round(audio.durationSeconds ?? audio.duration_seconds ?? 0);
  return (
    <div className="flex flex-col gap-3 rounded-md border border-gray-400 p-3 sm:flex-row sm:items-center">
      <div className="grid size-[125px] shrink-0 place-items-center overflow-hidden rounded-sm bg-gray-100">
        {audio.companion ? (
          <img src={audio.companion.imageUrl} alt="Companion image" className="h-full w-full object-cover" />
        ) : (
          <AudioLines size={28} strokeWidth={1.25} aria-hidden="true" className="text-gray-700" />
        )}
      </div>
      <div className="min-w-0 flex-1">
        <audio controls preload="none" src={audio.src} className="w-full" aria-label={`Play ${title || 'audio ad'}`} />
        <p className="mt-2 copy-13 text-gray-900">
          {seconds ? `${seconds} seconds · ` : ''}
          {audio.companion ? `Companion ${audio.companion.width}×${audio.companion.height}, clickable` : 'No companion image, so no click'}
        </p>
      </div>
    </div>
  );
}

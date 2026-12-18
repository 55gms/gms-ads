// An audio ad between two songs, played through the music player's own
// <audio> element: that element may already play without a new gesture, in
// background tabs and on lock screens, which a second Audio() often may not.
// The ad cannot be skipped. Whatever happens, `done` resolves (never rejects)
// and the caller loads its next song.

const SESSION_TIMEOUT_MS = 3000;
const START_TIMEOUT_MS = 5000;
const REASONS = { premium: 1, too_soon: 1, disabled: 1 };
const QUARTILES = [
  [0.25, 'q1'],
  [0.5, 'midpoint'],
  [0.75, 'q3'],
];

// Outcome: 'completed' | 'no_fill' | 'premium' | 'too_soon' | 'disabled' | 'muted' | 'error' | 'aborted'
export function audioBreak(client, options) {
  const element = options && options.element;
  const onState = (options && options.onState) || function () {};
  let finish;
  const done = new Promise((resolve) => (finish = resolve));
  let settled = false;
  let aborted = false;
  let cleanup = function () {};
  let ev = null;

  function end(outcome, last) {
    if (settled) return;
    settled = true;
    cleanup();
    if (ev && outcome === 'error') element.pause();
    onState(null);
    // Tracking can finish in the background even if the network goes away.
    if (ev) {
      if (last) ev.push(last);
      ev.done().catch(() => {});
    }
    finish(outcome);
  }

  function abort() {
    if (settled) return;
    aborted = true;
    if (ev) {
      try {
        element.pause();
      } catch (_e) {
        /* already gone */
      }
    }
    end('aborted', ev ? 'close' : null);
  }

  if (!element || typeof element.play !== 'function') {
    finish('error');
    return { done, abort() {} };
  }
  // A muted player would hear nothing; no ad is asked for and the break stays due.
  if (element.muted || element.volume === 0) {
    finish('muted');
    return { done, abort() {} };
  }

  const timeout = new Promise((resolve) => setTimeout(() => resolve({ fill: false, reason: 'timeout' }), SESSION_TIMEOUT_MS));
  Promise.race([client.session({ format: 'audio' }), timeout]).then((s) => {
    if (aborted || settled) return;
    if (!s || !s.fill || !s.ad || !s.ad.src) {
      const reason = s && REASONS[s.reason] ? s.reason : 'no_fill';
      return end(reason);
    }
    play(s);
  }).catch(() => end('error'));

  function play(s) {
    ev = client.events(s.token);
    const duration = Number(s.ad.durationSeconds) || 0;
    const companion = s.ad.companion || null;
    const clickUrl = companion ? s.clickUrl || null : null;
    let started = false;
    let mutedSent = false;
    let next = 0;
    let lastState = -1;

    const state = () => {
      const total = Number.isFinite(element.duration) && element.duration > 0 ? element.duration : duration;
      const remaining = Math.max(0, Math.ceil(total - (element.currentTime || 0)));
      if (remaining === lastState) return;
      lastState = remaining;
      onState({ remaining, duration: total, companion, clickUrl });
    };

    const startTimer = setTimeout(() => end('error', 'error'), START_TIMEOUT_MS);
    let watch;
    let position = 0;
    function watchProgress() {
      clearTimeout(watch);
      if (!element.paused) watch = setTimeout(() => end('error', 'error'), START_TIMEOUT_MS);
    }
    const handlers = {
      pause() {
        clearTimeout(watch);
      },
      play() {
        if (started) watchProgress();
      },
      playing() {
        if (started) return;
        started = true;
        watchProgress();
        clearTimeout(startTimer);
        ev.push('impression');
        ev.push('start', 0);
        state();
      },
      timeupdate() {
        if (!started) return;
        if (element.currentTime > position) {
          position = element.currentTime;
          watchProgress();
        }
        state();
        const total = Number.isFinite(element.duration) && element.duration > 0 ? element.duration : duration;
        while (next < QUARTILES.length && total > 0 && element.currentTime >= total * QUARTILES[next][0]) {
          ev.push(QUARTILES[next][1], element.currentTime);
          next++;
        }
      },
      volumechange() {
        if (started && !mutedSent && (element.muted || element.volume === 0)) {
          mutedSent = true;
          ev.push('mute', element.currentTime);
        }
      },
      ended() {
        if (!started) return end('error', 'error');
        while (next < QUARTILES.length) ev.push(QUARTILES[next++][1], element.currentTime);
        end('completed', 'complete');
      },
      error() {
        end('error', 'error');
      },
    };
    cleanup = () => {
      clearTimeout(startTimer);
      clearTimeout(watch);
      for (const type in handlers) element.removeEventListener(type, handlers[type]);
    };
    for (const type in handlers) element.addEventListener(type, handlers[type]);

    // Shown before playback starts, so the player switches to the ad at once.
    onState({ remaining: Math.ceil(duration), duration, companion, clickUrl });
    element.src = s.ad.src;
    const p = element.play();
    if (p && typeof p.catch === 'function') p.catch(() => end('error', 'error'));
  }

  return { done, abort };
}

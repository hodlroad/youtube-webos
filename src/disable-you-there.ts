/**
 * Disables YouTube's "Continue watching?" auto-pause prompt.
 *
 * 1. YouTube TV reads the prompt from `messages[].youThereRenderer` of the
 *    player response, so it is pruned from every parsed JSON response.
 * 2. As a fallback, while a video is playing the last-activity timestamp
 *    (`window._lact`) is kept fresh so the idle timer never expires.
 *
 * Suppression is time-limited by `youThereMaxHours` (0 = no limit): once there
 * has been no remote input for that long, the prompt is no longer pruned and
 * the current video is paused, so a TV left on still stops eventually.
 */

import { configRead } from './config';
import { showNotification } from './ui';

type JSONReviver = Parameters<typeof JSON.parse>[1];

const HOUR_MS = 60 * 60 * 1000;

// Monotonic where available so wall-clock changes (e.g. NTP sync after boot)
// don't trigger the limit early. webOS 1 (Safari 7) lacks `performance.now`.
const now =
  typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? () => performance.now()
    : () => Date.now();

let lastInput = now();
let limitReached = false;

function onUserInput() {
  lastInput = now();
  limitReached = false;
}

// Capture phase on window so it runs before any handler that stops propagation
// (e.g. the options panel). Magic Remote clicks/scrolls count as input too.
for (const type of ['keydown', 'mousedown', 'wheel']) {
  window.addEventListener(type, onUserInput, true);
}

function isSuppressing() {
  if (!configRead('disableYouThere')) return false;

  const maxHours = Number(configRead('youThereMaxHours'));
  if (!(maxHours > 0)) return true; // 0 / invalid = no limit

  return now() - lastInput < maxHours * HOUR_MS;
}

function pruneYouThere(obj: unknown) {
  if (obj === null || typeof obj !== 'object') return;
  const messages = (obj as { messages?: unknown }).messages;
  if (!Array.isArray(messages)) return;

  const filtered = messages.filter(
    (m) => !(m !== null && typeof m === 'object' && 'youThereRenderer' in m)
  );
  if (filtered.length !== messages.length) {
    (obj as { messages: unknown[] }).messages = filtered;
    console.info('[you-there] Removed youThereRenderer');
  }
}

const originalParse = JSON.parse;

function jsonParse(str: string, reviver?: JSONReviver) {
  const res = originalParse(str, reviver) as unknown;

  if (!isSuppressing()) return res;

  pruneYouThere(res);
  if (res !== null && typeof res === 'object') {
    // Player response can also be nested inside a "next"/watch response.
    pruneYouThere((res as { playerResponse?: unknown }).playerResponse);
  }

  return res;
}

JSON.parse = jsonParse;

const w = window as unknown as { _lact?: number };

setInterval(() => {
  if (!configRead('disableYouThere')) return;

  const video = document.querySelector('video');
  const playing = !!video && !video.paused && !video.ended;

  if (isSuppressing()) {
    if (playing && typeof w._lact === 'number') {
      w._lact = Date.now();
    }
    return;
  }

  // Limit reached: the prompt for the current video was already pruned, so
  // pause it ourselves. Only once, until the next remote input.
  if (playing && !limitReached) {
    limitReached = true;
    video.pause();
    console.info('[you-there] No remote input for too long; paused playback');
    showNotification('Paused: no remote input for a while', 10_000);
  }
}, 60_000);

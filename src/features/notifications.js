const { Notification, shell } = require('electron');

const logger = require('../util/logger');
const settings = require('../settings/store');
const badge = require('./badge');
const windowManager = require('../windows/windowManager');
const chrome = require('../windows/chrome');

/**
 * Native OS notifications for chat messages and alerts.
 *
 * Two things make this better than the web notification the browser build
 * uses: clicking one lands on the right screen in the window the planner
 * already has open, and a burst of socket events cannot bury the desktop under
 * a hundred toasts — see the coalescing below.
 */

const RATE_LIMIT_WINDOW_MS = 10000;
const MAXIMUM_PER_WINDOW = 4;

/** @type {Map<string, {timestamps: number[], suppressed: number, timer: NodeJS.Timeout|null, latest: object|null}>} */
const buckets = new Map();

function bucketFor(kind) {
  if (!buckets.has(kind)) {
    buckets.set(kind, { timestamps: [], suppressed: 0, timer: null, latest: null });
  }
  return buckets.get(kind);
}

/**
 * Pure: does this notification kind pass the user's preferences?
 *
 * @param {string} kind 'chat' | 'alert' | string
 * @param {object} preferences
 * @param {boolean} isFocused whether an app window currently has focus
 */
function isAllowedByPreferences(kind, preferences, isFocused) {
  if (!preferences.nativeNotifications) return false;
  if (isFocused && !preferences.notifyWhenFocused) return false;
  if (kind === 'chat' && !preferences.notifyOnChatMessage) return false;
  if (kind === 'alert' && !preferences.notifyOnAlert) return false;
  return true;
}

/**
 * Pure: token bucket over a sliding window.  Returns the timestamps to keep
 * plus whether this notification fits.
 *
 * @param {number[]} timestamps previous notification times for this kind
 * @param {number} now
 */
function admit(timestamps, now) {
  const recent = timestamps.filter((time) => now - time < RATE_LIMIT_WINDOW_MS);
  return { recent, allowed: recent.length < MAXIMUM_PER_WINDOW };
}

function show({ title, body, path, silent, kind, revealPath }) {
  if (!Notification.isSupported()) return false;

  const notification = new Notification({
    title: title || 'Transportial',
    body: body || '',
    silent: silent === true || !settings.get('notificationSound'),
    icon: process.platform === 'linux' ? chrome.ICON_PATH : undefined,
    urgency: kind === 'alert' ? 'critical' : 'normal',
  });

  notification.on('click', () => {
    // A finished download: the file is what the user wants, not the app.
    if (revealPath) {
      shell.showItemInFolder(revealPath);
      return;
    }
    if (path) {
      windowManager.navigateMain(path);
      return;
    }
    windowManager.focus();
  });

  notification.show();
  badge.requestAttention();

  return true;
}

function flushSuppressed(kind) {
  const bucket = bucketFor(kind);
  bucket.timer = null;

  if (bucket.suppressed <= 0) return;

  const count = bucket.suppressed;
  const latest = bucket.latest;
  bucket.suppressed = 0;
  bucket.latest = null;
  bucket.timestamps = [Date.now()];

  show({
    kind,
    title: kind === 'chat' ? `${count} new messages` : `${count} new notifications`,
    body: latest?.title ? `Latest: ${latest.title}` : '',
    // Deep-link the summary to the last item so one click still gets there.
    path: latest?.path,
  });
}

/**
 * @param {{kind?: string, title?: string, body?: string, path?: string, silent?: boolean}} payload
 * @returns {{shown: boolean, reason?: string}}
 */
function notify(payload = {}) {
  const kind = payload.kind || 'general';
  const preferences = settings.getAll();

  if (!isAllowedByPreferences(kind, preferences, windowManager.isAnyWindowFocused())) {
    return { shown: false, reason: 'suppressed-by-preferences' };
  }

  const bucket = bucketFor(kind);
  const now = Date.now();
  const { recent, allowed } = admit(bucket.timestamps, now);

  if (!allowed) {
    // Hold it back and let one summary speak for the whole burst.
    bucket.timestamps = recent;
    bucket.suppressed += 1;
    bucket.latest = payload;

    if (!bucket.timer) {
      bucket.timer = setTimeout(() => flushSuppressed(kind), RATE_LIMIT_WINDOW_MS);
    }

    return { shown: false, reason: 'coalesced' };
  }

  bucket.timestamps = [...recent, now];

  try {
    return { shown: show({ ...payload, kind }) };
  } catch (error) {
    logger.error('notifications: failed to show', error);
    return { shown: false, reason: 'error' };
  }
}

function reset() {
  buckets.forEach((bucket) => clearTimeout(bucket.timer));
  buckets.clear();
}

module.exports = {
  RATE_LIMIT_WINDOW_MS,
  MAXIMUM_PER_WINDOW,
  isAllowedByPreferences,
  admit,
  notify,
  reset,
};

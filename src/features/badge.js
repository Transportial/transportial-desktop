const path = require('path');

const { app, nativeImage } = require('electron');

const logger = require('../util/logger');
const settings = require('../settings/store');
const windowManager = require('../windows/windowManager');

/**
 * The unread count on the dock/taskbar icon.
 *
 * This is the single biggest reason to run a TMS as a desktop app: a planner
 * can close the window and still see that four chat messages and two alerts
 * came in, without a browser tab title they never look at.
 *
 * Every platform expresses it differently — macOS has a dock badge, Windows an
 * overlay icon on the taskbar button, Linux a Unity launcher count — so the
 * numbers are formatted once and applied per platform.
 */

const MAXIMUM_DISPLAYED = 99;

/**
 * The Windows taskbar overlay is rendered at 16x16. Two digits are already at
 * the edge of legible there and three are a smudge, so anything past nine
 * becomes "9+" — the number stops being the point once it is "lots".
 */
const OVERLAY_MAXIMUM = 9;

let overlayCache = new Map();
let lastCount = 0;

/**
 * Pure: dock badges have no room for four digits, so anything above the cap
 * becomes "99+".  Zero clears the badge rather than showing "0".
 *
 * @param {number} count
 * @returns {string} '' when there is nothing to show
 */
function formatBadge(count) {
  const value = Number(count);
  if (!Number.isFinite(value) || value <= 0) return '';
  if (value > MAXIMUM_DISPLAYED) return `${MAXIMUM_DISPLAYED}+`;
  return String(Math.floor(value));
}

/**
 * Windows needs a real image for the taskbar overlay, and `nativeImage` decodes
 * PNG and JPEG only — an SVG data URL silently produces an EMPTY image, which
 * is a badge that never appears and never errors. So these are pre-rendered
 * PNGs in resources/badges (regenerate with any 32x32 red circle + white digit).
 *
 * @param {number} count
 * @returns {Electron.NativeImage|null} null when there is nothing to show
 */
function overlayImage(count) {
  if (count <= 0) return null;

  const label = count > OVERLAY_MAXIMUM ? '9plus' : String(count);
  if (overlayCache.has(label)) return overlayCache.get(label);

  const image = nativeImage.createFromPath(
    path.join(__dirname, '..', '..', 'resources', 'badges', `${label}.png`)
  );

  if (image.isEmpty()) {
    logger.warn('badge: overlay image missing or unreadable', label);
    return null;
  }

  overlayCache.set(label, image);
  return image;
}

/**
 * @param {number} count total unread items (chat + notifications)
 */
function setCount(count) {
  lastCount = Number.isFinite(Number(count)) ? Math.max(0, Math.floor(Number(count))) : 0;

  const enabled = settings.get('showBadgeCount');
  const label = enabled ? formatBadge(lastCount) : '';

  try {
    if (process.platform === 'darwin' || process.platform === 'linux') {
      // Supported on macOS always, and on Linux only under Unity — Electron
      // returns false rather than throwing when the desktop cannot show it.
      app.setBadgeCount(label ? lastCount : 0);
      if (process.platform === 'darwin') app.dock?.setBadge(label);
    }

    if (process.platform === 'win32') {
      const window = windowManager.getMainWindow();
      if (window && !window.isDestroyed()) {
        const overlay = enabled ? overlayImage(lastCount) : null;
        window.setOverlayIcon(overlay, overlay ? `${lastCount} unread` : '');
      }
    }
  } catch (error) {
    logger.warn('badge: failed to set count', error.message);
  }

  return lastCount;
}

/** Re-applies the current count, e.g. after the main window is recreated. */
function refresh() {
  setCount(lastCount);
}

function getCount() {
  return lastCount;
}

/**
 * Bounces the dock icon / flashes the taskbar button.  Only meaningful when the
 * app is in the background, which is exactly when it is called.
 */
function requestAttention() {
  if (!settings.get('flashFrameOnNotification')) return;

  try {
    if (process.platform === 'darwin') {
      app.dock?.bounce('informational');
      return;
    }

    const window = windowManager.getMainWindow();
    if (window && !window.isDestroyed() && !window.isFocused()) window.flashFrame(true);
  } catch (error) {
    logger.warn('badge: failed to request attention', error.message);
  }
}

module.exports = { MAXIMUM_DISPLAYED, formatBadge, setCount, refresh, getCount, requestAttention };

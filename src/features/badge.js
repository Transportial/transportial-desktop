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
 * Windows needs an actual image for the taskbar overlay.  Drawing it with a
 * data URL keeps it crisp at any DPI and avoids shipping 99 pre-rendered PNGs.
 */
function overlayImage(label) {
  if (overlayCache.has(label)) return overlayCache.get(label);

  const size = 32;
  const fontSize = label.length > 2 ? 13 : 17;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">
    <circle cx="16" cy="16" r="16" fill="#e5342b"/>
    <text x="16" y="16" fill="#ffffff" font-family="Helvetica, Arial, sans-serif"
      font-size="${fontSize}" font-weight="600" text-anchor="middle"
      dominant-baseline="central">${label}</text>
  </svg>`;

  const image = nativeImage.createFromDataURL(
    `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`
  );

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
        window.setOverlayIcon(
          label ? overlayImage(label) : null,
          label ? `${lastCount} unread` : ''
        );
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

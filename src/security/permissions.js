const logger = require('../util/logger');
const { allowedOrigins } = require('../config/environments');

/**
 * Device/API permissions.
 *
 * Electron grants every permission by default — the opposite of a browser.
 * The OTMS app needs notifications (alerts, chat) and geolocation (trip
 * execution reports the planner's position); it has no camera, microphone,
 * MIDI, serial or USB code path, so those stay denied and a compromised page
 * cannot quietly switch a dispatcher's webcam on.
 */

const GRANTED_PERMISSIONS = [
  'notifications',
  'geolocation',
  'fullscreen',
  'clipboard-sanitized-write',
  'pointerLock',
];

const DENIED_PERMISSIONS = [
  'media',
  'mediaKeySystem',
  'midi',
  'midiSysex',
  'hid',
  'serial',
  'usb',
  'bluetooth',
  'idle-detection',
  'display-capture',
  'window-management',
];

/**
 * @param {string} permission
 * @param {string} requestingUrl
 * @param {string[]} origins
 * @returns {boolean}
 */
function isPermissionAllowed(permission, requestingUrl, origins) {
  if (!GRANTED_PERMISSIONS.includes(permission)) return false;

  try {
    return origins.includes(new URL(requestingUrl).origin);
  } catch (_e) {
    return false;
  }
}

/**
 * @param {import('electron').Session} session
 * @param {() => object} getSettings
 */
function applyTo(session, getSettings) {
  session.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const requestingUrl = details?.requestingUrl || webContents?.getURL() || '';
    const allowed = isPermissionAllowed(permission, requestingUrl, allowedOrigins(getSettings()));

    if (!allowed) {
      logger.info('permissions: denied', permission, requestingUrl);
    }

    callback(allowed);
  });

  // Synchronous check used by feature-detection code paths.
  session.setPermissionCheckHandler((webContents, permission, requestingOrigin) =>
    isPermissionAllowed(permission, requestingOrigin, allowedOrigins(getSettings()))
  );

  session.setDevicePermissionHandler(() => false);

  if (typeof session.setDisplayMediaRequestHandler === 'function') {
    session.setDisplayMediaRequestHandler((request, callback) => callback({}));
  }
}

module.exports = { GRANTED_PERMISSIONS, DENIED_PERMISSIONS, isPermissionAllowed, applyTo };

const { shell } = require('electron');

const logger = require('../util/logger');
const { allowedOrigins, originOf } = require('../config/environments');

/**
 * Keeps the shell on the OTMS origin.
 *
 * A TMS window renders content nobody on this team wrote: chat messages from
 * carriers, e-mail bodies pulled in by the mail integration, supplier tracking
 * links, AI-extracted document text.  Any of those can carry a link.  Inside a
 * plain browser tab that is a browser's problem; inside Electron a same-window
 * navigation to an attacker's page would inherit the app's session storage —
 * including the bearer token — so navigation is allow-listed and everything
 * else is handed to the OS browser.
 */

/**
 * @param {string} url
 * @param {string[]} origins
 * @returns {boolean}
 */
function isInternalUrl(url, origins) {
  const origin = originOf(url);
  return Boolean(origin) && origins.includes(origin);
}

/**
 * Only http(s) and mailto/tel reach the OS shell.  `shell.openExternal` will
 * happily launch `file://`, `smb://` or a registered custom scheme, which turns
 * a chat message into local code execution on Windows.
 *
 * @param {string} url
 * @returns {boolean}
 */
function isSafeExternalUrl(url) {
  try {
    const { protocol } = new URL(url);
    return ['https:', 'http:', 'mailto:', 'tel:'].includes(protocol);
  } catch (_e) {
    return false;
  }
}

function openExternal(url) {
  if (!isSafeExternalUrl(url)) {
    logger.warn('navigation: refused to open unsafe external url', url);
    return false;
  }

  shell.openExternal(url).catch((error) => logger.error('navigation: openExternal failed', error));
  return true;
}

/**
 * @param {import('electron').WebContents} webContents
 * @param {{settings: object, onOpenInternalWindow: (url: string) => void}} options
 */
function applyTo(webContents, options) {
  const origins = () => allowedOrigins(options.settings());

  webContents.on('will-navigate', (event, url) => {
    if (isInternalUrl(url, origins())) return;

    event.preventDefault();
    logger.info('navigation: external navigation sent to OS browser', url);
    openExternal(url);
  });

  // `target="_blank"`, `window.open`, and middle-clicks.
  webContents.setWindowOpenHandler(({ url, disposition }) => {
    if (isInternalUrl(url, origins())) {
      // Same origin: honour it as a real second app window rather than a
      // popup with no chrome, so "open in new window" from the app behaves
      // like a proper desktop window.
      options.onOpenInternalWindow(url, disposition);
      return { action: 'deny' };
    }

    openExternal(url);
    return { action: 'deny' };
  });

  // Anything that manages to attach a webview is not something this app needs.
  webContents.on('will-attach-webview', (event) => {
    event.preventDefault();
    logger.warn('navigation: blocked webview attach');
  });

  webContents.on('will-redirect', (event, url) => {
    // SSO round-trips (SAML) legitimately leave the origin, so redirects to
    // https are allowed to proceed — only non-web schemes are stopped.
    if (!isSafeExternalUrl(url)) {
      event.preventDefault();
      logger.warn('navigation: blocked redirect to unsupported scheme', url);
    }
  });
}

module.exports = { isInternalUrl, isSafeExternalUrl, openExternal, applyTo };

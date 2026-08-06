const path = require('path');

const { nativeTheme, screen } = require('electron');

const windowState = require('./windowState');

/**
 * Shared BrowserWindow construction: the security-relevant `webPreferences`
 * live in exactly one place so a new window type cannot accidentally ship with
 * node integration on.
 */

const PRELOAD_PATH = path.join(__dirname, '..', 'preload.js');
const RESOURCES_PATH = path.join(__dirname, '..', '..', 'resources');

const ICON_PATH = path.join(RESOURCES_PATH, 'icons', 'icon.png');
// The bare mark, without the app-icon tile — for the tray, where it sits
// directly on the menu bar / system tray.
const TRAY_ICON_PATH = path.join(RESOURCES_PATH, 'icons', 'tray.png');

/** Matches the app's own light/dark surface so a cold start does not flash white. */
function backgroundColour() {
  return nativeTheme.shouldUseDarkColors ? '#14161a' : '#f4f6f8';
}

/**
 * One preload for every window. The offline page loads into the same window as
 * the app — a window's preload cannot be swapped after creation — so the
 * preload decides what to expose based on the page's scheme.
 *
 * @param {{sandbox?: boolean, spellcheck?: boolean}} [options]
 */
function webPreferences(options = {}) {
  return {
    preload: PRELOAD_PATH,
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: false,
    sandbox: options.sandbox !== false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    experimentalFeatures: false,
    webviewTag: false,
    spellcheck: options.spellcheck !== false,
    // The planner map, the live vehicle positions and the socket keep-alive all
    // rely on timers.  Chromium throttles those to once a minute in hidden
    // windows, which is exactly when a dispatcher wants the pop-out on the
    // second monitor to stay current.
    backgroundThrottling: false,
  };
}

/**
 * @param {string} stateKey persistence key, e.g. "main" or "popout:planboard"
 * @param {object} [overrides] BrowserWindow options merged last
 */
function windowOptions(stateKey, overrides = {}) {
  const stored = windowState.get(stateKey);
  const bounds = windowState.resolveBounds(stored, screen.getAllDisplays(), {
    width: overrides.width || windowState.DEFAULT_BOUNDS.width,
    height: overrides.height || windowState.DEFAULT_BOUNDS.height,
  });

  return {
    ...bounds,
    minWidth: windowState.MINIMUM_WIDTH,
    minHeight: windowState.MINIMUM_HEIGHT,
    show: false,
    backgroundColor: backgroundColour(),
    // Only Linux takes an icon here — macOS and Windows use the bundled one,
    // and passing `icon: undefined` makes Electron complain on every window.
    ...(process.platform === 'linux' ? { icon: ICON_PATH } : {}),
    autoHideMenuBar: process.platform !== 'darwin',
    webPreferences: webPreferences(overrides.webPreferencesOptions),
    ...overrides.browserWindow,
  };
}

module.exports = {
  PRELOAD_PATH,
  RESOURCES_PATH,
  ICON_PATH,
  TRAY_ICON_PATH,
  backgroundColour,
  webPreferences,
  windowOptions,
};

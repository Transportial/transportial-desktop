const path = require('path');

const { BrowserWindow } = require('electron');

const logger = require('../util/logger');
const settings = require('../settings/store');
const navigation = require('../security/navigation');
const { resolveEnvironment } = require('../config/environments');
const { toAbsoluteUrl } = require('../util/deepLinkUrl');
const { EVENT } = require('../ipc/channels');
const chrome = require('./chrome');
const windowState = require('./windowState');

/**
 * Owns every window the shell creates: the main window, detached pop-outs and
 * the splash.  Nothing else calls `new BrowserWindow` — that keeps the
 * hardened `webPreferences`, the navigation allow-list and the offline
 * fallback impossible to forget.
 */

const OFFLINE_PAGE = path.join(__dirname, 'pages', 'offline.html');
const LOADING_PAGE = path.join(__dirname, 'pages', 'loading.html');

/** @type {Map<number, {kind: string, stateKey: string, path: string}>} */
const registry = new Map();

let mainWindowId = null;
let splashWindow = null;
let environmentOverride = null;
let popoutSequence = 0;

/**
 * A load that was superseded — by the offline page taking over, or by the user
 * navigating on — rejects with ERR_ABORTED. That is the normal path here, not a
 * failure, and logging it as one buries the real errors.
 */
function logLoadFailure(context, error) {
  if (error?.code === 'ERR_ABORTED' || error?.errno === -3) {
    logger.debug(`windowManager: ${context} superseded`, error.message);
    return;
  }

  logger.error(`windowManager: ${context}`, error);
}

/**
 * Stored preferences plus the `--url=` / `TRANSPORTIAL_APP_URL` override.
 *
 * Everything that derives an allow-list — navigation, permissions, the IPC
 * trust check — has to read the settings through here. Reading the store
 * directly would leave a support session started with `--url=` unable to talk
 * to its own app: same window, but its origin is not in the allow-list.
 */
function effectiveSettings() {
  return { ...settings.getAll(), override: environmentOverride };
}

function currentEnvironment() {
  return resolveEnvironment({ ...effectiveSettings(), includeDevelopment: true });
}

function setEnvironmentOverride(url) {
  environmentOverride = url || null;
}

function getMainWindow() {
  if (mainWindowId === null) return null;
  const window = BrowserWindow.fromId(mainWindowId);
  return window && !window.isDestroyed() ? window : null;
}

/** Every window currently showing the OTMS app (splash/offline pages excluded). */
function appWindows() {
  return [...registry.keys()]
    .map((id) => BrowserWindow.fromId(id))
    .filter((window) => window && !window.isDestroyed());
}

function describe(window) {
  return registry.get(window.id) || null;
}

function broadcast(channel, payload) {
  appWindows().forEach((window) => {
    try {
      window.webContents.send(channel, payload);
    } catch (error) {
      logger.warn('windowManager: broadcast failed', channel, error.message);
    }
  });
}

function sendTo(window, channel, payload) {
  if (!window || window.isDestroyed()) return;
  window.webContents.send(channel, payload);
}

/**
 * Consecutive failed loads per window. The offline page reloads itself on every
 * retry, so it cannot keep the backoff in a variable — it would restart at ten
 * seconds forever and hammer a deployment that is down. The count lives here
 * and travels back in the query string.
 *
 * @type {Map<number, number>}
 */
const consecutiveFailures = new Map();

/**
 * Load failures are the normal case on a laptop that just left the depot's
 * wifi, so they get a real page with a retry button rather than Chromium's
 * default error text.
 */
function showOfflinePage(window, failure) {
  if (!window || window.isDestroyed()) return;

  const attempt = (consecutiveFailures.get(window.id) || 0) + 1;
  consecutiveFailures.set(window.id, attempt);

  const query = new URLSearchParams({
    code: String(failure.errorCode ?? ''),
    description: failure.errorDescription || '',
    url: failure.validatedURL || currentEnvironment().url,
    attempt: String(attempt),
  });

  logger.info('windowManager: showing offline page, attempt', attempt);

  window
    .loadFile(OFFLINE_PAGE, { search: query.toString() })
    .catch((error) => logLoadFailure('failed to show offline page', error));
}

function attachAppWebContentsBehaviour(window, stateKey) {
  const { webContents } = window;

  // On Windows `flashFrame(true)` flashes the taskbar button until something
  // stops it — it is a state, not a one-shot animation. Without this the button
  // keeps hopping forever after the first notification, even once the user has
  // read it. Focus is the moment the attention request has been answered.
  window.on('focus', () => {
    if (window.isDestroyed()) return;
    window.flashFrame(false);
  });

  // Chromium fires `did-finish-load` for its own error page as well, still
  // reporting the http URL that failed — so "the app loaded" cannot be inferred
  // from that event alone, and the retry backoff would reset on every failure.
  let currentLoadFailed = false;

  navigation.applyTo(webContents, {
    settings: effectiveSettings,
    onOpenInternalWindow: (url) => createPopoutWindow({ url }),
  });

  webContents.on('did-start-loading', () => {
    currentLoadFailed = false;
  });

  webContents.on('did-fail-load', (event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    // -3 is ERR_ABORTED, which Chromium reports for ordinary in-app navigations
    // that were superseded; treating it as a failure would blank a working app.
    if (!isMainFrame || errorCode === -3) return;

    currentLoadFailed = true;
    logger.warn('windowManager: load failed', errorCode, errorDescription, validatedURL);
    showOfflinePage(window, { errorCode, errorDescription, validatedURL });
  });

  webContents.on('render-process-gone', (event, details) => {
    logger.error('windowManager: renderer gone', details.reason);
    if (details.reason === 'clean-exit') return;
    reload(window);
  });

  webContents.on('unresponsive', () => {
    logger.warn('windowManager: window unresponsive', stateKey);
  });

  // Restore this window kind's zoom level once the app is on screen.
  webContents.on('did-finish-load', () => {
    // The app came back; the next outage starts its backoff from scratch.
    if (!currentLoadFailed && webContents.getURL().startsWith('http')) {
      consecutiveFailures.delete(window.id);
    }

    const stored = windowState.get(stateKey);
    if (stored && typeof stored.zoomLevel === 'number') {
      webContents.setZoomLevel(stored.zoomLevel);
    }
  });

  webContents.on('zoom-changed', () => {
    const stored = windowState.get(stateKey) || {};
    windowState.save(stateKey, { ...stored, zoomLevel: webContents.getZoomLevel() });
  });
}

function reload(window) {
  const target = window || getMainWindow();
  if (!target || target.isDestroyed()) return;

  const meta = describe(target);
  const url = toAbsoluteUrl(currentEnvironment().url, meta?.path || '/');
  target.loadURL(url).catch((error) => logLoadFailure('reload failed', error));
}

function reloadAll() {
  appWindows().forEach((window) => reload(window));
}

function createSplash() {
  if (splashWindow && !splashWindow.isDestroyed()) return splashWindow;

  // Transparent only on macOS. A transparent, always-on-top, frameless window
  // on Windows is a known way to end up with an invisible surface that still
  // swallows mouse input over its rectangle — not worth rounded corners.
  const isTransparent = process.platform === 'darwin';

  splashWindow = new BrowserWindow({
    width: 440,
    height: 196,
    frame: false,
    resizable: false,
    movable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    show: false,
    transparent: isTransparent,
    backgroundColor: isTransparent ? '#00000000' : chrome.backgroundColour(),
    webPreferences: chrome.webPreferences({ spellcheck: false }),
  });

  splashWindow.loadFile(LOADING_PAGE).catch(() => {});

  // Hard backstop. The splash is always-on-top, so if anything ever stops
  // `ready-to-show` from firing on the main window it would sit over the app
  // forever. Nothing here is worth that risk.
  setTimeout(closeSplash, 20000);
  splashWindow.once('ready-to-show', () => {
    if (splashWindow && !splashWindow.isDestroyed()) splashWindow.show();
  });

  return splashWindow;
}

function closeSplash() {
  if (splashWindow && !splashWindow.isDestroyed()) splashWindow.destroy();
  splashWindow = null;
}

/**
 * @param {{path?: string, startMinimised?: boolean}} [options]
 */
function createMainWindow(options = {}) {
  const existing = getMainWindow();
  if (existing) {
    focus(existing);
    return existing;
  }

  const stateKey = 'main';
  const stored = windowState.get(stateKey);
  const window = new BrowserWindow(
    chrome.windowOptions(stateKey, {
      browserWindow: { title: 'Transportial' },
    })
  );

  mainWindowId = window.id;
  registry.set(window.id, { kind: 'main', stateKey, path: options.path || '/' });

  attachAppWebContentsBehaviour(window, stateKey);
  windowState.track(window, stateKey);

  if (stored?.isMaximised) window.maximize();

  window.once('ready-to-show', () => {
    closeSplash();

    if (options.startMinimised) {
      window.showInactive();
      window.minimize();
      return;
    }

    window.show();
    if (stored?.isFullScreen) window.setFullScreen(true);
  });

  window.on('closed', () => {
    registry.delete(window.id);
    mainWindowId = null;
  });

  window
    .loadURL(toAbsoluteUrl(currentEnvironment().url, options.path || '/'))
    .catch((error) => logLoadFailure('initial load failed', error));

  return window;
}

/**
 * Detached window for a second monitor: planboard on the left screen, the trip
 * being planned on the right.  Same session as the main window, so it is
 * already authenticated — only the route differs.
 *
 * @param {{path?: string, url?: string, title?: string, key?: string}} options
 */
function createPopoutWindow(options = {}) {
  const environment = currentEnvironment();
  const targetUrl = options.url || toAbsoluteUrl(environment.url, options.path || '/');

  // A pop-out identified by key reuses its window instead of stacking copies,
  // and remembers its own geometry between sessions.
  if (options.key) {
    const existing = [...registry.entries()].find(([, meta]) => meta.key === options.key);
    if (existing) {
      const window = BrowserWindow.fromId(existing[0]);
      if (window && !window.isDestroyed()) {
        focus(window);
        return window;
      }
    }
  }

  popoutSequence += 1;
  const stateKey = options.key ? `popout:${options.key}` : `popout:${popoutSequence}`;

  const window = new BrowserWindow(
    chrome.windowOptions(stateKey, {
      width: 1200,
      height: 820,
      browserWindow: {
        title: options.title || 'Transportial',
        alwaysOnTop: Boolean(settings.get('alwaysOnTopPopouts')),
      },
    })
  );

  registry.set(window.id, {
    kind: 'popout',
    stateKey,
    key: options.key,
    path: options.path || '/',
  });

  attachAppWebContentsBehaviour(window, stateKey);
  windowState.track(window, stateKey);

  window.once('ready-to-show', () => window.show());
  window.on('closed', () => registry.delete(window.id));

  window.loadURL(targetUrl).catch((error) => logLoadFailure('popout load failed', error));

  return window;
}

function focus(window) {
  const target = window || getMainWindow();
  if (!target || target.isDestroyed()) return null;

  // Order matters on Windows: a window that was hidden *while* minimised needs
  // the restore before the show, or it comes back in a state that paints but
  // does not accept input.
  if (target.isMinimized()) target.restore();
  if (!target.isVisible()) target.show();
  target.setEnabled(true);
  target.focus();
  target.moveTop();

  return target;
}

/**
 * Sends the main window to a route.  Used by deep links, tray items, menu
 * entries and notification clicks — all of which must land in the window the
 * user already has, not a new one.
 *
 * @param {string} appPath
 */
function navigateMain(appPath) {
  const window = focus(getMainWindow() || createMainWindow({ path: appPath }));
  if (!window) return;

  const meta = registry.get(window.id);
  if (meta) registry.set(window.id, { ...meta, path: appPath });

  const url = window.webContents.getURL();
  const isShowingApp = url.startsWith('http');

  if (isShowingApp) {
    // The app owns its router; a full reload would throw away unsaved forms.
    sendTo(window, EVENT.NAVIGATE, { path: appPath });
    return;
  }

  window
    .loadURL(toAbsoluteUrl(currentEnvironment().url, appPath))
    .catch((error) => logLoadFailure('navigate failed', error));
}

function isAnyWindowFocused() {
  return appWindows().some((window) => window.isFocused());
}

function setAlwaysOnTopForPopouts(enabled) {
  appWindows().forEach((window) => {
    if (describe(window)?.kind === 'popout') window.setAlwaysOnTop(Boolean(enabled));
  });
}

function closeAll() {
  appWindows().forEach((window) => window.destroy());
  closeSplash();
}

module.exports = {
  OFFLINE_PAGE,
  LOADING_PAGE,
  effectiveSettings,
  currentEnvironment,
  setEnvironmentOverride,
  getMainWindow,
  appWindows,
  describe,
  broadcast,
  sendTo,
  createSplash,
  closeSplash,
  createMainWindow,
  createPopoutWindow,
  focus,
  navigateMain,
  reload,
  reloadAll,
  isAnyWindowFocused,
  setAlwaysOnTopForPopouts,
  closeAll,
  showOfflinePage,
};

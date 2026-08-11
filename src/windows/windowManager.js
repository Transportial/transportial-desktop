const path = require('path');

const { BrowserWindow } = require('electron');

const logger = require('../util/logger');
const settings = require('../settings/store');
const navigation = require('../security/navigation');
const { resolveEnvironment } = require('../config/environments');
const { toAbsoluteUrl } = require('../util/deepLinkUrl');
const { EVENT } = require('../ipc/channels');
const chrome = require('./chrome');
const dialogs = require('./dialogs');
const windowState = require('./windowState');

/**
 * Owns every window the shell creates: the main window, detached pop-outs and
 * the splash.  Nothing else calls `new BrowserWindow` — that keeps the
 * hardened `webPreferences`, the navigation allow-list and the offline
 * fallback impossible to forget.
 */

const OFFLINE_PAGE = path.join(__dirname, 'pages', 'offline.html');
const LOADING_PAGE = path.join(__dirname, 'pages', 'loading.html');

/**
 * A renderer that dies while loading comes straight back and dies again — an
 * out-of-memory planboard, a GPU driver that takes the process with it. Past
 * this many deaths inside the window, reloading is a loop the user only ever
 * sees as a window that never paints.
 */
const CRASH_WINDOW_MS = 60 * 1000;
const MAXIMUM_CRASHES = 3;

/**
 * A renderer that stops answering for a second or two is a garbage collection
 * or a large planboard render; interrupting that with a dialog is worse than
 * waiting. Only a hang that outlives the grace period is worth surfacing — by
 * then Windows has already put "(Not Responding)" in the title bar and the user
 * is looking for a way out.
 */
const UNRESPONSIVE_GRACE_MS = 10 * 1000;

/** Ctrl+scroll fires `zoom-changed` many times a second; the save is a disk write. */
const ZOOM_SAVE_DEBOUNCE_MS = 500;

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
 * Renderer death times per window, for the crash-loop guard.
 * @type {Map<number, number[]>}
 */
const rendererCrashes = new Map();

/**
 * Pure: which of these crashes still count, given the sliding window.
 *
 * @param {number[]} timestamps
 * @param {number} now
 * @returns {number[]}
 */
function recentCrashes(timestamps, now) {
  return timestamps.filter((time) => now - time < CRASH_WINDOW_MS);
}

function safeUrl(webContents) {
  try {
    return webContents.getURL();
  } catch (_error) {
    return '';
  }
}

/** Everything keyed by a window id has to go when the window does. */
function forgetWindow(windowId) {
  consecutiveFailures.delete(windowId);
  rendererCrashes.delete(windowId);
  dialogs.forget(windowId);
}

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

    const now = Date.now();
    const crashes = [...recentCrashes(rendererCrashes.get(window.id) || [], now), now];
    rendererCrashes.set(window.id, crashes);

    // Reloading into a renderer that dies on load is an invisible loop: the
    // window never paints, the log fills, and the app is indistinguishable from
    // hung. Stop, and hand the user a page with a button on it — the offline
    // page already backs its own retries off.
    if (crashes.length > MAXIMUM_CRASHES) {
      logger.error('windowManager: renderer died', crashes.length, 'times, not reloading');
      showOfflinePage(window, {
        errorCode: '',
        errorDescription: `The window stopped unexpectedly (${details.reason})`,
        // Reading anything off a webContents whose process just died is the one
        // place a throw would leave the window dead with no page on it.
        validatedURL: safeUrl(webContents),
      });
      return;
    }

    reload(window);
  });

  // A hang is the freeze the user actually reports. Electron tells us about it;
  // logging alone leaves them with a dead window and no way back in.
  const hang = { timer: null, prompting: false, abort: null };

  webContents.on('unresponsive', () => {
    logger.warn('windowManager: window unresponsive', stateKey);
    if (hang.timer || hang.prompting) return;

    hang.timer = setTimeout(() => {
      hang.timer = null;
      if (window.isDestroyed()) return;

      // A hidden window is hung for nobody. Pulling it on screen to ask about
      // it interrupts whatever the user is actually doing with a frozen surface
      // and a question they never asked for — recover it where it is instead.
      if (!window.isVisible() || window.isMinimized()) {
        logger.warn('windowManager: hidden window hung, recovering silently', stateKey);
        webContents.forcefullyCrashRenderer();
        return;
      }

      hang.prompting = true;
      hang.abort = new AbortController();
      promptUnresponsive(window, hang.abort.signal)
        .catch((error) => logger.error('windowManager: unresponsive prompt failed', error))
        .finally(() => {
          hang.prompting = false;
          hang.abort = null;
        });
    }, UNRESPONSIVE_GRACE_MS);
  });

  webContents.on('responsive', () => {
    logger.info('windowManager: window responsive again', stateKey);
    clearTimeout(hang.timer);
    hang.timer = null;

    // Recovered while the prompt is up. Withdraw it: a "not responding" box
    // over a window that is responding again — still modal, still disabling
    // the window — is itself the freeze it claims to report.
    hang.abort?.abort();
  });

  // Restore this window kind's zoom level once the app is on screen.
  webContents.on('did-finish-load', () => {
    // The app came back; the next outage starts its backoff from scratch, and
    // whatever killed the renderer before evidently did not kill this load.
    if (!currentLoadFailed && webContents.getURL().startsWith('http')) {
      consecutiveFailures.delete(window.id);
      rendererCrashes.delete(window.id);
    }

    const stored = windowState.get(stateKey);
    if (stored && typeof stored.zoomLevel === 'number') {
      webContents.setZoomLevel(stored.zoomLevel);
    }
  });

  // Debounced, because every save is a synchronous write-and-rename in AppData
  // and Ctrl+scroll fires this on every wheel tick. On Windows, with a
  // real-time virus scanner watching that directory, a burst of them stalls the
  // main process — and the main process is what dispatches input to *every*
  // window, so one zoom gesture freezes the whole app.
  let zoomTimer = null;

  webContents.on('zoom-changed', () => {
    clearTimeout(zoomTimer);
    zoomTimer = setTimeout(() => {
      if (window.isDestroyed()) return;

      const stored = windowState.get(stateKey) || {};
      windowState.save(stateKey, { ...stored, zoomLevel: webContents.getZoomLevel() });
    }, ZOOM_SAVE_DEBOUNCE_MS);
  });

  window.on('closed', () => {
    clearTimeout(hang.timer);
    clearTimeout(zoomTimer);
  });
}

/**
 * Offers a way out of a hung window.  Goes through `dialogs` so the window is
 * on screen before it is made modal — a prompt about a window the user cannot
 * see is the freeze, not the cure.  `signal` lets the caller withdraw the
 * prompt when the renderer comes back on its own; aborting answers it with
 * `cancelId`, i.e. "keep waiting".
 */
async function promptUnresponsive(window, signal) {
  const { response } = await dialogs.showMessageBox(window, {
    type: 'warning',
    buttons: ['Reload this window', 'Keep waiting'],
    // "Keep waiting" is the Enter target. The dialog appears unannounced and
    // takes focus, so the default must be the harmless answer — a planner
    // mid-keystroke was otherwise one Enter away from a full reload that
    // throws their work away.
    defaultId: 1,
    cancelId: 1,
    title: 'Transportial is not responding',
    message: 'This window has stopped responding.',
    detail:
      'Reloading returns to the same screen. Anything typed into an open form is lost.',
    signal,
  });

  if (response !== 0 || window.isDestroyed()) return;

  // `loadURL` cannot rescue a hung renderer: a same-site navigation needs that
  // renderer to run its own unload and commit, and its main thread is exactly
  // what is stuck — the reload queues behind the hang and the button appears to
  // do nothing. Killing the renderer is the one reliable way back in; the
  // render-process-gone handler above then reloads the window.
  window.webContents.forcefullyCrashRenderer();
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
    forgetWindow(window.id);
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
  window.on('closed', () => {
    registry.delete(window.id);
    forgetWindow(window.id);
  });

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

  // A window answering a dialog is disabled by the OS on purpose, and the
  // dialog sits above it. Re-enabling it and raising it over its own dialog is
  // how a tray click turns into an app that will not take input: the dialog
  // still owns the keyboard, but is now behind the window that spawned it —
  // invisible, unanswerable, and indistinguishable from a freeze. Leave the
  // dialog in front; answering it gives the window back.
  if (dialogs.hasOpenModal(target)) {
    target.focus();
    return target;
  }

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
  CRASH_WINDOW_MS,
  MAXIMUM_CRASHES,
  UNRESPONSIVE_GRACE_MS,
  recentCrashes,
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

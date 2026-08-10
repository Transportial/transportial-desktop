const { app } = require('electron');

const logger = require('../util/logger');
const settings = require('../settings/store');
const dialogs = require('../windows/dialogs');
const windowManager = require('../windows/windowManager');
const { EVENT } = require('../ipc/channels');

/**
 * Auto-update via electron-updater (GitHub Releases feed).
 *
 * A desktop client that cannot update itself is worse than the web app it
 * replaced: the browser build silently picks up every deploy, so the desktop
 * one has to keep pace on its own. Updates download in the background and are
 * only ever *applied* when the user says so — a planner mid-dispatch does not
 * get their window restarted from under them.
 *
 * Nothing here runs unpackaged: there is no update feed in development, and
 * `checkForUpdates()` would throw and log noise on every start.
 */

const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;

let updater = null;
let interval = null;
let checkInFlight = false;
let downloadedVersion = null;
let quittingForUpdate = false;
let promptOpen = false;
let prepareForQuit = () => {};

function status(payload) {
  windowManager.broadcast(EVENT.UPDATE_STATUS, payload);
}

function load() {
  if (updater) return updater;

  try {
    // Required lazily so the shell still starts if the optional dependency is
    // missing from a stripped-down build.
    ({ autoUpdater: updater } = require('electron-updater'));
  } catch (error) {
    logger.warn('updater: electron-updater unavailable', error.message);
    return null;
  }

  updater.autoDownload = Boolean(settings.get('autoDownloadUpdates'));
  updater.autoInstallOnAppQuit = true;
  updater.channel = settings.get('updateChannel') || 'latest';
  updater.logger = {
    info: (...args) => logger.info('updater:', ...args),
    warn: (...args) => logger.warn('updater:', ...args),
    error: (...args) => logger.error('updater:', ...args),
    debug: (...args) => logger.debug('updater:', ...args),
  };

  updater.on('checking-for-update', () => status({ state: 'checking' }));

  updater.on('update-available', (info) => {
    logger.info('updater: update available', info.version);
    status({ state: 'available', version: info.version });
  });

  updater.on('update-not-available', () => {
    checkInFlight = false;
    status({ state: 'up-to-date', version: app.getVersion() });
  });

  updater.on('download-progress', (progress) => {
    status({ state: 'downloading', percent: Math.round(progress.percent) });
  });

  updater.on('update-downloaded', (info) => {
    checkInFlight = false;
    downloadedVersion = info.version;
    logger.info('updater: update downloaded', info.version);
    status({ state: 'downloaded', version: info.version });
    promptToInstall(info.version);
  });

  updater.on('error', (error) => {
    checkInFlight = false;
    logger.error('updater: failed', error);
    status({ state: 'error', message: error?.message || 'Update failed' });
  });

  return updater;
}

/**
 * The download finishes on its own schedule — hours after the planner closed
 * the window to the tray, typically.  `dialogs` puts the window back on screen
 * before it attaches anything modal to it: a prompt owned by a window that is
 * not visible disables that window, so the next tray click restores an app that
 * paints and then ignores every click.
 *
 * Guarded because `update-downloaded` can fire again for the same build, and a
 * second prompt behind the first is the same freeze by another route.
 */
async function promptToInstall(version) {
  if (promptOpen) return;
  promptOpen = true;

  try {
    const result = await dialogs.showMessageBox(windowManager.getMainWindow(), {
      type: 'info',
      buttons: ['Restart now', 'Later'],
      defaultId: 0,
      cancelId: 1,
      title: 'Update ready',
      message: `Transportial ${version} is ready to install.`,
      detail: 'The app will restart. Anything unsaved in an open form will be lost.',
    });

    if (result.response === 0) install();
  } finally {
    promptOpen = false;
  }
}

/**
 * @param {{silent?: boolean}} [options] silent checks skip the "you are up to
 *   date" dialog, which is what the periodic background check wants
 */
async function check(options = {}) {
  if (!app.isPackaged) {
    status({ state: 'disabled', reason: 'not-packaged' });
    return { state: 'disabled' };
  }

  if (!settings.get('autoUpdateEnabled') && options.silent) {
    return { state: 'disabled' };
  }

  const instance = load();
  if (!instance) return { state: 'unavailable' };

  if (downloadedVersion) {
    if (!options.silent) promptToInstall(downloadedVersion);
    return { state: 'downloaded', version: downloadedVersion };
  }

  if (checkInFlight) return { state: 'checking' };
  checkInFlight = true;

  try {
    const result = await instance.checkForUpdates();
    checkInFlight = false;

    const version = result?.updateInfo?.version;
    if (!options.silent && version === app.getVersion()) {
      dialogs.showMessageBox(windowManager.getMainWindow(), {
        type: 'info',
        title: 'No updates',
        message: 'Transportial is up to date.',
        detail: `Version ${app.getVersion()}`,
      });
    }

    return { state: 'checked', version };
  } catch (error) {
    checkInFlight = false;
    logger.error('updater: check failed', error);

    if (!options.silent) {
      dialogs.showMessageBox(windowManager.getMainWindow(), {
        type: 'error',
        title: 'Update check failed',
        message: 'Could not check for updates.',
        detail: error?.message || '',
      });
    }

    return { state: 'error', message: error?.message };
  }
}

/**
 * Lets the shell tear down whatever would otherwise refuse to quit.
 * @param {() => void} fn
 */
function setPrepareForQuit(fn) {
  prepareForQuit = typeof fn === 'function' ? fn : () => {};
}

function install() {
  const instance = load();
  if (!instance || !downloadedVersion) return false;

  quittingForUpdate = true;

  // `quitAndInstall` asks the app to quit and the installer then waits for the
  // process to exit before replacing any files. Close-to-tray defeats both
  // halves of that: the window's close handler calls preventDefault(), and the
  // tray keeps the process alive after the last window goes. The update simply
  // never applies, and the user is left looking at an app that said it would
  // restart. Take both out first — this must happen before the quit, not in a
  // `before-quit` handler, because by then a close may already been swallowed.
  prepareForQuit();

  setImmediate(() => {
    instance.quitAndInstall(false, true);

    // Last resort. If anything still holds the process open, the promise of a
    // restart has to be kept regardless — a half-applied update is worse than
    // an abrupt exit.
    setTimeout(() => app.exit(0), 4000);
  });

  return true;
}

function isQuittingForUpdate() {
  return quittingForUpdate;
}

/** Background checks: once shortly after start, then every few hours. */
function start() {
  if (!app.isPackaged) {
    logger.info('updater: disabled (app is not packaged)');
    return;
  }

  clearInterval(interval);

  setTimeout(() => {
    if (settings.get('autoUpdateEnabled')) check({ silent: true });
  }, 30 * 1000);

  interval = setInterval(() => {
    if (settings.get('autoUpdateEnabled')) check({ silent: true });
  }, CHECK_INTERVAL_MS);
}

function stop() {
  clearInterval(interval);
  interval = null;
}

module.exports = {
  CHECK_INTERVAL_MS,
  check,
  install,
  start,
  stop,
  setPrepareForQuit,
  isQuittingForUpdate,
};

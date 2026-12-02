const fs = require('fs');
const path = require('path');

const { app, nativeImage, session } = require('electron');

const logger = require('./util/logger');
const settingsStore = require('./settings/store');
const windowState = require('./windows/windowState');
const windowManager = require('./windows/windowManager');
const dialogs = require('./windows/dialogs');
const chrome = require('./windows/chrome');
const permissions = require('./security/permissions');
const badge = require('./features/badge');
const contextMenu = require('./features/contextMenu');
const diagnostics = require('./features/diagnostics');
const downloads = require('./features/downloads');
const fileDrag = require('./features/fileDrag');
const menu = require('./features/menu');
const power = require('./features/power');
const settingsGroups = require('./features/settingsGroups');
const shortcuts = require('./features/shortcuts');
const tray = require('./features/tray');
const updater = require('./features/updater');
const ipcHandlers = require('./ipc/handlers');
const { EVENT } = require('./ipc/channels');
const { allowedOrigins, listEnvironments, normaliseUrl } = require('./config/environments');
const { PROTOCOL, parseDeepLink, parseDeepLinkFromArgv } = require('./util/deepLinkUrl');

/**
 * Shell entry point.  Everything here is wiring: lifecycle, one-time
 * configuration, and the handful of cross-feature decisions (what a settings
 * change means, what closing the last window means) that no single feature
 * module owns.
 */

const APP_USER_MODEL_ID = 'com.transportial.desktop';
const APP_NAME = 'Transportial';

let isQuitting = false;
let pendingDeepLinkPath = null;

/** `--url=https://…` beats settings; handy for support and for CI smoke runs. */
function urlOverride() {
  const flag = process.argv.find((argument) => argument.startsWith('--url='));
  return normaliseUrl(flag ? flag.slice('--url='.length) : process.env.TRANSPORTIAL_APP_URL);
}

function handleDeepLink(link) {
  const parsed = parseDeepLink(link, allowedOrigins(windowManager.effectiveSettings()));
  if (!parsed) {
    logger.warn('deep link: ignored', link);
    return;
  }

  logger.info('deep link: opening', parsed.path);

  if (!app.isReady() || !windowManager.getMainWindow()) {
    pendingDeepLinkPath = parsed.path;
    return;
  }

  windowManager.navigateMain(parsed.path);
}

function flushPendingDeepLink() {
  if (!pendingDeepLinkPath) return;

  const target = pendingDeepLinkPath;
  pendingDeepLinkPath = null;
  windowManager.navigateMain(target);
}

/**
 * Switching environment means switching tenant *and* origin: the session,
 * localStorage and bearer token all belong to the old host, so every window has
 * to reload and the user signs in again.  Worth one confirmation.
 */
async function switchEnvironment(payload = {}) {
  const environments = listEnvironments({
    customUrl: settingsStore.get('customUrl'),
    includeDevelopment: true,
  });

  const requestedUrl = normaliseUrl(payload.url);
  const target = requestedUrl
    ? { id: 'custom', label: requestedUrl, url: requestedUrl }
    : environments.find((environment) => environment.id === payload.id || environment.id === payload);

  if (!target) return { error: 'unknown-environment' };
  if (target.url === windowManager.currentEnvironment().url) return { ok: true, unchanged: true };

  const { response } = await dialogs.showMessageBox(windowManager.getMainWindow(), {
    type: 'question',
    buttons: ['Switch and reload', 'Cancel'],
    defaultId: 0,
    cancelId: 1,
    title: 'Switch environment',
    message: `Connect to ${target.label}?`,
    detail: 'All windows reload and you will need to sign in to that environment.',
  });

  if (response !== 0) return { ok: false, cancelled: true };

  settingsStore.set({
    environmentId: target.id === 'custom' ? 'custom' : target.id,
    ...(target.id === 'custom' ? { customUrl: target.url } : {}),
  });

  windowManager.setEnvironmentOverride(null);
  windowManager.reloadAll();

  // The perspectives belong to the session we are leaving; a different tenant
  // has different groups, and the reloaded app republishes its own.
  settingsGroups.clear();

  menu.apply(menuHandlers());
  tray.refresh();

  return { ok: true, environment: target };
}

/** Environment picker for the offline page, where the app UI is unreachable. */
async function chooseEnvironmentFromDialog() {
  const environments = listEnvironments({
    customUrl: settingsStore.get('customUrl'),
    includeDevelopment: true,
  });

  const { response } = await dialogs.showMessageBox(windowManager.getMainWindow(), {
    type: 'question',
    title: 'Choose environment',
    message: 'Which environment should the app connect to?',
    buttons: [...environments.map((environment) => environment.label), 'Cancel'],
    cancelId: environments.length,
  });

  if (response >= environments.length) return;

  settingsStore.set({ environmentId: environments[response].id });
  windowManager.reloadAll();
}

function menuHandlers() {
  return {
    onSwitchEnvironment: (id) => switchEnvironment({ id }),
    onCheckForUpdates: () => updater.check({ silent: false }),
  };
}

/**
 * Settings the shell has to act on immediately — the rest are simply read when
 * next needed.
 */
function applySettingsSideEffects(current, changedKeys) {
  if (changedKeys.includes('launchAtLogin')) {
    app.setLoginItemSettings({
      openAtLogin: current.launchAtLogin,
      openAsHidden: current.startMinimised,
      // Without this, Windows re-launches the app with the deep-link argv of
      // whatever last opened it.
      args: ['--launched-at-login'],
    });
  }

  if (changedKeys.includes('globalShortcut') || changedKeys.includes('globalShortcutEnabled')) {
    shortcuts.apply();
  }

  if (changedKeys.includes('showBadgeCount')) badge.refresh();

  if (changedKeys.includes('alwaysOnTopPopouts')) {
    windowManager.setAlwaysOnTopForPopouts(current.alwaysOnTopPopouts);
  }

  if (changedKeys.includes('spellCheckLanguages') || changedKeys.includes('spellCheckEnabled')) {
    applySpellChecker(current);
  }

  if (changedKeys.includes('minimiseToTray') || changedKeys.includes('closeToTray')) {
    if (current.minimiseToTray || current.closeToTray) tray.create(menuHandlers());
    else tray.destroy();
  }

  if (changedKeys.includes('showDevelopmentEnvironment')) {
    menu.apply(menuHandlers());
    tray.refresh();
  }

  if (changedKeys.includes('hardwareAccelerationEnabled')) {
    dialogs.showMessageBox(windowManager.getMainWindow(), {
      type: 'info',
      title: 'Restart required',
      message: 'Hardware acceleration changes take effect after restarting the app.',
    });
  }

  windowManager.broadcast(EVENT.SETTINGS_CHANGED, current);
}

function applySpellChecker(current = settingsStore.getAll()) {
  const defaultSession = session.defaultSession;

  try {
    if (!current.spellCheckEnabled) {
      defaultSession.setSpellCheckerEnabled(false);
      return;
    }

    defaultSession.setSpellCheckerEnabled(true);

    const languages = current.spellCheckLanguages?.length
      ? current.spellCheckLanguages
      : [app.getLocale()].filter(Boolean);

    // Unsupported codes make Electron throw and would take the wiring down.
    const supported = defaultSession.availableSpellCheckerLanguages || [];
    const usable = languages.filter((language) => supported.includes(language));

    if (usable.length > 0) defaultSession.setSpellCheckerLanguages(usable);
  } catch (error) {
    logger.warn('spellcheck: could not be configured', error.message);
  }
}

/**
 * The dock icon.
 *
 * Packaged, macOS takes it from the bundle. Run from source it takes it from
 * `Electron.app`, which is why `npm run desktop:dev` shows the Electron atom —
 * `app.dock.setIcon` is the only thing that overrides it at runtime.
 */
function applyDockIcon() {
  if (process.platform !== 'darwin' || !app.dock) return;

  try {
    const icon = nativeImage.createFromPath(chrome.ICON_PATH);
    if (!icon.isEmpty()) app.dock.setIcon(icon);
  } catch (error) {
    logger.warn('dock: could not set icon', error.message);
  }
}

function configureSession() {
  const defaultSession = session.defaultSession;

  permissions.applyTo(defaultSession, () => windowManager.effectiveSettings());
  downloads.applyTo(defaultSession);
  applySpellChecker();
}

function attachMainWindowBehaviour(window) {
  contextMenu.applyTo(window.webContents);

  window.on('close', (event) => {
    const { closeToTray } = settingsStore.getAll();

    if (isQuitting || !closeToTray || !tray.exists()) return;

    // Keeps the socket alive and unread counts ticking with no window on screen.
    event.preventDefault();
    window.hide();
  });

  // Opt-in only, and deliberately no `preventDefault()`. On Windows the
  // minimize event is not cancellable: preventing it does not stop the
  // minimise, it just leaves the window minimised *and* hidden — which is a
  // window that reappears from the tray but no longer takes mouse input.
  // Hiding after the fact is the behaviour that actually works.
  window.on('minimize', () => {
    if (!settingsStore.get('minimiseToTray') || !tray.exists()) return;
    if (process.platform === 'darwin') return;

    window.hide();
  });

  window.webContents.on('did-finish-load', () => badge.refresh());
}

function bootstrap() {
  logger.init(app.getPath('userData'), { isPackaged: app.isPackaged });
  const currentSettings = settingsStore.init(app.getPath('userData'));
  windowState.init(app.getPath('userData'));

  logger.info('starting', app.getVersion(), process.platform, `packaged=${app.isPackaged}`);

  windowManager.setEnvironmentOverride(urlOverride());
  applyDockIcon();
  configureSession();

  ipcHandlers.register({
    onSwitchEnvironment: switchEnvironment,
    onChooseEnvironment: chooseEnvironmentFromDialog,
    // Electron menus are immutable once set, so a new set of perspectives means
    // rebuilding the whole menu bar.
    onSettingsGroupsChanged: () => menu.apply(menuHandlers()),
  });

  menu.apply(menuHandlers());

  if (currentSettings.minimiseToTray || currentSettings.closeToTray) {
    tray.create(menuHandlers());
  }

  settingsStore.onChange(applySettingsSideEffects);

  windowManager.createSplash();

  const launchedAtLogin =
    process.argv.includes('--launched-at-login') ||
    app.getLoginItemSettings().wasOpenedAsHidden === true;

  const mainWindow = windowManager.createMainWindow({
    path: pendingDeepLinkPath || '/',
    startMinimised: launchedAtLogin && currentSettings.startMinimised,
  });

  attachMainWindowBehaviour(mainWindow);
  pendingDeepLinkPath = null;

  // Everything that deliberately keeps this app alive has to stand down when
  // the user accepts an update. `isQuitting` is read by the window close
  // handler, so setting it here is what stops close-to-tray swallowing the quit.
  updater.setPrepareForQuit(() => {
    isQuitting = true;
    tray.destroy();
  });

  power.start();
  shortcuts.apply();
  updater.start();
  diagnostics.start();
}

// --- lifecycle ---------------------------------------------------------------

// Read before `whenReady`: the switch has no effect afterwards.
if (settingsStoreWouldDisableAcceleration()) {
  app.disableHardwareAcceleration();
}

/**
 * The settings store needs `app.getPath('userData')`, which is available before
 * ready — but initialising the whole store this early would fire listeners too
 * soon, so the flag is read straight off disk.
 */
function settingsStoreWouldDisableAcceleration() {
  try {
    const file = path.join(app.getPath('userData'), 'desktop-settings.json');
    const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
    return stored?.hardwareAccelerationEnabled === false;
  } catch (_error) {
    return false;
  }
}

// Unpackaged, Electron calls itself "Electron" in the macOS menu bar, the dock
// and every notification. Set before anything reads it.
app.setName(APP_NAME);
app.setAppUserModelId(APP_USER_MODEL_ID);

const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
  // A second launch (or a deep link on Windows/Linux) hands its argv to the
  // running instance below and exits.
  app.quit();
} else {
  app.on('second-instance', (event, argv) => {
    const parsed = parseDeepLinkFromArgv(argv, allowedOrigins(windowManager.effectiveSettings()));

    if (parsed) {
      windowManager.navigateMain(parsed.path);
      return;
    }

    windowManager.focus(windowManager.getMainWindow() || windowManager.createMainWindow());
  });

  // macOS delivers deep links as an event, and can do so before `ready`.
  app.on('open-url', (event, url) => {
    event.preventDefault();
    handleDeepLink(url);
  });

  app.whenReady().then(() => {
    if (app.isPackaged) {
      app.setAsDefaultProtocolClient(PROTOCOL);
    } else if (process.platform === 'win32') {
      // Unpackaged on Windows the executable is electron.exe, so the protocol
      // has to point at it explicitly or the registration is useless.
      app.setAsDefaultProtocolClient(PROTOCOL, process.execPath, [path.resolve(process.argv[1])]);
    }

    app.setAboutPanelOptions({
      applicationName: APP_NAME,
      applicationVersion: app.getVersion(),
      website: 'https://transportial.com',
    });

    // Staged drag copies from the last run; only one instance gets this far.
    fileDrag.clearStaged();
    bootstrap();
    flushPendingDeepLink();

    app.on('activate', () => {
      const window = windowManager.getMainWindow();
      if (window) {
        windowManager.focus(window);
        return;
      }

      attachMainWindowBehaviour(windowManager.createMainWindow());
    });
  });
}

app.on('window-all-closed', () => {
  // macOS apps stay running with no windows; elsewhere the tray is the only
  // reason to keep a process alive.
  if (process.platform === 'darwin') return;
  if (!updater.isQuittingForUpdate() && tray.exists() && settingsStore.get('closeToTray')) return;

  app.quit();
});

app.on('before-quit', () => {
  isQuitting = true;
  shortcuts.unregisterAll();
  power.stop();
  updater.stop();
  diagnostics.stop();
});

app.on('will-quit', () => {
  tray.destroy();
});

process.on('uncaughtException', (error) => {
  logger.error('uncaught exception', error);
});

process.on('unhandledRejection', (reason) => {
  logger.error('unhandled rejection', reason);
});

module.exports = { switchEnvironment, handleDeepLink };

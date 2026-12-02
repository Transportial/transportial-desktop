const { BrowserWindow, app, ipcMain } = require('electron');

const logger = require('../util/logger');
const settings = require('../settings/store');
const badge = require('../features/badge');
const downloads = require('../features/downloads');
const fileDrag = require('../features/fileDrag');
const notifications = require('../features/notifications');
const settingsGroups = require('../features/settingsGroups');
const tray = require('../features/tray');
const updater = require('../features/updater');
const navigation = require('../security/navigation');
const windowManager = require('../windows/windowManager');
const { allowedOrigins, listEnvironments } = require('../config/environments');
const { sanitisePath } = require('../util/deepLinkUrl');
const { INVOKE, SEND, INTERNAL } = require('./channels');

/**
 * Every entry point the renderer can call.
 *
 * The web app is trusted code, but the *page* is not a trust boundary: it
 * renders carrier chat, e-mail bodies and AI-extracted document text.  So each
 * handler checks that the caller really is an OTMS frame and validates its
 * arguments, rather than assuming a well-behaved caller.
 */

const MAXIMUM_TEXT_LENGTH = 300;

function isTrustedSender(event) {
  const url = event.senderFrame?.url || event.sender?.getURL() || '';
  const origins = allowedOrigins(windowManager.effectiveSettings());

  try {
    return origins.includes(new URL(url).origin);
  } catch (_error) {
    return false;
  }
}

/**
 * @param {string} channel
 * @param {(payload: any, event: Electron.IpcMainInvokeEvent) => any} handler
 */
function handle(channel, handler) {
  ipcMain.handle(channel, async (event, payload) => {
    if (!isTrustedSender(event)) {
      logger.warn('ipc: rejected call from untrusted frame', channel);
      return { error: 'untrusted-sender' };
    }

    try {
      return await handler(payload || {}, event);
    } catch (error) {
      logger.error('ipc: handler failed', channel, error);
      return { error: error?.message || 'failed' };
    }
  });
}

function text(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, MAXIMUM_TEXT_LENGTH);
}

function windowOf(event) {
  return BrowserWindow.fromWebContents(event.sender);
}

function register(context = {}) {
  handle(INVOKE.GET_CONTEXT, (payload, event) => {
    const window = windowOf(event);
    const meta = window ? windowManager.describe(window) : null;

    return {
      appVersion: app.getVersion(),
      isPackaged: app.isPackaged,
      platform: process.platform,
      locale: app.getLocale(),
      environment: windowManager.currentEnvironment(),
      settings: settings.getAll(),
      windowKind: meta?.kind || 'main',
      windowKey: meta?.key || null,
      updateSupported: app.isPackaged,
    };
  });

  handle(INVOKE.SET_BADGE_COUNT, (payload) => {
    const count = badge.setCount(payload.count);
    tray.refresh();
    return { count };
  });

  handle(INVOKE.FLASH_FRAME, () => {
    badge.requestAttention();
    return { ok: true };
  });

  handle(INVOKE.NOTIFY, (payload) =>
    notifications.notify({
      kind: text(payload.kind) || 'general',
      title: text(payload.title),
      body: text(payload.body),
      path: sanitisePath(payload.path) || undefined,
      silent: payload.silent === true,
    })
  );

  handle(INVOKE.OPEN_WINDOW, (payload) => {
    const path = sanitisePath(payload.path);
    if (!path) return { error: 'invalid-path' };

    const window = windowManager.createPopoutWindow({
      path,
      title: text(payload.title) || undefined,
      key: text(payload.key) || undefined,
    });

    return { id: window.id };
  });

  handle(INVOKE.WINDOW_COMMAND, (payload, event) => {
    const window = windowOf(event);
    if (!window || window.isDestroyed()) return { error: 'no-window' };

    switch (payload.command) {
      case 'minimise':
        window.minimize();
        break;
      case 'toggle-maximise':
        if (window.isMaximized()) window.unmaximize();
        else window.maximize();
        break;
      case 'close':
        window.close();
        break;
      case 'toggle-full-screen':
        window.setFullScreen(!window.isFullScreen());
        break;
      case 'always-on-top':
        window.setAlwaysOnTop(Boolean(payload.value));
        break;
      default:
        return { error: 'unknown-command' };
    }

    return { ok: true };
  });

  handle(INVOKE.GET_WINDOW_STATE, (payload, event) => {
    const window = windowOf(event);
    if (!window || window.isDestroyed()) return { error: 'no-window' };

    const meta = windowManager.describe(window);
    return {
      kind: meta?.kind || 'main',
      isFocused: window.isFocused(),
      isVisible: window.isVisible(),
      isMaximised: window.isMaximized(),
      isFullScreen: window.isFullScreen(),
      isAlwaysOnTop: window.isAlwaysOnTop(),
    };
  });

  handle(INVOKE.PRINT, (payload, event) => {
    const window = windowOf(event);
    if (!window || window.isDestroyed()) return { error: 'no-window' };

    window.webContents.print({}, () => {});
    return { ok: true };
  });

  handle(INVOKE.OPEN_EXTERNAL, (payload) => ({ ok: navigation.openExternal(payload.url) }));

  handle(INVOKE.SHOW_ITEM_IN_FOLDER, (payload) => ({
    ok: downloads.showInFolder(payload.path),
  }));

  handle(INVOKE.OPEN_PATH, async (payload) => ({ ok: await downloads.openPath(payload.path) }));

  handle(INVOKE.STAGE_FILE_DRAG, (payload) => fileDrag.stage(payload));

  ipcMain.on(SEND.START_FILE_DRAG, (event, payload) => {
    if (!isTrustedSender(event)) {
      logger.warn('ipc: rejected drag from untrusted frame');
      return;
    }
    try {
      fileDrag.startDrag(event.sender, payload?.token);
    } catch (error) {
      logger.error('ipc: start drag failed', error);
    }
  });

  handle(INVOKE.SETTINGS_GET, () => settings.getAll());

  handle(INVOKE.SETTINGS_SET, (payload) => settings.set(payload));

  handle(INVOKE.SETTINGS_GROUPS_SET, (payload) => {
    const { changed, settingsGroups: groups } = settingsGroups.set(payload);

    // Only on a real change: the app republishes on every settings fetch, and
    // rebuilding the menu closes one the user may have open.
    if (changed && context.onSettingsGroupsChanged) context.onSettingsGroupsChanged();

    return { ok: true, count: groups.length };
  });

  handle(INVOKE.ENVIRONMENTS_LIST, () => ({
    current: windowManager.currentEnvironment(),
    environments: listEnvironments({
      customUrl: settings.get('customUrl'),
      includeDevelopment: settings.get('showDevelopmentEnvironment'),
    }),
  }));

  handle(INVOKE.ENVIRONMENT_SWITCH, (payload) =>
    context.onSwitchEnvironment
      ? context.onSwitchEnvironment(payload)
      : { error: 'not-supported' }
  );

  handle(INVOKE.UPDATE_CHECK, () => updater.check({ silent: false }));
  handle(INVOKE.UPDATE_INSTALL, () => ({ ok: updater.install() }));

  // --- the shell's own pages (offline / splash) ---
  // These are file:// pages, so they cannot pass `isTrustedSender`; they are
  // registered separately and do nothing an attacker could exploit.
  ipcMain.on(INTERNAL.RETRY_LOAD, (event) => {
    const window = windowOf(event);
    if (window) windowManager.reload(window);
  });

  ipcMain.on(INTERNAL.OPEN_SETTINGS, () => {
    if (context.onChooseEnvironment) context.onChooseEnvironment();
  });

  ipcMain.on(INTERNAL.QUIT, () => app.quit());
}

module.exports = { register, isTrustedSender, text };

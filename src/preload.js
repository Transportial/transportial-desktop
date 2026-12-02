const { contextBridge, ipcRenderer, webUtils } = require('electron');

/**
 * The bridge between the OTMS web app and the shell.
 *
 * Self-contained on purpose: this preload runs sandboxed, where `require()` can
 * only load `electron` — a relative import of ../ipc/channels would throw and
 * leave the page with no bridge at all.  The channel names are therefore
 * duplicated here and kept honest by `test/preload.test.js`, which fails the
 * build if they ever drift from `ipc/channels.js`.
 *
 * Only plain, cloneable data crosses this boundary; the renderer never sees an
 * IpcRendererEvent, a BrowserWindow, or anything else it could reach back
 * through.
 */

const INVOKE = {
  GET_CONTEXT: 'desktop:app:get-context',
  SET_BADGE_COUNT: 'desktop:badge:set',
  FLASH_FRAME: 'desktop:window:flash',
  NOTIFY: 'desktop:notification:show',
  OPEN_WINDOW: 'desktop:window:open',
  WINDOW_COMMAND: 'desktop:window:command',
  GET_WINDOW_STATE: 'desktop:window:get-state',
  OPEN_EXTERNAL: 'desktop:shell:open-external',
  SHOW_ITEM_IN_FOLDER: 'desktop:shell:show-item',
  OPEN_PATH: 'desktop:shell:open-path',
  SETTINGS_GET: 'desktop:settings:get',
  SETTINGS_SET: 'desktop:settings:set',
  SETTINGS_GROUPS_SET: 'desktop:settingsGroups:set',
  ENVIRONMENTS_LIST: 'desktop:environment:list',
  ENVIRONMENT_SWITCH: 'desktop:environment:switch',
  UPDATE_CHECK: 'desktop:update:check',
  UPDATE_INSTALL: 'desktop:update:install',
  PRINT: 'desktop:window:print',
  STAGE_FILE_DRAG: 'desktop:file:stage-drag',
};

const SEND = {
  START_FILE_DRAG: 'desktop:file:start-drag',
};

const INTERNAL = {
  RETRY_LOAD: 'desktop:internal:retry-load',
  OPEN_SETTINGS: 'desktop:internal:open-settings',
  QUIT: 'desktop:internal:quit',
};

const EVENT = {
  NAVIGATE: 'desktop:navigate',
  COMMAND: 'desktop:command',
  POWER_RESUME: 'desktop:power:resume',
  ONLINE_STATUS: 'desktop:network:status',
  DOWNLOAD_PROGRESS: 'desktop:download:progress',
  SETTINGS_CHANGED: 'desktop:settings:changed',
  UPDATE_STATUS: 'desktop:update:status',
  WINDOW_STATE: 'desktop:window:state',
};

/**
 * Wraps a renderer callback so the IPC event object stays on this side of the
 * bridge, and hands back an unsubscribe function — React effects need one.
 */
function subscribe(channel, callback) {
  if (typeof callback !== 'function') return () => {};

  const listener = (event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);

  return () => ipcRenderer.removeListener(channel, listener);
}

const api = {
  isDesktop: true,
  platform: process?.platform || 'unknown',
  versions: {
    electron: process?.versions?.electron || '',
    chrome: process?.versions?.chrome || '',
    node: process?.versions?.node || '',
  },

  /** App version, window kind, current environment and settings in one round-trip. */
  getContext: () => ipcRenderer.invoke(INVOKE.GET_CONTEXT),

  // --- presence ---
  setBadgeCount: (count) => ipcRenderer.invoke(INVOKE.SET_BADGE_COUNT, { count }),
  requestAttention: () => ipcRenderer.invoke(INVOKE.FLASH_FRAME),

  /**
   * @param {{kind?: string, title?: string, body?: string, path?: string, silent?: boolean}} payload
   */
  notify: (payload) => ipcRenderer.invoke(INVOKE.NOTIFY, payload),

  // --- windows ---
  openWindow: (payload) => ipcRenderer.invoke(INVOKE.OPEN_WINDOW, payload),
  getWindowState: () => ipcRenderer.invoke(INVOKE.GET_WINDOW_STATE),
  window: {
    minimise: () => ipcRenderer.invoke(INVOKE.WINDOW_COMMAND, { command: 'minimise' }),
    toggleMaximise: () => ipcRenderer.invoke(INVOKE.WINDOW_COMMAND, { command: 'toggle-maximise' }),
    close: () => ipcRenderer.invoke(INVOKE.WINDOW_COMMAND, { command: 'close' }),
    toggleFullScreen: () =>
      ipcRenderer.invoke(INVOKE.WINDOW_COMMAND, { command: 'toggle-full-screen' }),
    setAlwaysOnTop: (enabled) =>
      ipcRenderer.invoke(INVOKE.WINDOW_COMMAND, { command: 'always-on-top', value: Boolean(enabled) }),
    print: () => ipcRenderer.invoke(INVOKE.PRINT),
  },

  // --- shell events ---
  onNavigate: (callback) => subscribe(EVENT.NAVIGATE, callback),
  onCommand: (callback) => subscribe(EVENT.COMMAND, callback),
  onPowerResume: (callback) => subscribe(EVENT.POWER_RESUME, callback),
  onOnlineStatus: (callback) => subscribe(EVENT.ONLINE_STATUS, callback),
  onDownloadProgress: (callback) => subscribe(EVENT.DOWNLOAD_PROGRESS, callback),
  onSettingsChanged: (callback) => subscribe(EVENT.SETTINGS_CHANGED, callback),
  onUpdateStatus: (callback) => subscribe(EVENT.UPDATE_STATUS, callback),
  onWindowState: (callback) => subscribe(EVENT.WINDOW_STATE, callback),

  // --- files ---
  downloads: {
    showInFolder: (filePath) => ipcRenderer.invoke(INVOKE.SHOW_ITEM_IN_FOLDER, { path: filePath }),
    open: (filePath) => ipcRenderer.invoke(INVOKE.OPEN_PATH, { path: filePath }),
  },

  /**
   * Native drag-out (into an e-mail, onto the desktop).  `stageDrag` copies a
   * document the app fetched into a temp file and returns `{token}`;
   * `startDrag(token)` must be called from `dragstart` itself.  Finished
   * downloads arrive with their own `dragToken`.
   */
  files: {
    stageDrag: (fileName, bytes) => ipcRenderer.invoke(INVOKE.STAGE_FILE_DRAG, { fileName, bytes }),
    startDrag: (token) => ipcRenderer.send(SEND.START_FILE_DRAG, { token }),
  },

  /**
   * Electron 32 removed `File.path`, which the document upload used to read
   * for drag-and-dropped files.  This is the supported replacement.
   */
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch (_error) {
      return '';
    }
  },

  // --- preferences ---
  settings: {
    get: () => ipcRenderer.invoke(INVOKE.SETTINGS_GET),
    set: (patch) => ipcRenderer.invoke(INVOKE.SETTINGS_SET, patch),
  },
  // The app tells the shell which perspectives to offer in its menu; the shell
  // has no session, so it cannot know them any other way.
  settingsGroups: {
    set: (payload) => ipcRenderer.invoke(INVOKE.SETTINGS_GROUPS_SET, payload),
  },
  environments: {
    list: () => ipcRenderer.invoke(INVOKE.ENVIRONMENTS_LIST),
    switchTo: (payload) => ipcRenderer.invoke(INVOKE.ENVIRONMENT_SWITCH, payload),
  },
  updates: {
    check: () => ipcRenderer.invoke(INVOKE.UPDATE_CHECK),
    install: () => ipcRenderer.invoke(INVOKE.UPDATE_INSTALL),
  },

  openExternal: (url) => ipcRenderer.invoke(INVOKE.OPEN_EXTERNAL, { url }),
};

/**
 * Actions for the shell's own offline/splash pages.
 *
 * They load into the *same* window as the app — a window's preload is fixed at
 * creation, so there is one preload for both — and the offline page is the only
 * way back when the platform is unreachable. Scoped to `file:` so the remote
 * app can never reach `quit()`.
 */
const shellPageApi = {
  retry: () => ipcRenderer.send(INTERNAL.RETRY_LOAD),
  chooseEnvironment: () => ipcRenderer.send(INTERNAL.OPEN_SETTINGS),
  quit: () => ipcRenderer.send(INTERNAL.QUIT),
};

const isShellPage = typeof location !== 'undefined' && location.protocol === 'file:';

if (isShellPage) {
  contextBridge.exposeInMainWorld('shellPage', shellPageApi);
} else {
  contextBridge.exposeInMainWorld('transportialDesktop', api);
}

// Exported for the parity test only; `module` does not exist in the sandboxed
// renderer, so this is a no-op at runtime.
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { INVOKE, SEND, EVENT, INTERNAL, api, shellPageApi };
}

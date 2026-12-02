import { vi } from 'vitest';

/**
 * Stand-in for the `electron` module so the shell's logic can be unit tested in
 * plain Node.  Only the surface the modules under test actually touch is
 * implemented — anything missing should fail loudly rather than silently
 * pretend to work.
 */

export const shownNotifications = [];

export class Notification {
  static isSupported() {
    return true;
  }

  constructor(options) {
    this.options = options;
    this.listeners = {};
  }

  on(eventName, listener) {
    this.listeners[eventName] = listener;
    return this;
  }

  show() {
    shownNotifications.push(this.options);
  }
}

export const app = {
  getVersion: () => '1.0.0',
  getLocale: () => 'en-GB',
  getPath: () => '/tmp/transportial-desktop-test',
  isPackaged: false,
  setBadgeCount: vi.fn(() => true),
  getAppMetrics: vi.fn(() => []),
  getFileIcon: vi.fn(() => Promise.resolve({ isEmpty: () => false, kind: 'file-icon' })),
  addRecentDocument: vi.fn(),
  dock: { setBadge: vi.fn(), bounce: vi.fn(), downloadFinished: vi.fn() },
  quit: vi.fn(),
  name: 'Transportial OTMS',
};

export const shell = {
  openExternal: vi.fn(() => Promise.resolve()),
  showItemInFolder: vi.fn(),
  openPath: vi.fn(() => Promise.resolve('')),
};

export const nativeImage = {
  createFromDataURL: vi.fn((url) => ({ url })),
  createFromPath: vi.fn(() => ({ resize: vi.fn(() => ({})) })),
  createEmpty: vi.fn(() => ({ isEmpty: () => true })),
};

export const nativeTheme = { shouldUseDarkColors: false };

export const screen = { getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 1680, height: 1050 } }] };

let nextWindowId = 1;

export const BrowserWindow = Object.assign(
  vi.fn(function BrowserWindowMock() {
    this.id = nextWindowId;
    nextWindowId += 1;

    this.webContents = {
      send: vi.fn(),
      on: vi.fn(),
      getURL: vi.fn(() => ''),
      getZoomLevel: vi.fn(() => 0),
      setZoomLevel: vi.fn(),
      setWindowOpenHandler: vi.fn(),
      forcefullyCrashRenderer: vi.fn(),
      print: vi.fn(),
    };
    this.destroyed = false;
    this.visible = false;
    this.minimised = false;
    this.enabled = true;

    this.isDestroyed = () => this.destroyed;
    this.isFocused = () => false;
    this.isVisible = () => this.visible;
    this.isMinimized = () => this.minimised;
    this.show = vi.fn(() => {
      this.visible = true;
    });
    this.hide = vi.fn(() => {
      this.visible = false;
    });
    this.restore = vi.fn(() => {
      this.minimised = false;
    });
    this.minimize = vi.fn(() => {
      this.minimised = true;
    });
    this.focus = vi.fn();
    this.moveTop = vi.fn();
    this.setEnabled = vi.fn((value) => {
      this.enabled = value;
    });
    this.flashFrame = vi.fn();
    this.setOverlayIcon = vi.fn();
    this.on = vi.fn();
    this.once = vi.fn();
    this.removeListener = vi.fn();
    this.loadURL = vi.fn(() => Promise.resolve());
    this.loadFile = vi.fn(() => Promise.resolve());
  }),
  {
    fromId: vi.fn(() => null),
    fromWebContents: vi.fn(() => null),
    getAllWindows: vi.fn(() => []),
  }
);

export const ipcMain = { handle: vi.fn(), on: vi.fn() };
export const ipcRenderer = { invoke: vi.fn(), on: vi.fn(), removeListener: vi.fn(), send: vi.fn() };
export const contextBridge = { exposeInMainWorld: vi.fn() };
export const webUtils = { getPathForFile: vi.fn(() => '/tmp/file.pdf') };
export const globalShortcut = {
  register: vi.fn(() => true),
  unregister: vi.fn(),
  unregisterAll: vi.fn(),
};
export const powerMonitor = { on: vi.fn() };
export const net = { isOnline: vi.fn(() => true) };
export const dialog = { showMessageBox: vi.fn(() => Promise.resolve({ response: 1 })) };
export const session = { defaultSession: { on: vi.fn() } };

export const Menu = {
  buildFromTemplate: vi.fn((template) => ({ template, popup: vi.fn() })),
  setApplicationMenu: vi.fn(),
};

export class MenuItem {
  constructor(options) {
    Object.assign(this, options);
  }
}

export class Tray {
  constructor() {
    this.listeners = {};
  }

  on(eventName, listener) {
    this.listeners[eventName] = listener;
  }

  setToolTip() {}

  setContextMenu() {}

  isDestroyed() {
    return false;
  }

  destroy() {}
}

export default {
  app,
  shell,
  nativeImage,
  nativeTheme,
  screen,
  BrowserWindow,
  ipcMain,
  ipcRenderer,
  contextBridge,
  webUtils,
  globalShortcut,
  powerMonitor,
  net,
  dialog,
  session,
  Menu,
  MenuItem,
  Notification,
  Tray,
};

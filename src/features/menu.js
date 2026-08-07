const { Menu, app, shell } = require('electron');

const logger = require('../util/logger');
const settings = require('../settings/store');
const commands = require('./commands');
const settingsGroups = require('./settingsGroups');
const navigation = require('../security/navigation');
const windowManager = require('../windows/windowManager');
const { listEnvironments } = require('../config/environments');

/**
 * The native application menu.
 *
 * Beyond the platform-standard Edit/View/Window roles (which a browser tab
 * gives you for free but an Electron window does not), the Go menu mirrors the
 * app's own navigation shortcuts — Ctrl+D on macOS, Alt+D elsewhere, exactly
 * what `utils/keyBindings.js` binds.  Routing them through the menu makes them
 * work while the caret sits in a form field, where the in-page handler
 * deliberately bails out.
 *
 * Accelerators avoid CommandOrControl+1…9: the app uses those to switch detail
 * tabs, and a menu accelerator would swallow the key before the page saw it.
 */

const DOCUMENTATION_URL = 'https://transportial.com/support';

const isMac = () => process.platform === 'darwin';

/** Matches `isNavModifierPressed()` in the web app. */
const navigationAccelerator = (key) => (isMac() ? `Control+${key}` : `Alt+${key}`);

/**
 * Matches `isSettingsGroupModifierPressed()` in the web app: the navigation
 * modifier plus Shift. The plain navigation shortcuts all require Shift to be
 * up, so the two sets cannot collide.
 */
const settingsGroupAccelerator = (key) =>
  isMac() ? `Control+Shift+${key}` : `Alt+Shift+${key}`;

const GO_ITEMS = [
  { label: 'Dashboard', path: '/dashboard', key: 'D' },
  { label: 'Planboard', path: '/planBoard', key: null },
  { label: 'Planner', path: '/planner', key: null },
  { label: 'Map planning', path: '/map-planning', key: null },
  { label: 'Trips', path: '/trips', key: null },
  { label: 'Transport orders', path: '/transportOrders', key: 'O' },
  { label: 'Vehicles', path: '/vehicles', key: 'V' },
  { label: 'Chauffeurs', path: '/chauffeurs', key: 'C' },
  { label: 'Fleets', path: '/fleets', key: 'F' },
  { label: 'Locations', path: '/locations', key: 'L' },
  { label: 'Messages', path: '/messages', key: 'M' },
  { label: 'Notifications', path: '/notifications', key: null },
];

function focusedAppWindow() {
  const windows = windowManager.appWindows();
  return windows.find((window) => window.isFocused()) || windowManager.getMainWindow();
}

function environmentSubmenu(handlers) {
  const current = windowManager.currentEnvironment();
  const environments = listEnvironments({
    customUrl: settings.get('customUrl'),
    includeDevelopment: settings.get('showDevelopmentEnvironment'),
  });

  return environments.map((environment) => ({
    label: environment.label,
    type: 'radio',
    checked: environment.url === current.url,
    click: () => handlers.onSwitchEnvironment(environment.id),
  }));
}

function fileMenu() {
  return {
    label: 'File',
    submenu: [
      {
        label: 'New transport order',
        accelerator: 'CommandOrControl+Shift+O',
        click: () => commands.send(commands.COMMANDS.NEW_TRANSPORT_ORDER),
      },
      {
        label: 'New trip',
        accelerator: 'CommandOrControl+Shift+T',
        click: () => commands.send(commands.COMMANDS.NEW_TRIP),
      },
      { type: 'separator' },
      {
        label: 'New window',
        accelerator: 'CommandOrControl+Shift+N',
        click: () => windowManager.createPopoutWindow({ path: '/dashboard' }),
      },
      {
        label: 'Detach current view to its own window',
        accelerator: 'CommandOrControl+Shift+D',
        click: () => commands.send(commands.COMMANDS.POPOUT_CURRENT),
      },
      { type: 'separator' },
      {
        label: 'Print…',
        accelerator: 'CommandOrControl+P',
        click: () => {
          const window = focusedAppWindow();
          if (window) window.webContents.print({}, () => {});
        },
      },
      { type: 'separator' },
      isMac() ? { role: 'close' } : { role: 'quit' },
    ],
  };
}

function editMenu() {
  return {
    label: 'Edit',
    submenu: [
      { role: 'undo' },
      { role: 'redo' },
      { type: 'separator' },
      { role: 'cut' },
      { role: 'copy' },
      { role: 'paste' },
      { role: 'pasteAndMatchStyle' },
      { role: 'delete' },
      { role: 'selectAll' },
      { type: 'separator' },
      {
        label: 'Search…',
        accelerator: 'CommandOrControl+F',
        click: () => commands.send(commands.COMMANDS.FOCUS_SEARCH),
      },
    ],
  };
}

function viewMenu() {
  return {
    label: 'View',
    submenu: [
      {
        label: 'Reload',
        accelerator: 'CommandOrControl+R',
        // Not `role: 'reload'` — when the offline page is showing, a plain
        // reload would just reload the offline page instead of retrying the app.
        click: () => windowManager.reload(focusedAppWindow()),
      },
      {
        label: 'Reload all windows',
        accelerator: 'CommandOrControl+Shift+R',
        click: () => windowManager.reloadAll(),
      },
      { type: 'separator' },
      { role: 'resetZoom' },
      { role: 'zoomIn' },
      { role: 'zoomOut' },
      { type: 'separator' },
      { role: 'togglefullscreen' },
      {
        label: 'Keep window on top',
        type: 'checkbox',
        checked: Boolean(focusedAppWindow()?.isAlwaysOnTop()),
        click: (menuItem) => {
          const window = focusedAppWindow();
          if (window) window.setAlwaysOnTop(menuItem.checked);
        },
      },
      { type: 'separator' },
      { role: 'toggleDevTools' },
    ],
  };
}

function goMenu() {
  return {
    label: 'Go',
    submenu: GO_ITEMS.map((item) => ({
      label: item.label,
      accelerator: item.key ? navigationAccelerator(item.key) : undefined,
      click: () => windowManager.navigateMain(item.path),
    })),
  };
}

/**
 * The user's settings groups, each showing the key that switches to it — the
 * menu is where those shortcuts become discoverable, and going through it also
 * makes them work while the caret is in a form field, where the in-page handler
 * deliberately bails out.
 *
 * Returns null when the app has not published any groups (not signed in yet, or
 * a user who belongs to none), so the menu bar does not carry an empty item.
 */
function perspectiveMenu() {
  const groups = settingsGroups.getAll();
  if (!groups.length) return null;

  const activeId = settingsGroups.getActiveId();

  return {
    label: 'Perspective',
    submenu: groups.map((group) => ({
      label: group.name,
      // Radio rather than plain items: exactly one perspective is in effect,
      // and the tick is the only place the shell shows which.
      type: 'radio',
      checked: group.id === activeId,
      accelerator: group.shortcut ? settingsGroupAccelerator(group.shortcut) : undefined,
      click: () =>
        commands.send(commands.COMMANDS.SWITCH_SETTINGS_GROUP, { settingsGroupId: group.id }),
    })),
  };
}

function windowMenu() {
  return {
    label: 'Window',
    submenu: [
      { role: 'minimize' },
      { role: 'zoom' },
      ...(isMac()
        ? [{ type: 'separator' }, { role: 'front' }, { type: 'separator' }, { role: 'window' }]
        : [{ role: 'close' }]),
    ],
  };
}

function helpMenu(handlers) {
  return {
    role: 'help',
    submenu: [
      {
        label: 'Keyboard shortcuts',
        accelerator: 'CommandOrControl+/',
        click: () => commands.send(commands.COMMANDS.OPEN_SHORTCUTS),
      },
      { label: 'Documentation', click: () => navigation.openExternal(DOCUMENTATION_URL) },
      { type: 'separator' },
      {
        label: 'Open log file',
        click: () => {
          const logFile = require('../util/logger').getLogFile();
          if (logFile) shell.showItemInFolder(logFile);
        },
      },
      { label: 'Check for updates…', click: () => handlers.onCheckForUpdates() },
      ...(isMac() ? [] : [{ type: 'separator' }, { role: 'about' }]),
    ],
  };
}

function applicationMenu(handlers) {
  return {
    label: app.name,
    submenu: [
      { role: 'about' },
      { label: 'Check for updates…', click: () => handlers.onCheckForUpdates() },
      { type: 'separator' },
      {
        label: 'Desktop settings…',
        accelerator: 'CommandOrControl+,',
        click: () => windowManager.navigateMain('/settings/desktop'),
      },
      { label: 'Environment', submenu: environmentSubmenu(handlers) },
      { type: 'separator' },
      { role: 'services' },
      { type: 'separator' },
      { role: 'hide' },
      { role: 'hideOthers' },
      { role: 'unhide' },
      { type: 'separator' },
      { role: 'quit' },
    ],
  };
}

/**
 * Rebuilt whenever something it displays changes (environment, always-on-top),
 * because Electron menus are immutable once set.
 *
 * @param {{onSwitchEnvironment: (id: string) => void, onCheckForUpdates: () => void}} handlers
 */
function build(handlers) {
  const perspective = perspectiveMenu();

  const template = [
    ...(isMac() ? [applicationMenu(handlers)] : []),
    fileMenu(),
    editMenu(),
    viewMenu(),
    goMenu(),
    // Omitted entirely when the app has published no groups.
    ...(perspective ? [perspective] : []),
    windowMenu(),
    ...(isMac()
      ? []
      : [
          {
            label: 'Settings',
            submenu: [
              {
                label: 'Desktop settings…',
                accelerator: 'CommandOrControl+,',
                click: () => windowManager.navigateMain('/settings/desktop'),
              },
              { label: 'Environment', submenu: environmentSubmenu(handlers) },
            ],
          },
        ]),
    helpMenu(handlers),
  ];

  return Menu.buildFromTemplate(template);
}

function apply(handlers = {}) {
  const safeHandlers = {
    onSwitchEnvironment: handlers.onSwitchEnvironment || (() => {}),
    onCheckForUpdates: handlers.onCheckForUpdates || (() => {}),
  };

  try {
    Menu.setApplicationMenu(build(safeHandlers));
  } catch (error) {
    logger.error('menu: failed to build application menu', error);
  }
}

module.exports = {
  GO_ITEMS,
  navigationAccelerator,
  settingsGroupAccelerator,
  perspectiveMenu,
  build,
  apply,
};

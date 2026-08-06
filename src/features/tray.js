const { Menu, Tray, nativeImage } = require('electron');

const logger = require('../util/logger');
const settings = require('../settings/store');
const badge = require('./badge');
const commands = require('./commands');
const chrome = require('../windows/chrome');
const windowManager = require('../windows/windowManager');
const { listEnvironments } = require('../config/environments');

/**
 * Tray / menu-bar presence.
 *
 * Lets the app stay live with no window on screen — the socket keeps running,
 * unread counts keep updating, and a planner can jump straight to the planboard
 * or start a transport order without hunting for the window first.
 */

const QUICK_LINKS = [
  { label: 'Dashboard', path: '/dashboard' },
  { label: 'Planboard', path: '/planBoard' },
  { label: 'Planner', path: '/planner' },
  { label: 'Trips', path: '/trips' },
  { label: 'Transport orders', path: '/transportOrders' },
  { label: 'Messages', path: '/messages' },
];

let tray = null;
let onSwitchEnvironment = () => {};
let onCheckForUpdates = () => {};

function trayImage() {
  // The mark is roughly 2.2:1, so only the height is pinned — forcing a square
  // would squash it into an unrecognisable blob in the menu bar.
  const height = process.platform === 'darwin' ? 16 : 24;
  return nativeImage.createFromPath(chrome.TRAY_ICON_PATH).resize({ height });
}

function buildMenu() {
  const unread = badge.getCount();
  const environments = listEnvironments({
    customUrl: settings.get('customUrl'),
    includeDevelopment: settings.get('showDevelopmentEnvironment'),
  });
  const current = windowManager.currentEnvironment();

  return Menu.buildFromTemplate([
    {
      label: 'Open Transportial',
      click: () => windowManager.focus(windowManager.getMainWindow() || windowManager.createMainWindow()),
    },
    { type: 'separator' },
    ...QUICK_LINKS.map((link) => ({
      label: link.label === 'Messages' && unread > 0 ? `Messages (${unread})` : link.label,
      click: () => windowManager.navigateMain(link.path),
    })),
    { type: 'separator' },
    {
      label: 'New transport order',
      click: () => commands.send(commands.COMMANDS.NEW_TRANSPORT_ORDER),
    },
    { label: 'New trip', click: () => commands.send(commands.COMMANDS.NEW_TRIP) },
    { type: 'separator' },
    {
      label: 'Environment',
      submenu: environments.map((environment) => ({
        label: environment.label,
        type: 'radio',
        checked: environment.url === current.url,
        click: () => onSwitchEnvironment(environment.id),
      })),
    },
    { label: 'Check for updates…', click: () => onCheckForUpdates() },
    { label: 'Desktop settings', click: () => windowManager.navigateMain('/settings/desktop') },
    { type: 'separator' },
    { label: 'Quit Transportial', role: 'quit' },
  ]);
}

function refresh() {
  if (!tray || tray.isDestroyed()) return;

  const unread = badge.getCount();
  tray.setToolTip(unread > 0 ? `Transportial — ${unread} unread` : 'Transportial');
  tray.setContextMenu(buildMenu());
}

/**
 * @param {{onSwitchEnvironment: (id: string) => void, onCheckForUpdates: () => void}} handlers
 */
function create(handlers = {}) {
  if (tray && !tray.isDestroyed()) return tray;

  onSwitchEnvironment = handlers.onSwitchEnvironment || onSwitchEnvironment;
  onCheckForUpdates = handlers.onCheckForUpdates || onCheckForUpdates;

  try {
    tray = new Tray(trayImage());
  } catch (error) {
    logger.error('tray: could not be created', error);
    return null;
  }

  // On Windows and Linux a plain click is expected to toggle the window; macOS
  // opens the menu instead, which is what users there expect from a menu bar.
  tray.on('click', () => {
    if (process.platform === 'darwin') return;

    const window = windowManager.getMainWindow();
    if (window && window.isVisible() && window.isFocused()) {
      window.hide();
      return;
    }

    windowManager.focus(window || windowManager.createMainWindow());
  });

  refresh();
  return tray;
}

function destroy() {
  if (tray && !tray.isDestroyed()) tray.destroy();
  tray = null;
}

function exists() {
  return Boolean(tray && !tray.isDestroyed());
}

module.exports = { QUICK_LINKS, create, refresh, destroy, exists };

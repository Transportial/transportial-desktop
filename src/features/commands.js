const { EVENT } = require('../ipc/channels');
const windowManager = require('../windows/windowManager');

/**
 * Commands the native chrome (menu bar, tray, global shortcut) asks the web app
 * to perform.  The shell deliberately does not know *how* any of these work —
 * "new transport order" opens a stacked form the app already owns, so the menu
 * item reuses that flow instead of re-implementing it behind a URL.
 */

const COMMANDS = {
  NEW_TRANSPORT_ORDER: 'new-transport-order',
  NEW_TRIP: 'new-trip',
  FOCUS_SEARCH: 'focus-search',
  OPEN_SHORTCUTS: 'open-shortcuts',
  POPOUT_CURRENT: 'popout-current',
  SWITCH_SETTINGS_GROUP: 'switch-settings-group',
};

/**
 * Sends to the focused app window when there is one, so "New trip" opens where
 * the planner is looking rather than always in the main window.
 *
 * @param {string} command
 * @param {object} [payload]
 */
function send(command, payload = {}) {
  const windows = windowManager.appWindows();
  const target = windows.find((window) => window.isFocused()) || windowManager.getMainWindow();

  if (!target) return false;

  windowManager.focus(target);
  windowManager.sendTo(target, EVENT.COMMAND, { command, ...payload });
  return true;
}

module.exports = { COMMANDS, send };

const { globalShortcut } = require('electron');

const logger = require('../util/logger');
const settings = require('../settings/store');
const { isValidAccelerator } = require('../settings/schema');
const windowManager = require('../windows/windowManager');

/**
 * One system-wide shortcut that summons (or hides) the app from any other
 * application — the dispatcher equivalent of a quick-launch: a driver calls,
 * you hit the key, the planboard is in front of you.
 *
 * Deliberately just one, and switchable off: global shortcuts are stolen from
 * every other app on the machine, so squatting on several would be hostile.
 */

let registered = null;

function toggleVisibility() {
  const window = windowManager.getMainWindow();

  if (!window) {
    windowManager.createMainWindow();
    return;
  }

  if (window.isVisible() && window.isFocused()) {
    window.hide();
    return;
  }

  windowManager.focus(window);
}

function unregister() {
  if (!registered) return;

  try {
    globalShortcut.unregister(registered);
  } catch (error) {
    logger.warn('shortcuts: failed to unregister', error.message);
  }

  registered = null;
}

/** Re-reads settings and re-registers; safe to call on every settings change. */
function apply() {
  unregister();

  if (!settings.get('globalShortcutEnabled')) return null;

  const accelerator = settings.get('globalShortcut');
  if (!isValidAccelerator(accelerator)) {
    logger.warn('shortcuts: invalid accelerator, skipping', accelerator);
    return null;
  }

  try {
    // Another app may already own the combination; Electron reports that as a
    // false return rather than throwing, and it is not worth interrupting the
    // user over.
    const success = globalShortcut.register(accelerator, toggleVisibility);
    if (!success) {
      logger.warn('shortcuts: accelerator already taken', accelerator);
      return null;
    }
  } catch (error) {
    logger.warn('shortcuts: registration failed', error.message);
    return null;
  }

  registered = accelerator;
  return accelerator;
}

function unregisterAll() {
  registered = null;
  globalShortcut.unregisterAll();
}

module.exports = { apply, unregister, unregisterAll, toggleVisibility, getRegistered: () => registered };

const { dialog } = require('electron');

const logger = require('../util/logger');

/**
 * Every modal the shell shows goes through here.
 *
 * On Windows a message box with a parent window *disables that window* for as
 * long as the dialog is up — that is what "modal" means to the OS. Two things
 * then bite, and both present to the user as "the app froze":
 *
 *   - A dialog raised against a window that is hidden in the tray (the default,
 *     `closeToTray`) or minimised. The background update check finishes a
 *     download hours after the planner closed the window; the prompt attaches to
 *     a window that is not on screen. They click the tray, the window comes
 *     back, paints — and ignores every click, because it is disabled by a dialog
 *     they were never shown.
 *   - Two dialogs at once. An update prompt landing while an environment switch
 *     is being confirmed stacks modals on the same window, and answering the top
 *     one does not reliably hand input back.
 *
 * So the owner is put on screen *before* anything modal is attached to it, and
 * dialogs are serialised.  `hasOpenModal` lets the window code recognise a
 * window that is deliberately disabled and leave it alone.
 */

/** @type {Map<number, number>} window id → open modal count */
const openModals = new Map();

/** Tail of the serialisation chain; every dialog waits for the previous one. */
let queue = Promise.resolve();

/**
 * Is this window currently owning a dialog?  A window in that state is disabled
 * by the OS on purpose — raising it or re-enabling it fights the dialog.
 *
 * @param {import('electron').BrowserWindow|null} window
 */
function hasOpenModal(window) {
  if (!window || window.isDestroyed()) return false;
  return (openModals.get(window.id) || 0) > 0;
}

/**
 * A window can only own a modal the user is able to see and answer.  Returns
 * null when there is no usable owner, which means the dialog goes up parentless
 * rather than against something invisible.
 */
function revealOwner(window) {
  if (!window || window.isDestroyed()) return null;

  try {
    if (window.isMinimized()) window.restore();
    if (!window.isVisible()) window.show();
    window.focus();
  } catch (error) {
    logger.warn('dialogs: could not reveal the owner window', error.message);
    return null;
  }

  return window.isDestroyed() ? null : window;
}

function track(windowId, delta) {
  const next = (openModals.get(windowId) || 0) + delta;
  if (next > 0) openModals.set(windowId, next);
  else openModals.delete(windowId);
}

/**
 * @param {import('electron').BrowserWindow|null} window owner, or null for a
 *   parentless dialog
 * @param {Electron.MessageBoxOptions} options `signal` (AbortSignal) withdraws
 *   the dialog; it then resolves with `cancelId`
 * @returns {Promise<Electron.MessageBoxReturnValue>}
 */
function showMessageBox(window, options) {
  const run = async () => {
    const owner = revealOwner(window);
    if (!owner) return dialog.showMessageBox(options);

    // The dialog must never outlive its owner: a box parented to a destroyed
    // window may never resolve, and everything queued behind it — every future
    // dialog in the app — would silently wait forever.
    const controller = new AbortController();
    const abort = () => controller.abort();

    if (options.signal) {
      if (options.signal.aborted) abort();
      else options.signal.addEventListener('abort', abort, { once: true });
    }

    owner.once('closed', abort);
    track(owner.id, 1);
    try {
      return await dialog.showMessageBox(owner, { ...options, signal: controller.signal });
    } finally {
      track(owner.id, -1);
      owner.removeListener('closed', abort);
    }
  };

  // Both arms run it: a dialog that rejected must not wedge the queue for
  // every dialog after it.
  const result = queue.then(run, run);
  queue = result.then(
    () => {},
    () => {}
  );

  return result;
}

/** Test seam — a window destroyed mid-dialog would otherwise leak its count. */
function forget(windowId) {
  openModals.delete(windowId);
}

module.exports = { showMessageBox, hasOpenModal, forget };

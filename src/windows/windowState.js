const fs = require('fs');
const path = require('path');

const logger = require('../util/logger');

/**
 * Remembers window geometry between runs, keyed per window kind ("main",
 * "popout:planboard", ...) so a dispatcher's second monitor layout survives a
 * restart.
 *
 * The clamping matters more than the persistence: planners undock laptops, and
 * restoring a window onto a display that no longer exists puts it off-screen
 * with no way to drag it back.
 */

const MINIMUM_WIDTH = 940;
const MINIMUM_HEIGHT = 600;

const DEFAULT_BOUNDS = { width: 1440, height: 900 };

let filePath = null;
let cached = null;

function load() {
  if (!filePath) return {};

  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) || {};
  } catch (_e) {
    return {};
  }
}

function persist() {
  if (!filePath || !cached) return;

  try {
    fs.writeFileSync(`${filePath}.tmp`, JSON.stringify(cached, null, 2), 'utf8');
    fs.renameSync(`${filePath}.tmp`, filePath);
  } catch (error) {
    logger.error('windowState: failed to persist', error);
  }
}

/**
 * Is the saved rectangle still usable on the displays we have right now?
 * Requires a visible sliver on some display rather than full containment, so a
 * window nudged slightly off an edge is still considered fine.
 *
 * Pure function — `displays` is whatever `screen.getAllDisplays()` returned.
 *
 * @param {{x:number,y:number,width:number,height:number}} bounds
 * @param {Array<{workArea:{x:number,y:number,width:number,height:number}}>} displays
 */
function isVisibleOnSomeDisplay(bounds, displays) {
  if (!bounds || typeof bounds.x !== 'number' || typeof bounds.y !== 'number') return false;
  if (!Array.isArray(displays) || displays.length === 0) return false;

  const MINIMUM_VISIBLE = 80;

  return displays.some(({ workArea }) => {
    if (!workArea) return false;

    const overlapX =
      Math.min(bounds.x + bounds.width, workArea.x + workArea.width) - Math.max(bounds.x, workArea.x);
    const overlapY =
      Math.min(bounds.y + bounds.height, workArea.y + workArea.height) -
      Math.max(bounds.y, workArea.y);

    return overlapX >= MINIMUM_VISIBLE && overlapY >= MINIMUM_VISIBLE;
  });
}

/**
 * Turns a stored state into bounds that are safe to hand to BrowserWindow.
 * Falls back to a centred default when the geometry is missing, too small, or
 * stranded on a disconnected monitor.
 *
 * @param {object|undefined} stored
 * @param {Array} displays
 * @param {{width:number,height:number}} [defaults]
 */
function resolveBounds(stored, displays, defaults = DEFAULT_BOUNDS) {
  const fallback = {
    width: Math.max(defaults.width, MINIMUM_WIDTH),
    height: Math.max(defaults.height, MINIMUM_HEIGHT),
  };

  if (!stored || typeof stored !== 'object') return fallback;

  const width = Math.max(Number(stored.width) || fallback.width, MINIMUM_WIDTH);
  const height = Math.max(Number(stored.height) || fallback.height, MINIMUM_HEIGHT);

  const candidate = { x: stored.x, y: stored.y, width, height };
  if (!isVisibleOnSomeDisplay(candidate, displays)) {
    return { width, height };
  }

  return candidate;
}

function init(userDataPath) {
  filePath = path.join(userDataPath, 'window-state.json');
  cached = load();
  return cached;
}

function get(key) {
  if (!cached) cached = load();
  return cached[key];
}

function save(key, state) {
  if (!cached) cached = load();
  cached = { ...cached, [key]: state };
  persist();
}

/**
 * Records geometry on move/resize/maximise so a crash or force-quit still
 * leaves a usable layout behind.  Returns a detach function.
 *
 * @param {import('electron').BrowserWindow} window
 * @param {string} key
 */
function track(window, key) {
  let timer = null;

  const capture = () => {
    if (window.isDestroyed()) return;

    const isMaximised = window.isMaximized();
    const isFullScreen = window.isFullScreen();
    // `getNormalBounds()` keeps the pre-maximise rectangle, so un-maximising
    // after a restart lands where the user left it instead of at 0,0.
    const bounds = window.getNormalBounds();

    save(key, { ...bounds, isMaximised, isFullScreen });
  };

  const scheduleCapture = () => {
    clearTimeout(timer);
    timer = setTimeout(capture, 400);
  };

  window.on('resize', scheduleCapture);
  window.on('move', scheduleCapture);
  window.on('maximize', capture);
  window.on('unmaximize', capture);
  window.on('enter-full-screen', capture);
  window.on('leave-full-screen', capture);
  window.once('close', capture);

  return () => {
    clearTimeout(timer);
    window.removeListener('resize', scheduleCapture);
    window.removeListener('move', scheduleCapture);
  };
}

module.exports = {
  MINIMUM_WIDTH,
  MINIMUM_HEIGHT,
  DEFAULT_BOUNDS,
  isVisibleOnSomeDisplay,
  resolveBounds,
  init,
  get,
  save,
  track,
};

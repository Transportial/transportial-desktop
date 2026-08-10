const fs = require('fs');
const path = require('path');

/**
 * Minimal file logger.  Electron gives no console when the app is packaged and
 * double-clicked, so shell-level failures (failed loads, update errors, IPC
 * rejects) would otherwise be invisible in the field.  Writes to
 * `<userData>/logs/desktop.log`, rotated at 1 MB, and mirrors to stderr while
 * developing.
 */

const MAX_BYTES = 1024 * 1024;
const LEVELS = ['debug', 'info', 'warn', 'error'];

let logFile = null;
let minLevel = 'info';
let isPackaged = false;

function timestamp() {
  return new Date().toISOString();
}

function format(level, args) {
  const parts = args.map((arg) => {
    if (arg instanceof Error) return `${arg.message}\n${arg.stack}`;
    if (typeof arg === 'object') {
      try {
        return JSON.stringify(arg);
      } catch (_e) {
        return String(arg);
      }
    }
    return String(arg);
  });

  return `${timestamp()} [${level.toUpperCase()}] ${parts.join(' ')}\n`;
}

function rotateIfNeeded() {
  try {
    const stats = fs.statSync(logFile);
    if (stats.size > MAX_BYTES) {
      fs.renameSync(logFile, `${logFile}.1`);
    }
  } catch (_e) {
    // file does not exist yet — nothing to rotate
  }
}

/**
 * Packaged on Windows the app is a GUI subsystem binary with no console, and
 * whatever launched it may hold the other end of an stderr pipe without ever
 * reading it. Pipe writes are synchronous on Windows, so once that pipe's
 * buffer fills, this call blocks the main process — permanently, and with it
 * every window. The file log is the one that matters in the field; the mirror
 * to stderr is a development convenience and never worth hanging for.
 */
function mirrorToStderr(line) {
  try {
    process.stderr.write(line);
  } catch (_e) {
    // no console, a closed pipe, a full pipe — none of it is worth an app.
  }
}

function write(level, args) {
  if (LEVELS.indexOf(level) < LEVELS.indexOf(minLevel)) return;

  const line = format(level, args);

  if (!logFile || ((level === 'error' || level === 'warn') && !isPackaged)) {
    mirrorToStderr(line);
  }

  if (!logFile) return;

  try {
    rotateIfNeeded();
    fs.appendFileSync(logFile, line);
  } catch (_e) {
    // never let logging break the app
  }
}

/**
 * @param {string} userDataPath `app.getPath('userData')`
 * @param {{level?: string, isPackaged?: boolean}} [options]
 */
function init(userDataPath, options = {}) {
  isPackaged = options.isPackaged === true;

  try {
    const dir = path.join(userDataPath, 'logs');
    fs.mkdirSync(dir, { recursive: true });
    logFile = path.join(dir, 'desktop.log');
  } catch (_e) {
    logFile = null;
  }

  if (options.level && LEVELS.includes(options.level)) {
    minLevel = options.level;
  }

  return logFile;
}

module.exports = {
  init,
  getLogFile: () => logFile,
  debug: (...args) => write('debug', args),
  info: (...args) => write('info', args),
  warn: (...args) => write('warn', args),
  error: (...args) => write('error', args),
};

const fs = require('fs');
const path = require('path');

const logger = require('../util/logger');
const { normaliseSettings, applyPatch } = require('./schema');

/**
 * Settings persistence.
 *
 * Writes are atomic (temp file + rename) because the shell also writes on
 * `before-quit`; a machine losing power mid-write would otherwise leave a
 * truncated JSON that bricks the next start.  A corrupt file is never fatal —
 * it is backed up and the defaults take over.
 */

let filePath = null;
let cached = null;
const listeners = new Set();

function load() {
  if (!filePath) return normaliseSettings({});

  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    return normaliseSettings(JSON.parse(raw));
  } catch (error) {
    if (error.code !== 'ENOENT') {
      logger.warn('settings: unreadable settings file, falling back to defaults', error.message);
      try {
        fs.renameSync(filePath, `${filePath}.corrupt`);
      } catch (_e) {
        // best effort — the defaults are used either way
      }
    }
    return normaliseSettings({});
  }
}

function persist(settings) {
  if (!filePath) return;

  const temporaryPath = `${filePath}.tmp`;
  try {
    fs.writeFileSync(temporaryPath, JSON.stringify(settings, null, 2), 'utf8');
    fs.renameSync(temporaryPath, filePath);
  } catch (error) {
    logger.error('settings: failed to persist', error);
  }
}

/**
 * @param {string} userDataPath `app.getPath('userData')`
 */
function init(userDataPath) {
  filePath = path.join(userDataPath, 'desktop-settings.json');
  cached = load();
  return cached;
}

function getAll() {
  if (!cached) cached = load();
  return { ...cached };
}

function get(key) {
  return getAll()[key];
}

/**
 * @param {object} patch partial settings; unknown keys are dropped
 * @returns {object} the full, normalised settings after the patch
 */
function set(patch) {
  const previous = getAll();
  const next = applyPatch(previous, patch);

  const changedKeys = Object.keys(next).filter(
    (key) => JSON.stringify(next[key]) !== JSON.stringify(previous[key])
  );

  cached = next;

  if (changedKeys.length > 0) {
    persist(next);
    listeners.forEach((listener) => {
      try {
        listener(next, changedKeys, previous);
      } catch (error) {
        logger.error('settings: listener failed', error);
      }
    });
  }

  return { ...next };
}

/**
 * @param {(settings: object, changedKeys: string[], previous: object) => void} listener
 * @returns {() => void} unsubscribe
 */
function onChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

module.exports = { init, getAll, get, set, onChange, getFilePath: () => filePath };

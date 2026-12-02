const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const { app, nativeImage } = require('electron');

const logger = require('../util/logger');
const { ICON_PATH } = require('../windows/chrome');

/**
 * Dragging documents out of the app — onto an Outlook mail, the desktop, a
 * folder.  The OS can only drag a real file, so the renderer refers to files by
 * an opaque token: completed downloads get one, and documents the app shows
 * (CMRs, PODs, invoices) are staged into a temp folder on hover to get one.
 * The renderer never names a path, so it cannot drag out an arbitrary file.
 */

const DRAG_FOLDER_NAME = 'transportial-drag';
const MAXIMUM_STAGED_BYTES = 100 * 1024 * 1024;
const MAXIMUM_ENTRIES = 200;
const MAXIMUM_NAME_LENGTH = 120;

/** @type {Map<string, {filePath: string, icon: Electron.NativeImage}>} */
const entries = new Map();

function dragDirectory() {
  return path.join(app.getPath('temp'), DRAG_FOLDER_NAME);
}

/**
 * Pure: a file name that is safe on every OS and cannot climb out of its
 * folder.  Mail clients show it as the attachment name, so keep it readable.
 *
 * @param {unknown} value
 * @returns {string}
 */
function safeFileName(value) {
  const base = path.basename(typeof value === 'string' ? value.replace(/\\/g, '/') : '');
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/^[.\s]+|[.\s]+$/g, '');

  if (!cleaned) return 'document';
  if (cleaned.length <= MAXIMUM_NAME_LENGTH) return cleaned;

  const extension = path.extname(cleaned).slice(0, 10);
  return `${cleaned.slice(0, MAXIMUM_NAME_LENGTH - extension.length)}${extension}`;
}

function fallbackIcon() {
  try {
    return nativeImage.createFromPath(ICON_PATH).resize({ width: 48, height: 48 });
  } catch (error) {
    logger.warn('fileDrag: no fallback icon', error.message);
    return nativeImage.createEmpty();
  }
}

// macOS refuses `startDrag` without a non-empty icon, so resolve it up front:
// the drag itself must start synchronously while the mouse is still down.
async function iconFor(filePath) {
  try {
    const icon = await app.getFileIcon(filePath, { size: 'normal' });
    if (icon && !icon.isEmpty()) return icon;
  } catch (error) {
    logger.warn('fileDrag: file icon lookup failed', error.message);
  }
  return fallbackIcon();
}

function trim() {
  while (entries.size > MAXIMUM_ENTRIES) {
    entries.delete(entries.keys().next().value);
  }
}

/**
 * Makes an existing file draggable and returns its token.
 *
 * @param {string} filePath
 * @returns {Promise<string>}
 */
async function register(filePath) {
  const token = crypto.randomUUID();
  entries.set(token, { filePath, icon: await iconFor(filePath) });
  trim();
  return token;
}

/**
 * Writes a document the renderer already fetched into its own temp folder —
 * one folder per file, so the attachment keeps its real name.
 *
 * @param {{fileName?: unknown, bytes?: unknown}} payload
 * @returns {Promise<{token: string} | {error: string}>}
 */
async function stage(payload) {
  const { bytes } = payload || {};
  const isBinary = bytes instanceof ArrayBuffer || ArrayBuffer.isView(bytes);
  if (!isBinary) return { error: 'invalid-bytes' };
  if (bytes.byteLength === 0) return { error: 'empty-file' };
  if (bytes.byteLength > MAXIMUM_STAGED_BYTES) return { error: 'file-too-large' };

  const buffer = ArrayBuffer.isView(bytes)
    ? Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    : Buffer.from(bytes);

  await fs.promises.mkdir(dragDirectory(), { recursive: true });
  const folder = await fs.promises.mkdtemp(path.join(dragDirectory(), 'file-'));
  const filePath = path.join(folder, safeFileName(payload.fileName));
  await fs.promises.writeFile(filePath, buffer);

  return { token: await register(filePath) };
}

/**
 * Starts the native drag.  Must run while the renderer's `dragstart` is still
 * on the stack, which is why the renderer sends (not invokes) this.
 *
 * @param {Electron.WebContents} webContents
 * @param {unknown} token
 * @returns {boolean}
 */
function startDrag(webContents, token) {
  const entry = typeof token === 'string' ? entries.get(token) : undefined;
  if (!entry) return false;

  if (!fs.existsSync(entry.filePath)) {
    // Moved or deleted since (a download the user tidied away).
    entries.delete(token);
    return false;
  }

  webContents.startDrag({ file: entry.filePath, icon: entry.icon });
  return true;
}

/**
 * Staged copies from earlier runs.  Not on quit: a mail client may still be
 * reading a file it was handed moments before the app closed.
 */
function clearStaged() {
  entries.clear();
  try {
    fs.rmSync(dragDirectory(), { recursive: true, force: true });
  } catch (error) {
    logger.warn('fileDrag: could not clear staged files', error.message);
  }
}

module.exports = {
  MAXIMUM_STAGED_BYTES,
  safeFileName,
  register,
  stage,
  startDrag,
  clearStaged,
  dragDirectory,
};

const fs = require('fs');
const path = require('path');

const { BrowserWindow, app, shell } = require('electron');

const logger = require('../util/logger');
const settings = require('../settings/store');
const fileDrag = require('./fileDrag');
const notifications = require('./notifications');
const windowManager = require('../windows/windowManager');
const { EVENT } = require('../ipc/channels');

/**
 * Downloads: CMRs, invoice PDFs, document exports, packing lists.
 *
 * In the browser these vanish into the download shelf.  Here the window that
 * started one gets progress events it renders as a card, the taskbar/dock shows
 * progress, and a finished file comes with a drag token so it can go straight
 * into an e-mail — which is what a planner printing a CMR actually wants next.
 */

/** @type {Map<string, {fileName: string, savePath: string, receivedBytes: number, totalBytes: number}>} */
const active = new Map();

let sequence = 0;

function uniqueDestination(directory, fileName) {
  const parsed = path.parse(fileName);
  let candidate = path.join(directory, fileName);
  let counter = 1;

  while (fs.existsSync(candidate)) {
    candidate = path.join(directory, `${parsed.name} (${counter})${parsed.ext}`);
    counter += 1;
  }

  return candidate;
}

function ownerWindow(webContents) {
  if (!webContents) return null;
  try {
    return BrowserWindow.fromWebContents(webContents) || null;
  } catch (_error) {
    return null;
  }
}

// Only the window that asked shows the card; a popout's CMR should not pop up
// on the planboard monitor.  Unknown origin: every window, as before.
function emit(window, payload) {
  if (window && !window.isDestroyed()) {
    windowManager.sendTo(window, EVENT.DOWNLOAD_PROGRESS, payload);
    return;
  }
  windowManager.broadcast(EVENT.DOWNLOAD_PROGRESS, payload);
}

function setProgress(window, fraction) {
  if (!window || window.isDestroyed() || typeof window.setProgressBar !== 'function') return;
  window.setProgressBar(fraction);
}

/** Pure: 0..1 for a known size, 2 (indeterminate) for a streamed one. */
function progressFraction(receivedBytes, totalBytes) {
  if (!totalBytes || totalBytes <= 0) return 2;
  return Math.min(Math.max(receivedBytes / totalBytes, 0), 1);
}

function announceFinished(savePath, fileName) {
  try {
    // Bounces the Downloads stack in the macOS dock, like Safari does.
    if (process.platform === 'darwin' && app.dock?.downloadFinished) app.dock.downloadFinished(savePath);
    app.addRecentDocument?.(savePath);
  } catch (error) {
    logger.warn('downloads: could not announce finished download', error.message);
  }

  if (settings.get('notifyOnDownloadComplete')) {
    notifications.notify({
      kind: 'download',
      title: 'Download complete',
      body: fileName,
      revealPath: savePath,
    });
  }
}

async function dragTokenFor(savePath) {
  try {
    return await fileDrag.register(savePath);
  } catch (error) {
    logger.warn('downloads: could not make download draggable', error.message);
    return undefined;
  }
}

/**
 * @param {import('electron').Session} session
 */
function applyTo(session) {
  session.on('will-download', (event, item, webContents) => {
    sequence += 1;
    const id = `download-${sequence}`;
    const fileName = item.getFilename();
    const window = ownerWindow(webContents);

    if (!settings.get('askWhereToSaveDownloads')) {
      // Silent, browser-like behaviour: straight to Downloads with a
      // de-duplicated name instead of a modal on every CMR.
      item.setSavePath(uniqueDestination(app.getPath('downloads'), fileName));
    }

    active.set(id, {
      fileName,
      savePath: item.getSavePath(),
      receivedBytes: 0,
      totalBytes: item.getTotalBytes(),
    });

    emit(window, { id, fileName, state: 'started', receivedBytes: 0, totalBytes: item.getTotalBytes() });

    item.on('updated', (updatedEvent, state) => {
      const entry = active.get(id);
      if (!entry) return;

      const receivedBytes = item.getReceivedBytes();
      active.set(id, { ...entry, receivedBytes, savePath: item.getSavePath() });
      setProgress(window, progressFraction(receivedBytes, item.getTotalBytes()));

      emit(window, {
        id,
        fileName,
        state: state === 'interrupted' ? 'interrupted' : 'progressing',
        paused: item.isPaused(),
        receivedBytes,
        totalBytes: item.getTotalBytes(),
      });
    });

    item.once('done', async (doneEvent, state) => {
      const savePath = item.getSavePath();
      active.delete(id);
      setProgress(window, -1);

      const completed = state === 'completed';
      // The name on disk, which de-duplication may have changed to "cmr (1).pdf".
      const savedName = completed ? path.basename(savePath) : fileName;

      emit(window, {
        id,
        fileName: savedName,
        state,
        savePath: completed ? savePath : undefined,
        dragToken: completed ? await dragTokenFor(savePath) : undefined,
        receivedBytes: item.getReceivedBytes(),
        totalBytes: item.getTotalBytes(),
      });

      if (!completed) {
        logger.warn('downloads: finished with state', state, fileName);
        return;
      }

      announceFinished(savePath, savedName);
    });
  });
}

function showInFolder(filePath) {
  if (typeof filePath !== 'string' || !filePath) return false;
  shell.showItemInFolder(filePath);
  return true;
}

/**
 * Opening a downloaded file hands it to the OS, so only file types this app
 * actually produces are allowed — an .exe arriving through a compromised
 * document endpoint must not be one click from running.
 */
const OPENABLE_EXTENSIONS = [
  '.pdf',
  '.csv',
  '.xlsx',
  '.xls',
  '.docx',
  '.doc',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.txt',
  '.json',
  '.xml',
  '.zip',
  '.eml',
  '.msg',
];

function canOpen(filePath) {
  if (typeof filePath !== 'string' || !filePath) return false;
  return OPENABLE_EXTENSIONS.includes(path.extname(filePath).toLowerCase());
}

async function openPath(filePath) {
  if (!canOpen(filePath)) {
    logger.warn('downloads: refused to open file type', filePath);
    return false;
  }

  const error = await shell.openPath(filePath);
  if (error) {
    logger.warn('downloads: openPath failed', error);
    return false;
  }

  return true;
}

module.exports = { OPENABLE_EXTENSIONS, canOpen, applyTo, showInFolder, openPath, progressFraction };

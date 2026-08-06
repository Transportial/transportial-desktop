const fs = require('fs');
const path = require('path');

const { app, shell } = require('electron');

const logger = require('../util/logger');
const settings = require('../settings/store');
const notifications = require('./notifications');
const windowManager = require('../windows/windowManager');
const { EVENT } = require('../ipc/channels');

/**
 * Downloads: CMRs, invoice PDFs, document exports, packing lists.
 *
 * In the browser these vanish into the download shelf.  Here the app gets
 * progress events it can render inline, and a finished file offers "show in
 * folder" / "open" straight from a notification — which is what a planner
 * printing a CMR actually wants next.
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

function emit(payload) {
  windowManager.broadcast(EVENT.DOWNLOAD_PROGRESS, payload);
}

/**
 * @param {import('electron').Session} session
 */
function applyTo(session) {
  session.on('will-download', (event, item, webContents) => {
    sequence += 1;
    const id = `download-${sequence}`;
    const fileName = item.getFilename();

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

    emit({ id, fileName, state: 'started', receivedBytes: 0, totalBytes: item.getTotalBytes() });

    item.on('updated', (updatedEvent, state) => {
      const entry = active.get(id);
      if (!entry) return;

      const receivedBytes = item.getReceivedBytes();
      active.set(id, { ...entry, receivedBytes, savePath: item.getSavePath() });

      emit({
        id,
        fileName,
        state: state === 'interrupted' ? 'interrupted' : 'progressing',
        paused: item.isPaused(),
        receivedBytes,
        totalBytes: item.getTotalBytes(),
      });
    });

    item.once('done', (doneEvent, state) => {
      const savePath = item.getSavePath();
      active.delete(id);

      emit({
        id,
        fileName,
        state,
        savePath: state === 'completed' ? savePath : undefined,
        receivedBytes: item.getReceivedBytes(),
        totalBytes: item.getTotalBytes(),
      });

      if (state !== 'completed') {
        logger.warn('downloads: finished with state', state, fileName);
        return;
      }

      if (settings.get('notifyOnDownloadComplete')) {
        notifications.notify({
          kind: 'download',
          title: 'Download complete',
          body: fileName,
        });
      }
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

module.exports = { OPENABLE_EXTENSIONS, canOpen, applyTo, showInFolder, openPath };

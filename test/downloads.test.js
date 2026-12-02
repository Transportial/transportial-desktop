import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);

const { BrowserWindow, app } = require('electron');
const downloads = require('../src/features/downloads.js');
const fileDrag = require('../src/features/fileDrag.js');
const notifications = require('../src/features/notifications.js');
const windowManager = require('../src/windows/windowManager.js');
const { EVENT } = require('../src/ipc/channels.js');

function fakeItem(fileName, totalBytes) {
  const item = new EventEmitter();
  let savePath = '';
  let received = 0;

  Object.assign(item, {
    getFilename: () => fileName,
    getTotalBytes: () => totalBytes,
    getReceivedBytes: () => received,
    setReceived: (value) => {
      received = value;
    },
    isPaused: () => false,
    setSavePath: (value) => {
      savePath = value;
    },
    getSavePath: () => savePath,
  });

  return item;
}

function fakeWindow() {
  return { isDestroyed: () => false, setProgressBar: vi.fn() };
}

// `done` is handled async (the drag token resolves a file icon first).
const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

describe('progressFraction', () => {
  it('reports a share of a known size', () => {
    expect(downloads.progressFraction(50, 200)).toBe(0.25);
    expect(downloads.progressFraction(300, 200)).toBe(1);
  });

  it('shows an indeterminate bar for a streamed file of unknown size', () => {
    expect(downloads.progressFraction(50, 0)).toBe(2);
  });
});

describe('a download', () => {
  let temp;
  let onWillDownload;
  const originalGetPath = app.getPath;

  beforeEach(() => {
    temp = fs.mkdtempSync(path.join(os.tmpdir(), 'transportial-downloads-test-'));
    app.getPath = () => temp;

    const session = { on: vi.fn((eventName, listener) => (onWillDownload = listener)) };
    downloads.applyTo(session);

    vi.spyOn(windowManager, 'sendTo').mockImplementation(() => {});
    vi.spyOn(windowManager, 'broadcast').mockImplementation(() => {});
    vi.spyOn(notifications, 'notify').mockImplementation(() => ({ shown: true }));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fileDrag.clearStaged();
    app.getPath = originalGetPath;
    fs.rmSync(temp, { recursive: true, force: true });
  });

  it('reports only to the window that started it, with taskbar progress', async () => {
    const window = fakeWindow();
    BrowserWindow.fromWebContents.mockReturnValueOnce(window);
    const item = fakeItem('cmr.pdf', 200);

    onWillDownload({}, item, {});
    item.setReceived(100);
    item.emit('updated', {}, 'progressing');

    expect(windowManager.broadcast).not.toHaveBeenCalled();
    expect(windowManager.sendTo).toHaveBeenCalledWith(
      window,
      EVENT.DOWNLOAD_PROGRESS,
      expect.objectContaining({ state: 'progressing', receivedBytes: 100, totalBytes: 200 })
    );
    expect(window.setProgressBar).toHaveBeenLastCalledWith(0.5);

    fs.writeFileSync(item.getSavePath(), 'pdf');
    item.setReceived(200);
    item.emit('done', {}, 'completed');
    await settle();

    expect(window.setProgressBar).toHaveBeenLastCalledWith(-1);
  });

  it('hands back the saved name and a token to drag it into an e-mail', async () => {
    fs.writeFileSync(path.join(temp, 'cmr.pdf'), 'an older one');
    const window = fakeWindow();
    BrowserWindow.fromWebContents.mockReturnValueOnce(window);
    const item = fakeItem('cmr.pdf', 3);

    onWillDownload({}, item, {});
    fs.writeFileSync(item.getSavePath(), 'pdf');
    item.emit('done', {}, 'completed');
    await settle();

    const finished = windowManager.sendTo.mock.calls.at(-1)[2];
    expect(finished).toEqual(
      expect.objectContaining({ state: 'completed', fileName: 'cmr (1).pdf', dragToken: expect.any(String) })
    );

    const webContents = { startDrag: vi.fn() };
    expect(fileDrag.startDrag(webContents, finished.dragToken)).toBe(true);
    expect(webContents.startDrag.mock.calls[0][0].file).toBe(path.join(temp, 'cmr (1).pdf'));
  });

  it('announces the finished file to the OS, and a notification click reveals it', async () => {
    const item = fakeItem('invoice.pdf', 3);

    onWillDownload({}, item, null);
    fs.writeFileSync(item.getSavePath(), 'pdf');
    item.emit('done', {}, 'completed');
    await settle();

    expect(app.addRecentDocument).toHaveBeenCalledWith(item.getSavePath());
    expect(notifications.notify).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'download', body: 'invoice.pdf', revealPath: item.getSavePath() })
    );
  });

  it('falls back to every window when the origin is unknown', () => {
    const item = fakeItem('export.xlsx', 10);

    onWillDownload({}, item, null);

    expect(windowManager.broadcast).toHaveBeenCalledWith(
      EVENT.DOWNLOAD_PROGRESS,
      expect.objectContaining({ state: 'started', fileName: 'export.xlsx' })
    );
  });

  it('offers nothing to drag or open when the download failed', async () => {
    const item = fakeItem('cmr.pdf', 10);

    onWillDownload({}, item, null);
    item.emit('done', {}, 'interrupted');
    await settle();

    const finished = windowManager.broadcast.mock.calls.at(-1)[1];
    expect(finished).toEqual(expect.objectContaining({ state: 'interrupted' }));
    expect(finished.dragToken).toBeUndefined();
    expect(finished.savePath).toBeUndefined();
    expect(notifications.notify).not.toHaveBeenCalled();
  });
});

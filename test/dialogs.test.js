import { createRequire } from 'node:module';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import electron, { BrowserWindow } from 'electron';

const require = createRequire(import.meta.url);

const dialogs = require('../src/windows/dialogs.js');

/**
 * The Windows freeze these guard against: a modal disables its parent window
 * for as long as it is up. Attach one to a window that is hidden in the tray
 * and the user gets the disabling without ever seeing the dialog — an app that
 * restores, paints, and refuses every click.
 */

function makeWindow({ visible = true, minimised = false } = {}) {
  const window = new BrowserWindow();
  window.visible = visible;
  window.minimised = minimised;
  return window;
}

/** Lets a test hold a dialog open and inspect the world while it is up. */
function deferredMessageBox() {
  let release;
  const answered = new Promise((resolve) => {
    release = resolve;
  });

  electron.dialog.showMessageBox.mockImplementation(() => answered);
  return (response = 1) => release({ response });
}

describe('dialogs.showMessageBox', () => {
  beforeEach(() => {
    electron.dialog.showMessageBox.mockReset();
    electron.dialog.showMessageBox.mockResolvedValue({ response: 1 });
  });

  it('puts a window hidden in the tray back on screen BEFORE making it modal', async () => {
    const window = makeWindow({ visible: false });
    const order = [];

    window.show.mockImplementation(() => {
      window.visible = true;
      order.push('show');
    });
    electron.dialog.showMessageBox.mockImplementation(() => {
      order.push('dialog');
      return Promise.resolve({ response: 1 });
    });

    await dialogs.showMessageBox(window, { message: 'Update ready' });

    expect(order).toEqual(['show', 'dialog']);
  });

  it('restores a minimised window rather than disabling it out of sight', async () => {
    const window = makeWindow({ visible: true, minimised: true });

    await dialogs.showMessageBox(window, { message: 'Update ready' });

    expect(window.restore).toHaveBeenCalled();
    expect(electron.dialog.showMessageBox).toHaveBeenCalledWith(window, expect.any(Object));
  });

  it('goes parentless rather than attaching to a destroyed window', async () => {
    const window = makeWindow();
    window.destroyed = true;

    await dialogs.showMessageBox(window, { message: 'Update ready' });

    expect(electron.dialog.showMessageBox).toHaveBeenCalledWith({ message: 'Update ready' });
  });

  it('reports the window as modal only while the dialog is unanswered', async () => {
    const window = makeWindow();
    const answer = deferredMessageBox();

    const pending = dialogs.showMessageBox(window, { message: 'Update ready' });
    await Promise.resolve();

    expect(dialogs.hasOpenModal(window)).toBe(true);

    answer(1);
    await pending;

    expect(dialogs.hasOpenModal(window)).toBe(false);
  });

  it('never stacks two dialogs on the same window', async () => {
    const window = makeWindow();
    const answer = deferredMessageBox();

    const first = dialogs.showMessageBox(window, { message: 'Switch environment' });
    const second = dialogs.showMessageBox(window, { message: 'Update ready' });
    await Promise.resolve();

    // The second is queued behind the first, not raised on top of it.
    expect(electron.dialog.showMessageBox).toHaveBeenCalledTimes(1);

    answer(1);
    await first;
    await second;

    expect(electron.dialog.showMessageBox).toHaveBeenCalledTimes(2);
  });

  it('does not wedge the queue when a dialog rejects', async () => {
    const window = makeWindow();

    electron.dialog.showMessageBox.mockRejectedValueOnce(new Error('display gone'));
    await expect(dialogs.showMessageBox(window, { message: 'first' })).rejects.toThrow();

    electron.dialog.showMessageBox.mockResolvedValue({ response: 0 });
    await expect(dialogs.showMessageBox(window, { message: 'second' })).resolves.toEqual({
      response: 0,
    });

    expect(dialogs.hasOpenModal(window)).toBe(false);
  });
});

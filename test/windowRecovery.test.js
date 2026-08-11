import { createRequire } from 'node:module';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import electron, { BrowserWindow } from 'electron';

const require = createRequire(import.meta.url);

const dialogs = require('../src/windows/dialogs.js');
const windowManager = require('../src/windows/windowManager.js');

/**
 * Three ways the Windows client stops taking input, all of which read to the
 * user as "it froze":
 *
 *   1. a tray click raising the window over its own modal dialog;
 *   2. a renderer that dies on load being reloaded into the same death;
 *   3. a hang that nothing ever tells the user about.
 */

function makeWindow({ visible = true, minimised = false } = {}) {
  const window = new BrowserWindow();
  window.visible = visible;
  window.minimised = minimised;
  return window;
}

describe('focus() while a dialog is open', () => {
  beforeEach(() => {
    electron.dialog.showMessageBox.mockReset();
    electron.dialog.showMessageBox.mockResolvedValue({ response: 1 });
  });

  it('does not re-enable or raise a window that is answering a dialog', async () => {
    const window = makeWindow({ visible: false });

    let release;
    electron.dialog.showMessageBox.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        })
    );

    const pending = dialogs.showMessageBox(window, { message: 'Update ready' });
    await Promise.resolve();

    // This is the tray click. Enabling the window and moving it to the top puts
    // it in front of the very dialog that owns the keyboard — the app then
    // paints normally and swallows every click.
    windowManager.focus(window);

    expect(window.setEnabled).not.toHaveBeenCalled();
    expect(window.moveTop).not.toHaveBeenCalled();

    release({ response: 1 });
    await pending;
  });

  it('restores and raises normally once nothing is modal', () => {
    const window = makeWindow({ visible: false, minimised: true });

    windowManager.focus(window);

    expect(window.restore).toHaveBeenCalled();
    expect(window.show).toHaveBeenCalled();
    expect(window.setEnabled).toHaveBeenCalledWith(true);
    expect(window.moveTop).toHaveBeenCalled();
  });
});

describe('the unresponsive prompt', () => {
  /**
   * Drives the real `attachAppWebContentsBehaviour` wiring by creating a
   * pop-out and firing the recorded webContents listeners by hand.
   */
  function attachedWindow({ visible = true } = {}) {
    const window = windowManager.createPopoutWindow({ path: '/planboard' });
    window.visible = visible;

    const fire = (eventName, ...args) => {
      const call = window.webContents.on.mock.calls.find((entry) => entry[0] === eventName);
      call[1](...args);
    };

    return { window, fire };
  }

  /** A dialog that stays open until answered, and honours the abort signal. */
  function deferredSignalAwareDialog() {
    let answer;
    electron.dialog.showMessageBox.mockImplementation(
      (owner, options) =>
        new Promise((resolve) => {
          options.signal?.addEventListener(
            'abort',
            () => resolve({ response: options.cancelId ?? 1 }),
            { once: true }
          );
          answer = (response) => resolve({ response });
        })
    );
    return (response) => answer(response);
  }

  beforeEach(() => {
    vi.useFakeTimers();
    electron.dialog.showMessageBox.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('recovers a hidden window silently instead of revealing a frozen surface', () => {
    const { window, fire } = attachedWindow({ visible: false });

    fire('unresponsive');
    vi.advanceTimersByTime(windowManager.UNRESPONSIVE_GRACE_MS);

    expect(window.webContents.forcefullyCrashRenderer).toHaveBeenCalled();
    expect(electron.dialog.showMessageBox).not.toHaveBeenCalled();
    expect(window.show).not.toHaveBeenCalled();
  });

  it('never prompts for a stall that recovers within the grace period', () => {
    const { window, fire } = attachedWindow();

    fire('unresponsive');
    vi.advanceTimersByTime(windowManager.UNRESPONSIVE_GRACE_MS / 2);
    fire('responsive');
    vi.advanceTimersByTime(windowManager.UNRESPONSIVE_GRACE_MS);

    expect(electron.dialog.showMessageBox).not.toHaveBeenCalled();
    expect(window.webContents.forcefullyCrashRenderer).not.toHaveBeenCalled();
  });

  it('withdraws the prompt when the renderer comes back on its own', async () => {
    // A "not responding" box left over a window that is responding again is
    // itself the freeze: still modal, still disabling the window.
    const { window, fire } = attachedWindow();
    deferredSignalAwareDialog();

    fire('unresponsive');
    await vi.advanceTimersByTimeAsync(windowManager.UNRESPONSIVE_GRACE_MS);
    expect(electron.dialog.showMessageBox).toHaveBeenCalledTimes(1);

    fire('responsive');
    await vi.advanceTimersByTimeAsync(0);

    expect(window.webContents.forcefullyCrashRenderer).not.toHaveBeenCalled();
  });

  it('kills the hung renderer on "Reload" — loadURL cannot recover a stuck one', async () => {
    const { window, fire } = attachedWindow();
    const answer = deferredSignalAwareDialog();

    fire('unresponsive');
    await vi.advanceTimersByTimeAsync(windowManager.UNRESPONSIVE_GRACE_MS);

    answer(0);
    await vi.advanceTimersByTimeAsync(0);

    expect(window.webContents.forcefullyCrashRenderer).toHaveBeenCalled();
    // Only the initial pop-out load — the recovery goes through the renderer
    // kill, whose render-process-gone handler does the reload.
    expect(window.loadURL).toHaveBeenCalledTimes(1);
  });
});

describe('renderer crash-loop guard', () => {
  // Pure, so the sliding window is asserted directly rather than by waiting on
  // a clock: a crash older than the window no longer counts towards the limit.
  it('only counts crashes inside the window', () => {
    const now = 1_000_000;
    const timestamps = [
      now - windowManager.CRASH_WINDOW_MS - 1,
      now - windowManager.CRASH_WINDOW_MS,
      now - 1000,
      now - 10,
    ];

    expect(windowManager.recentCrashes(timestamps, now)).toEqual([now - 1000, now - 10]);
  });

  it('gives up on reloading once the limit is passed', () => {
    const now = 1_000_000;
    const crashes = Array.from({ length: windowManager.MAXIMUM_CRASHES }, () => now);

    // Up to and including the limit, reloading is still the right answer.
    expect(windowManager.recentCrashes(crashes, now).length).toBe(windowManager.MAXIMUM_CRASHES);
    expect(windowManager.recentCrashes(crashes, now).length > windowManager.MAXIMUM_CRASHES).toBe(
      false
    );

    // One more inside the same window means the reload is a loop.
    expect(windowManager.recentCrashes([...crashes, now], now).length).toBeGreaterThan(
      windowManager.MAXIMUM_CRASHES
    );
  });
});

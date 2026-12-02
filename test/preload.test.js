import { createRequire } from 'node:module';

import { describe, expect, it } from 'vitest';

// The shell is CommonJS; `require` keeps the tests in the same module registry
// the modules use for each other.
const require = createRequire(import.meta.url);

const channels = require('../src/ipc/channels.js');
const preload = require('../src/preload.js');

/**
 * The preload runs sandboxed, where `require()` cannot reach a relative file —
 * so it carries its own copy of the channel names.  This test is what keeps
 * that copy honest: add a channel on one side only and the suite fails instead
 * of the app silently losing a feature at runtime.
 */
describe('preload channel parity', () => {
  it('declares exactly the invoke channels main handles', () => {
    expect(preload.INVOKE).toEqual(channels.INVOKE);
  });

  it('declares exactly the fire-and-forget channels main listens on', () => {
    expect(preload.SEND).toEqual(channels.SEND);
  });

  it('declares exactly the event channels main broadcasts', () => {
    expect(preload.EVENT).toEqual(channels.EVENT);
  });

  it('keeps the offline page in step too — its buttons are the only way back', () => {
    expect(preload.INTERNAL).toEqual(channels.INTERNAL);
  });

  it('gives the shell pages the actions their buttons call', () => {
    ['retry', 'chooseEnvironment', 'quit'].forEach((method) =>
      expect(typeof preload.shellPageApi[method]).toBe('function')
    );
  });
});

describe('exposed api', () => {
  it('marks the app as running on desktop', () => {
    expect(preload.api.isDesktop).toBe(true);
  });

  it('exposes the capabilities the web app relies on', () => {
    ['setBadgeCount', 'notify', 'openWindow', 'getContext', 'openExternal', 'getPathForFile'].forEach(
      (method) => expect(typeof preload.api[method]).toBe('function')
    );

    ['settings', 'environments', 'updates', 'downloads', 'files', 'window'].forEach((group) =>
      expect(typeof preload.api[group]).toBe('object')
    );
  });

  it('returns an unsubscribe function from every listener, as React effects need', () => {
    ['onNavigate', 'onCommand', 'onPowerResume', 'onOnlineStatus', 'onDownloadProgress'].forEach(
      (method) => {
        expect(typeof preload.api[method](() => {})).toBe('function');
      }
    );
  });

  it('tolerates a non-function listener rather than throwing into the page', () => {
    expect(typeof preload.api.onNavigate(undefined)).toBe('function');
  });

  it('starts a drag with a send, not an invoke — it must happen inside dragstart', () => {
    const { ipcRenderer } = require('electron');
    ipcRenderer.send.mockClear();

    preload.api.files.startDrag('token-1');

    expect(ipcRenderer.send).toHaveBeenCalledWith(channels.SEND.START_FILE_DRAG, { token: 'token-1' });
  });
});

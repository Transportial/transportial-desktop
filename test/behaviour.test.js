import fs from 'fs';
import { createRequire } from 'node:module';
import os from 'os';
import path from 'path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import electron, { shownNotifications } from 'electron';

// The shell is CommonJS. Loading it with `require` (not an ESM import) keeps
// the tests in the same module registry the modules use for each other —
// otherwise the test and the code under test hold separate copies of the
// settings store, and a preference set here would never be seen there.
const require = createRequire(import.meta.url);

const badge = require('../src/features/badge.js');
const navigation = require('../src/security/navigation.js');
const notifications = require('../src/features/notifications.js');
const settings = require('../src/settings/store.js');

/**
 * These drive the real modules (through the mocked `electron`), so they cover
 * the wiring — what actually reaches the OS — rather than only the pure
 * helpers.
 */

describe('navigation.openExternal', () => {
  beforeEach(() => electron.shell.openExternal.mockClear());

  it('hands a normal https link to the OS browser', () => {
    expect(navigation.openExternal('https://carrier.example/track/8821')).toBe(true);
    expect(electron.shell.openExternal).toHaveBeenCalledWith('https://carrier.example/track/8821');
  });

  it('never lets a file:// link out of a chat message', () => {
    expect(navigation.openExternal('file:///Users/planner/.ssh/id_rsa')).toBe(false);
    expect(electron.shell.openExternal).not.toHaveBeenCalled();
  });
});

describe('badge.setCount', () => {
  // Windows has no dock badge — it draws an overlay icon on the taskbar button,
  // which needs a real window. The count itself is platform-independent, so
  // only the dock assertions are scoped.
  const hasDockBadge = process.platform !== 'win32';

  beforeEach(() => {
    electron.app.setBadgeCount.mockClear();
    electron.app.dock.setBadge.mockClear();
    settings.set({ showBadgeCount: true });
  });

  it('pushes the unread total to the dock', () => {
    expect(badge.setCount(7)).toBe(7);
    if (hasDockBadge) expect(electron.app.setBadgeCount).toHaveBeenCalledWith(7);
  });

  it('clears the dock when everything is read', () => {
    expect(badge.setCount(0)).toBe(0);
    if (hasDockBadge) expect(electron.app.setBadgeCount).toHaveBeenCalledWith(0);
  });

  it('keeps the count but shows nothing when the user turned the badge off', () => {
    settings.set({ showBadgeCount: false });
    expect(badge.setCount(4)).toBe(4);
    if (hasDockBadge) expect(electron.app.setBadgeCount).toHaveBeenCalledWith(0);
  });

  it('ignores nonsense from the renderer instead of throwing', () => {
    expect(badge.setCount('many')).toBe(0);
    expect(badge.setCount(-2)).toBe(0);
  });
});

describe('notifications.notify', () => {
  beforeEach(() => {
    shownNotifications.length = 0;
    notifications.reset();
    settings.set({
      nativeNotifications: true,
      notifyOnChatMessage: true,
      notifyOnAlert: true,
      notifyWhenFocused: true,
      notificationSound: true,
    });
  });

  afterEach(() => notifications.reset());

  it('shows a chat message with its body', () => {
    const result = notifications.notify({
      kind: 'chat',
      title: 'Peter — trip 4821',
      body: 'At the gate, waiting for a dock',
    });

    expect(result.shown).toBe(true);
    expect(shownNotifications).toHaveLength(1);
    expect(shownNotifications[0].title).toBe('Peter — trip 4821');
  });

  it('marks alerts as critical so they survive do-not-disturb', () => {
    notifications.notify({ kind: 'alert', title: 'Temperature deviation' });
    expect(shownNotifications[0].urgency).toBe('critical');
  });

  it('coalesces a socket burst instead of firing one toast per event', () => {
    const results = Array.from({ length: 12 }, (unused, index) =>
      notifications.notify({ kind: 'chat', title: `Message ${index}` })
    );

    expect(results.filter((result) => result.shown)).toHaveLength(notifications.MAXIMUM_PER_WINDOW);
    expect(results.filter((result) => result.reason === 'coalesced').length).toBeGreaterThan(0);
    expect(shownNotifications).toHaveLength(notifications.MAXIMUM_PER_WINDOW);
  });

  it('summarises what it held back once the window passes', () => {
    vi.useFakeTimers();

    Array.from({ length: 9 }, (unused, index) =>
      notifications.notify({ kind: 'chat', title: `Message ${index}`, path: '/messages' })
    );

    const duringBurst = shownNotifications.length;
    vi.advanceTimersByTime(notifications.RATE_LIMIT_WINDOW_MS + 10);

    expect(shownNotifications).toHaveLength(duringBurst + 1);
    expect(shownNotifications[shownNotifications.length - 1].title).toBe('5 new messages');

    vi.useRealTimers();
  });

  it('says nothing when the kind is switched off', () => {
    settings.set({ notifyOnChatMessage: false });

    expect(notifications.notify({ kind: 'chat', title: 'Hello' })).toEqual({
      shown: false,
      reason: 'suppressed-by-preferences',
    });
    expect(shownNotifications).toHaveLength(0);
  });
});

describe('settings store', () => {
  let directory;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'otms-desktop-'));
    settings.init(directory);
  });

  it('persists a change and reloads it', () => {
    settings.set({ closeToTray: false, environmentId: 'nedcargo' });

    const written = JSON.parse(
      fs.readFileSync(path.join(directory, 'desktop-settings.json'), 'utf8')
    );

    expect(written.closeToTray).toBe(false);
    expect(settings.init(directory).environmentId).toBe('nedcargo');
  });

  it('notifies listeners with only the keys that actually changed', () => {
    const listener = vi.fn();
    const unsubscribe = settings.onChange(listener);

    settings.set({ closeToTray: false });
    settings.set({ closeToTray: false });

    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener.mock.calls[0][1]).toEqual(['closeToTray']);

    unsubscribe();
  });

  it('recovers from a corrupt settings file rather than refusing to start', () => {
    fs.writeFileSync(path.join(directory, 'desktop-settings.json'), '{ this is not json', 'utf8');

    const recovered = settings.init(directory);

    expect(recovered.closeToTray).toBe(true);
    expect(fs.existsSync(path.join(directory, 'desktop-settings.json.corrupt'))).toBe(true);
  });
});

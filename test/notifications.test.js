import { createRequire } from 'node:module';

import { describe, expect, it } from 'vitest';

// The shell is CommonJS; `require` keeps the tests in the same module registry
// the modules use for each other.
const require = createRequire(import.meta.url);

const badge = require('../src/features/badge.js');
const notifications = require('../src/features/notifications.js');

const { formatBadge } = badge;
const { MAXIMUM_PER_WINDOW, RATE_LIMIT_WINDOW_MS, admit, isAllowedByPreferences } = notifications;

const preferences = {
  nativeNotifications: true,
  notifyOnChatMessage: true,
  notifyOnAlert: true,
  notifyWhenFocused: false,
};

describe('formatBadge', () => {
  it('shows nothing when there is nothing unread', () => {
    expect(formatBadge(0)).toBe('');
    expect(formatBadge(-3)).toBe('');
    expect(formatBadge(undefined)).toBe('');
    expect(formatBadge('not a number')).toBe('');
  });

  it('shows the exact count up to the cap', () => {
    expect(formatBadge(1)).toBe('1');
    expect(formatBadge(99)).toBe('99');
  });

  it('caps a busy morning at 99+', () => {
    expect(formatBadge(240)).toBe('99+');
  });
});

describe('isAllowedByPreferences', () => {
  it('stays quiet while the planner is already looking at the app', () => {
    expect(isAllowedByPreferences('chat', preferences, true)).toBe(false);
    expect(isAllowedByPreferences('chat', { ...preferences, notifyWhenFocused: true }, true)).toBe(
      true
    );
  });

  it('notifies when the app is in the background', () => {
    expect(isAllowedByPreferences('chat', preferences, false)).toBe(true);
    expect(isAllowedByPreferences('alert', preferences, false)).toBe(true);
  });

  it('honours the per-kind switches', () => {
    expect(isAllowedByPreferences('chat', { ...preferences, notifyOnChatMessage: false }, false)).toBe(
      false
    );
    expect(isAllowedByPreferences('alert', { ...preferences, notifyOnAlert: false }, false)).toBe(
      false
    );
  });

  it('honours the master switch', () => {
    expect(
      isAllowedByPreferences('chat', { ...preferences, nativeNotifications: false }, false)
    ).toBe(false);
  });
});

describe('admit', () => {
  const now = 1_000_000;

  it('lets the first notifications of a burst through', () => {
    expect(admit([], now).allowed).toBe(true);
    expect(admit([now - 100, now - 50], now).allowed).toBe(true);
  });

  it('holds back once the window is full, so a bulk import cannot bury the desktop', () => {
    const recent = Array.from({ length: MAXIMUM_PER_WINDOW }, (unused, index) => now - index * 10);
    expect(admit(recent, now).allowed).toBe(false);
  });

  it('forgets notifications older than the window', () => {
    const old = Array.from(
      { length: MAXIMUM_PER_WINDOW },
      (unused, index) => now - RATE_LIMIT_WINDOW_MS - index * 10
    );
    const result = admit(old, now);

    expect(result.allowed).toBe(true);
    expect(result.recent).toEqual([]);
  });
});

describe('windows overlay badge', () => {
  // Regression: the overlay was built from an SVG data URL. nativeImage decodes
  // PNG/JPEG only, so it produced an empty image — a badge that never appeared
  // and never raised an error. These files are what make it visible at all.
  it('ships a pre-rendered PNG for every count it can display', () => {
    const fs = require('fs')
    const path = require('path')
    const dir = path.join(__dirname, '..', 'resources', 'badges')

    for (let n = 1; n <= 9; n += 1) {
      expect(fs.existsSync(path.join(dir, `${n}.png`))).toBe(true)
    }
    expect(fs.existsSync(path.join(dir, '9plus.png'))).toBe(true)
  })

  it('renders real PNG data, not an empty image', () => {
    const fs = require('fs')
    const path = require('path')
    const header = fs.readFileSync(path.join(__dirname, '..', 'resources', 'badges', '1.png')).subarray(1, 4)
    expect(header.toString()).toBe('PNG')
  })
})

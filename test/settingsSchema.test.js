import { describe, expect, it } from 'vitest';

import { createRequire } from 'node:module';

// The shell is CommonJS. Loading it with `require` (not an ESM import) keeps
// the tests in the same module registry the modules use for each other —
// otherwise a test and the code under test end up with separate copies of the
// settings store.
const require = createRequire(import.meta.url);
const schema = require('../src/settings/schema.js');

const { DEFAULT_SETTINGS, applyPatch, isValidAccelerator, normaliseSettings } = schema;

describe('normaliseSettings', () => {
  it('returns the defaults for missing or unusable input', () => {
    expect(normaliseSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(normaliseSettings('not an object')).toEqual(DEFAULT_SETTINGS);
    expect(normaliseSettings(null)).toEqual(DEFAULT_SETTINGS);
  });

  it('keeps stored values that are valid', () => {
    const settings = normaliseSettings({ closeToTray: false, environmentId: 'nedcargo' });
    expect(settings.closeToTray).toBe(false);
    expect(settings.environmentId).toBe('nedcargo');
  });

  it('coerces booleans stored as strings by a hand-edited file', () => {
    expect(normaliseSettings({ launchAtLogin: 'true' }).launchAtLogin).toBe(true);
    expect(normaliseSettings({ launchAtLogin: 'false' }).launchAtLogin).toBe(false);
  });

  it('drops values of the wrong type instead of propagating them', () => {
    const settings = normaliseSettings({
      minimiseToTray: 'yes please',
      spellCheckLanguages: 'en',
      updateChannel: 'nightly',
    });

    expect(settings.minimiseToTray).toBe(DEFAULT_SETTINGS.minimiseToTray);
    expect(settings.spellCheckLanguages).toEqual([]);
    expect(settings.updateChannel).toBe('latest');
  });

  it('rejects an invalid global shortcut, which would throw on registration', () => {
    expect(normaliseSettings({ globalShortcut: 'NotAKey' }).globalShortcut).toBe(
      DEFAULT_SETTINGS.globalShortcut
    );
    expect(normaliseSettings({ globalShortcut: 'CommandOrControl+Shift+K' }).globalShortcut).toBe(
      'CommandOrControl+Shift+K'
    );
  });
});

describe('applyPatch', () => {
  it('ignores keys that are not part of the schema', () => {
    const settings = applyPatch(DEFAULT_SETTINGS, { somethingElse: 'x', closeToTray: false });

    expect(settings.closeToTray).toBe(false);
    expect(settings.somethingElse).toBeUndefined();
  });

  it('does not mutate the input', () => {
    const current = { ...DEFAULT_SETTINGS };
    applyPatch(current, { closeToTray: false });
    expect(current.closeToTray).toBe(DEFAULT_SETTINGS.closeToTray);
  });

  it('re-validates the merged result', () => {
    expect(applyPatch(DEFAULT_SETTINGS, { updateChannel: 'nope' }).updateChannel).toBe('latest');
  });
});

describe('isValidAccelerator', () => {
  it('accepts modifier plus key combinations', () => {
    expect(isValidAccelerator('CommandOrControl+Alt+T')).toBe(true);
    expect(isValidAccelerator('Shift+F5')).toBe(true);
  });

  it('rejects bare keys, modifier-only and malformed input', () => {
    expect(isValidAccelerator('T')).toBe(false);
    expect(isValidAccelerator('CommandOrControl+')).toBe(false);
    expect(isValidAccelerator('Ctrl+Shift')).toBe(false);
    expect(isValidAccelerator('')).toBe(false);
    expect(isValidAccelerator(42)).toBe(false);
  });
});

describe('tray defaults', () => {
  // Regression: minimise-to-tray shipped on by default, so minimising on
  // Windows made the app vanish from the taskbar. Minimise belongs to the OS;
  // only closing should hide to the tray.
  it('does not minimise to the tray unless asked', () => {
    expect(DEFAULT_SETTINGS.minimiseToTray).toBe(false);
  });

  it('still keeps running in the tray when the window is closed', () => {
    expect(DEFAULT_SETTINGS.closeToTray).toBe(true);
  });
});

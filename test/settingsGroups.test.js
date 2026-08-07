import { createRequire } from 'node:module';

import { beforeEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);

const settingsGroups = require('../src/features/settingsGroups.js');
const menu = require('../src/features/menu.js');
const commands = require('../src/features/commands.js');

/**
 * The settings-group list crosses from the renderer into main, so it is
 * untrusted input: the page it comes from renders carrier chat and
 * AI-extracted document text.
 */

const group = (overrides = {}) => ({
  id: 'sg-1',
  name: 'Dispatch',
  shortcut: '1',
  baseSlug: '/planBoard',
  ...overrides,
});

beforeEach(() => settingsGroups.clear());

describe('settingsGroups.normalise', () => {
  it('keeps a well-formed group intact', () => {
    const { settingsGroups: groups } = settingsGroups.normalise({
      activeSettingsGroupId: 'sg-1',
      settingsGroups: [group()],
    });

    expect(groups).toEqual([
      { id: 'sg-1', name: 'Dispatch', shortcut: '1', baseSlug: '/planBoard' },
    ]);
  });

  it('drops entries without an id or a name, which could not be clicked anyway', () => {
    const { settingsGroups: groups } = settingsGroups.normalise({
      settingsGroups: [group({ id: '' }), group({ id: 'sg-2', name: '   ' }), group()],
    });

    expect(groups.map((g) => g.id)).toEqual(['sg-1']);
  });

  it('survives junk instead of a list', () => {
    expect(settingsGroups.normalise(null).settingsGroups).toEqual([]);
    expect(settingsGroups.normalise({ settingsGroups: 'nope' }).settingsGroups).toEqual([]);
    expect(settingsGroups.normalise({ settingsGroups: [null, 7] }).settingsGroups).toEqual([]);
  });

  it('rejects a shortcut that is not a single alphanumeric key', () => {
    const { settingsGroups: groups } = settingsGroups.normalise({
      settingsGroups: [
        group({ id: 'a', shortcut: 'F1' }),
        group({ id: 'b', shortcut: '+' }),
        group({ id: 'c', shortcut: '' }),
        group({ id: 'd', shortcut: 'q' }),
      ],
    });

    expect(groups.map((g) => g.shortcut)).toEqual(['', '', '', 'Q']);
  });

  // Electron binds only one of a duplicated accelerator and silently ignores
  // the rest, so the second claim has to lose its key rather than its entry.
  it('gives a duplicated key to the first claimant only', () => {
    const { settingsGroups: groups } = settingsGroups.normalise({
      settingsGroups: [group({ id: 'a', shortcut: '1' }), group({ id: 'b', shortcut: '1' })],
    });

    expect(groups.map((g) => g.shortcut)).toEqual(['1', '']);
    expect(groups).toHaveLength(2);
  });

  it('caps how many groups a page can push into the menu bar', () => {
    const many = Array.from({ length: 100 }, (_unused, index) =>
      group({ id: `sg-${index}`, shortcut: '' })
    );

    expect(settingsGroups.normalise({ settingsGroups: many }).settingsGroups).toHaveLength(
      settingsGroups.MAXIMUM_GROUPS
    );
  });

  it('ignores an active id that is not one of the groups', () => {
    const { activeSettingsGroupId } = settingsGroups.normalise({
      activeSettingsGroupId: 'sg-999',
      settingsGroups: [group()],
    });

    expect(activeSettingsGroupId).toBeNull();
  });
});

describe('settingsGroups.set', () => {
  it('reports a change the first time it is told anything', () => {
    expect(settingsGroups.set({ settingsGroups: [group()] }).changed).toBe(true);
  });

  // The app republishes on every settings fetch. Rebuilding the menu each time
  // would close one the user has open.
  it('reports no change when the same list is republished', () => {
    const payload = { activeSettingsGroupId: 'sg-1', settingsGroups: [group()] };

    settingsGroups.set(payload);
    expect(settingsGroups.set(payload).changed).toBe(false);
  });

  it('reports a change when only the active group moved', () => {
    settingsGroups.set({
      activeSettingsGroupId: 'sg-1',
      settingsGroups: [group(), group({ id: 'sg-2', name: 'Finance', shortcut: '2' })],
    });

    expect(
      settingsGroups.set({
        activeSettingsGroupId: 'sg-2',
        settingsGroups: [group(), group({ id: 'sg-2', name: 'Finance', shortcut: '2' })],
      }).changed
    ).toBe(true);
  });

  it('forgets everything on clear, so a signed-out shell shows no menu', () => {
    settingsGroups.set({ settingsGroups: [group()] });
    settingsGroups.clear();

    expect(settingsGroups.getAll()).toEqual([]);
    expect(settingsGroups.getActiveId()).toBeNull();
  });
});

describe('the Perspective menu', () => {
  it('is absent entirely until the app publishes groups', () => {
    expect(menu.perspectiveMenu()).toBeNull();

    const labels = menu.build({}).template.map((item) => item.label);
    expect(labels).not.toContain('Perspective');
  });

  it('lists every group with its accelerator and ticks the active one', () => {
    settingsGroups.set({
      activeSettingsGroupId: 'sg-2',
      settingsGroups: [group(), group({ id: 'sg-2', name: 'Finance', shortcut: '2' })],
    });

    const built = menu.perspectiveMenu();

    expect(built.label).toBe('Perspective');
    expect(built.submenu.map((item) => item.label)).toEqual(['Dispatch', 'Finance']);
    expect(built.submenu.map((item) => item.checked)).toEqual([false, true]);
    expect(built.submenu.map((item) => item.accelerator)).toEqual([
      menu.settingsGroupAccelerator('1'),
      menu.settingsGroupAccelerator('2'),
    ]);
  });

  it('leaves a group without a key in the menu, just without an accelerator', () => {
    settingsGroups.set({ settingsGroups: [group({ shortcut: '' })] });

    const [item] = menu.perspectiveMenu().submenu;
    expect(item.label).toBe('Dispatch');
    expect(item.accelerator).toBeUndefined();
  });

  it('asks the app to switch, rather than navigating the window itself', () => {
    settingsGroups.set({ settingsGroups: [group()] });
    const send = vi.spyOn(commands, 'send').mockReturnValue(true);

    menu.perspectiveMenu().submenu[0].click();

    expect(send).toHaveBeenCalledWith('switch-settings-group', { settingsGroupId: 'sg-1' });
    send.mockRestore();
  });

  // The plain navigation shortcuts (Go menu) all require Shift to be up, so
  // adding Shift here is what keeps the two sets from colliding.
  it('adds Shift to the navigation modifier', () => {
    const navigate = menu.navigationAccelerator('1');
    const perspective = menu.settingsGroupAccelerator('1');

    expect(perspective).not.toBe(navigate);
    expect(perspective).toContain('Shift+');
    expect(perspective.endsWith('+1')).toBe(true);
  });

  it('never reuses the tab-switching Command/Control+1..9', () => {
    expect(menu.settingsGroupAccelerator('1')).not.toMatch(/^(CommandOrControl|Command|Control)\+1$/);
  });
});

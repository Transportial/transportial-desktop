const logger = require('../util/logger');

/**
 * The user's settings groups — their "perspectives" — as published by the web
 * app.
 *
 * The shell has no session and no idea who is signed in, so it cannot fetch
 * these itself; the app pushes them whenever they change and this module just
 * remembers the last thing it was told. That makes the list a *renderer*-owned
 * value crossing into main, so everything is re-validated here rather than
 * trusted: the page renders carrier chat and AI-extracted document text, and a
 * malformed entry must not be able to take the menu down.
 *
 * Pure module — unit-testable, no Electron imports.
 */

const MAXIMUM_GROUPS = 24;
const MAXIMUM_NAME_LENGTH = 60;

/** Matches `normaliseShortcut` in the web app: one alphanumeric key, or none. */
function normaliseShortcut(value) {
  if (typeof value !== 'string') return '';

  const trimmed = value.trim().toUpperCase();
  return /^[A-Z0-9]$/.test(trimmed) ? trimmed : '';
}

function normaliseName(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, MAXIMUM_NAME_LENGTH);
}

/**
 * Drops anything unusable and keeps the first claim on a duplicated key, so the
 * menu can never offer the same accelerator twice — Electron would bind only
 * one of them and silently ignore the rest.
 *
 * @param {object} [payload]
 * @returns {{activeSettingsGroupId: string|null, settingsGroups: Array<{id: string, name: string, shortcut: string, baseSlug: string}>}}
 */
function normalise(payload) {
  const source = payload && typeof payload === 'object' ? payload : {};
  const groups = Array.isArray(source.settingsGroups) ? source.settingsGroups : [];

  const claimed = new Set();
  const settingsGroups = [];

  groups.forEach((group) => {
    if (settingsGroups.length >= MAXIMUM_GROUPS) return;
    if (!group || typeof group !== 'object') return;

    const id = typeof group.id === 'string' ? group.id.trim() : '';
    const name = normaliseName(group.name);
    if (!id || !name) return;

    let shortcut = normaliseShortcut(group.shortcut);
    if (shortcut && claimed.has(shortcut)) shortcut = '';
    if (shortcut) claimed.add(shortcut);

    settingsGroups.push({
      id,
      name,
      shortcut,
      baseSlug: typeof group.baseSlug === 'string' ? group.baseSlug.trim() : '',
    });
  });

  const activeSettingsGroupId =
    typeof source.activeSettingsGroupId === 'string' ? source.activeSettingsGroupId.trim() : '';

  return {
    activeSettingsGroupId:
      settingsGroups.some((group) => group.id === activeSettingsGroupId)
        ? activeSettingsGroupId
        : null,
    settingsGroups,
  };
}

let state = { activeSettingsGroupId: null, settingsGroups: [] };

function isSame(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * @param {object} payload
 * @returns {{changed: boolean, settingsGroups: Array}} `changed` is false when
 *   the app re-published an identical list, which it does on every settings
 *   fetch — rebuilding the menu each time would drop an open menu.
 */
function set(payload) {
  const next = normalise(payload);

  if (isSame(next, state)) return { changed: false, settingsGroups: state.settingsGroups };

  logger.info('settings groups: published', next.settingsGroups.length);
  state = next;

  return { changed: true, settingsGroups: state.settingsGroups };
}

function getAll() {
  return state.settingsGroups;
}

function getActiveId() {
  return state.activeSettingsGroupId;
}

/** Forgotten on sign-out / environment switch, so a stale menu cannot linger. */
function clear() {
  state = { activeSettingsGroupId: null, settingsGroups: [] };
}

module.exports = { MAXIMUM_GROUPS, normalise, normaliseShortcut, set, getAll, getActiveId, clear };

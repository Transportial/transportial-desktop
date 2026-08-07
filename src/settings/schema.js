/**
 * Machine-local desktop preferences.
 *
 * Deliberately *not* stored on the platform: these describe this installation
 * (which tenant it opens, whether it lives in the tray, whether it launches at
 * login), not the user's account.  Everything a user can notice is
 * configurable here, and every value is coerced on read so a hand-edited or
 * half-written settings.json can never crash the shell.
 *
 * Pure module — unit-testable, no Electron imports.
 */

const DEFAULT_SETTINGS = {
  // where to connect
  environmentId: 'production',
  customUrl: '',

  // window behaviour
  // Off by default: minimise is expected to put the window in the taskbar, not
  // make it vanish. Only *closing* goes to the tray.
  minimiseToTray: false,
  closeToTray: true,
  startMinimised: false,
  launchAtLogin: false,
  alwaysOnTopPopouts: false,

  // notifications
  nativeNotifications: true,
  notifyOnChatMessage: true,
  notifyOnAlert: true,
  notifyWhenFocused: false,
  notificationSound: true,
  flashFrameOnNotification: true,
  showBadgeCount: true,

  // downloads
  askWhereToSaveDownloads: false,
  notifyOnDownloadComplete: true,

  // shell
  globalShortcutEnabled: true,
  globalShortcut: 'CommandOrControl+Alt+T',
  spellCheckEnabled: true,
  spellCheckLanguages: [],
  hardwareAccelerationEnabled: true,
  showDevelopmentEnvironment: false,

  // updates
  autoUpdateEnabled: true,
  autoDownloadUpdates: true,
  updateChannel: 'latest',
};

const BOOLEAN_KEYS = Object.keys(DEFAULT_SETTINGS).filter(
  (key) => typeof DEFAULT_SETTINGS[key] === 'boolean'
);

const UPDATE_CHANNELS = ['latest', 'beta', 'alpha'];

/**
 * An accelerator we hand to `globalShortcut.register()` must be syntactically
 * valid or Electron throws — and a throw during startup wiring would take the
 * whole app down.  Accepts `Modifier+...+Key`.
 */
function isValidAccelerator(value) {
  if (typeof value !== 'string' || !value.trim()) return false;

  const parts = value.split('+').map((part) => part.trim());
  if (parts.length < 2) return false;
  if (parts.some((part) => !part)) return false;

  const modifiers = [
    'Command',
    'Cmd',
    'Control',
    'Ctrl',
    'CommandOrControl',
    'CmdOrCtrl',
    'Alt',
    'Option',
    'AltGr',
    'Shift',
    'Super',
    'Meta',
  ];

  const key = parts[parts.length - 1];
  const usedModifiers = parts.slice(0, -1);

  if (!usedModifiers.every((part) => modifiers.includes(part))) return false;
  if (modifiers.includes(key)) return false;

  return /^[A-Za-z0-9]$|^F([1-9]|1[0-9]|2[0-4])$|^(Space|Tab|Backspace|Delete|Insert|Return|Enter|Up|Down|Left|Right|Home|End|PageUp|PageDown|Escape|Plus)$/.test(
    key
  );
}

function coerceBoolean(value, fallback) {
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  return fallback;
}

/**
 * Merges stored values over the defaults, dropping anything unknown or of the
 * wrong type.  Always returns a complete, valid settings object.
 *
 * @param {object} [stored]
 * @returns {object}
 */
function normaliseSettings(stored) {
  const source = stored && typeof stored === 'object' ? stored : {};
  const settings = { ...DEFAULT_SETTINGS };

  BOOLEAN_KEYS.forEach((key) => {
    settings[key] = coerceBoolean(source[key], DEFAULT_SETTINGS[key]);
  });

  if (typeof source.environmentId === 'string' && source.environmentId.trim()) {
    settings.environmentId = source.environmentId.trim();
  }

  if (typeof source.customUrl === 'string') {
    settings.customUrl = source.customUrl.trim();
  }

  if (isValidAccelerator(source.globalShortcut)) {
    settings.globalShortcut = source.globalShortcut.trim();
  }

  if (Array.isArray(source.spellCheckLanguages)) {
    settings.spellCheckLanguages = source.spellCheckLanguages
      .filter((language) => typeof language === 'string' && language.trim())
      .map((language) => language.trim());
  }

  if (UPDATE_CHANNELS.includes(source.updateChannel)) {
    settings.updateChannel = source.updateChannel;
  }

  return settings;
}

/**
 * Applies a partial update, ignoring keys that are not part of the schema so a
 * compromised renderer cannot smuggle arbitrary values into the settings file.
 *
 * @param {object} current
 * @param {object} patch
 * @returns {object} a new settings object — the input is never mutated
 */
function applyPatch(current, patch) {
  const safePatch = patch && typeof patch === 'object' ? patch : {};
  const known = Object.keys(safePatch).filter((key) =>
    Object.prototype.hasOwnProperty.call(DEFAULT_SETTINGS, key)
  );

  const merged = { ...normaliseSettings(current) };
  known.forEach((key) => {
    merged[key] = safePatch[key];
  });

  return normaliseSettings(merged);
}

module.exports = {
  DEFAULT_SETTINGS,
  UPDATE_CHANNELS,
  isValidAccelerator,
  normaliseSettings,
  applyPatch,
};

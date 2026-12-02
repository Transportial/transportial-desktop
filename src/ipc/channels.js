/**
 * Every IPC channel name used between the shell (main) and the OTMS web app
 * (renderer, via preload).  Kept in one file so main and preload can never
 * drift apart — a typo here fails loudly in both processes instead of
 * silently dropping messages.
 *
 * Naming: `desktop:<area>:<verb>`.
 *   invoke/handle  -> request/response  (renderer asks the shell for something)
 *   send/on        -> one-way events    (shell pushes into the renderer)
 */

// --- renderer -> main (invoke / handle) ---
const INVOKE = {
  GET_CONTEXT: 'desktop:app:get-context',
  SET_BADGE_COUNT: 'desktop:badge:set',
  FLASH_FRAME: 'desktop:window:flash',
  NOTIFY: 'desktop:notification:show',
  OPEN_WINDOW: 'desktop:window:open',
  WINDOW_COMMAND: 'desktop:window:command',
  GET_WINDOW_STATE: 'desktop:window:get-state',
  OPEN_EXTERNAL: 'desktop:shell:open-external',
  SHOW_ITEM_IN_FOLDER: 'desktop:shell:show-item',
  OPEN_PATH: 'desktop:shell:open-path',
  SETTINGS_GET: 'desktop:settings:get',
  SETTINGS_SET: 'desktop:settings:set',
  SETTINGS_GROUPS_SET: 'desktop:settingsGroups:set',
  ENVIRONMENTS_LIST: 'desktop:environment:list',
  ENVIRONMENT_SWITCH: 'desktop:environment:switch',
  UPDATE_CHECK: 'desktop:update:check',
  UPDATE_INSTALL: 'desktop:update:install',
  PRINT: 'desktop:window:print',
  STAGE_FILE_DRAG: 'desktop:file:stage-drag',
};

// --- renderer -> main, fire-and-forget (send / on) ---
// A native drag must start while the renderer's `dragstart` is still running;
// awaiting an invoke round-trip would let the mouse gesture end first.
const SEND = {
  START_FILE_DRAG: 'desktop:file:start-drag',
};

// --- main -> renderer (send / on) ---
const EVENT = {
  NAVIGATE: 'desktop:navigate',
  COMMAND: 'desktop:command',
  POWER_RESUME: 'desktop:power:resume',
  ONLINE_STATUS: 'desktop:network:status',
  DOWNLOAD_PROGRESS: 'desktop:download:progress',
  SETTINGS_CHANGED: 'desktop:settings:changed',
  UPDATE_STATUS: 'desktop:update:status',
  WINDOW_STATE: 'desktop:window:state',
};

// --- internal, shell-owned pages (offline / loading) -> main ---
const INTERNAL = {
  RETRY_LOAD: 'desktop:internal:retry-load',
  OPEN_SETTINGS: 'desktop:internal:open-settings',
  QUIT: 'desktop:internal:quit',
};

module.exports = { INVOKE, SEND, EVENT, INTERNAL };

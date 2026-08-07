import { vi } from 'vitest'

/**
 * Stand-in for electron-updater. The real package wires itself to Electron
 * internals on import and cannot run outside a packaged app, which would leave
 * the update path — the one that already shipped a bug — untestable.
 *
 * Handlers are captured so a test can drive the lifecycle by hand.
 */

export const handlers = {}

export const autoUpdater = {
  autoDownload: false,
  autoInstallOnAppQuit: false,
  channel: 'latest',
  logger: null,

  on: vi.fn((event, handler) => {
    handlers[event] = handler
    return autoUpdater
  }),

  checkForUpdates: vi.fn(() => Promise.resolve({ updateInfo: { version: '1.0.1' } })),
  quitAndInstall: vi.fn(),
}

/** Fires a captured handler, e.g. emit('update-downloaded', { version: '1.0.1' }). */
export function emit(event, payload) {
  return handlers[event]?.(payload)
}

/**
 * Clears call history only. Handlers are deliberately kept: the module under
 * test registers them once on first load and caches the instance, exactly as
 * it does in the real app — dropping them here would leave later tests unable
 * to drive the lifecycle at all.
 */
export function reset() {
  autoUpdater.on.mockClear()
  autoUpdater.checkForUpdates.mockClear()
  autoUpdater.quitAndInstall.mockClear()
}

export default { autoUpdater }

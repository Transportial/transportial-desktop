import { createRequire } from 'node:module'

import { beforeEach, describe, expect, it, vi } from 'vitest'

import electron from 'electron'
import { autoUpdater, emit, reset } from './mocks/electron-updater.js'

// The shell is CommonJS; `require` keeps the tests in the same module registry
// the modules use for each other.
const require = createRequire(import.meta.url)

const updater = require('../src/features/updater.js')

describe('installing an update', () => {
  beforeEach(() => {
    reset()
    electron.app.isPackaged = true
    electron.dialog.showMessageBox.mockClear()
    // "Later" — the prompt must not install behind the test's back.
    electron.dialog.showMessageBox.mockResolvedValue({ response: 1 })
  })

  it('does nothing when no update has been downloaded', () => {
    const prepare = vi.fn()
    updater.setPrepareForQuit(prepare)

    expect(updater.install()).toBe(false)
    expect(prepare).not.toHaveBeenCalled()
    expect(autoUpdater.quitAndInstall).not.toHaveBeenCalled()
  })

  it('stands the quit blockers down BEFORE asking the app to quit', async () => {
    // This is the regression: close-to-tray cancels the window close and the
    // tray keeps the process alive, so `quitAndInstall` waits for an exit that
    // never comes and the update silently never applies. The teardown has to
    // run first — ordering is the whole point of the test.
    const order = []
    updater.setPrepareForQuit(() => order.push('prepare'))
    autoUpdater.quitAndInstall.mockImplementation(() => order.push('quitAndInstall'))

    await updater.check({ silent: true })
    emit('update-downloaded', { version: '1.0.1' })

    expect(updater.install()).toBe(true)
    await new Promise((resolve) => setImmediate(resolve))

    expect(order).toEqual(['prepare', 'quitAndInstall'])
    expect(updater.isQuittingForUpdate()).toBe(true)
  })
})

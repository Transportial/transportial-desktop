import Module from 'node:module';

import * as electronMock from './mocks/electron.js'
import * as electronUpdaterMock from './mocks/electron-updater.js';

/**
 * The shell is CommonJS (Electron's preload cannot be anything else while
 * sandboxed), and a `require('electron')` inside a CJS module is resolved by
 * Node itself — Vite aliases and `vi.mock` never see it, and the real package
 * exports nothing but a path to a binary.
 *
 * Patching the loader is the one interception point that covers both, and it
 * is what lets the tests exercise the real modules instead of a re-implemented
 * copy of their logic.
 */

const originalLoad = Module._load;

Module._load = function loadWithElectronMock(request, ...rest) {
  if (request === 'electron') return electronMock;
  // electron-updater wires itself to Electron internals on import and cannot
  // run outside a packaged app, so the update path needs a stand-in too.
  if (request === 'electron-updater') return electronUpdaterMock;
  return originalLoad.call(this, request, ...rest);
};

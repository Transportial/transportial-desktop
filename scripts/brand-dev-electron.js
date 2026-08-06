#!/usr/bin/env node

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

/**
 * Makes `npm run desktop:dev` look like Transportial on macOS.
 *
 * Running from source executes `node_modules/electron/dist/Electron.app`, and
 * macOS takes the menu-bar title and the dock icon from *that* bundle — not
 * from anything the app can set at runtime. `app.setName()` fixes the menu
 * contents and `app.dock.setIcon()` fixes the icon, but the title next to the
 *  is whatever CFBundleName says, so it keeps reading "Electron".
 *
 * This patches the local dev copy of Electron. It is opt-in rather than a
 * postinstall hook because it edits node_modules and invalidates the bundle's
 * signature (re-signed ad-hoc below, or macOS refuses to launch it).
 *
 *   node scripts/brand-dev-electron.js            apply
 *   node scripts/brand-dev-electron.js --revert   undo
 *
 * Packaged builds need none of this — electron-builder writes the real bundle.
 */

const APP_NAME = 'Transportial';

const ELECTRON_APP = path.join(
  __dirname,
  '..',
  'node_modules',
  'electron',
  'dist',
  'Electron.app'
);
const CONTENTS = path.join(ELECTRON_APP, 'Contents');
const INFO_PLIST = path.join(CONTENTS, 'Info.plist');
const BACKUP_PLIST = path.join(CONTENTS, 'Info.plist.transportial-backup');
const ICNS = path.join(CONTENTS, 'Resources', 'electron.icns');
const BACKUP_ICNS = path.join(CONTENTS, 'Resources', 'electron.icns.transportial-backup');
const SOURCE_ICON = path.join(__dirname, '..', 'resources', 'icons', 'icon.png');

function log(message) {
  process.stdout.write(`brand-dev-electron: ${message}\n`);
}

function run(command, args) {
  return execFileSync(command, args, { encoding: 'utf8' }).trim();
}

function plistSet(key, value) {
  try {
    run('/usr/libexec/PlistBuddy', ['-c', `Set :${key} ${value}`, INFO_PLIST]);
  } catch (_error) {
    run('/usr/libexec/PlistBuddy', ['-c', `Add :${key} string ${value}`, INFO_PLIST]);
  }
}

/** Ad-hoc signature: editing anything inside the bundle invalidates the old one. */
function resign() {
  try {
    run('codesign', ['--force', '--deep', '--sign', '-', ELECTRON_APP]);
    log('re-signed the bundle (ad-hoc)');
  } catch (error) {
    log(`WARNING could not re-sign: ${error.message}`);
    log('if the app refuses to launch, run: npm install --force electron');
  }
}

function buildIcns() {
  const iconset = path.join(os.tmpdir(), 'transportial-dev.iconset');
  fs.rmSync(iconset, { recursive: true, force: true });
  fs.mkdirSync(iconset, { recursive: true });

  // Only these sizes are valid iconset names; iconutil silently drops anything
  // else (a 64x64 entry looks like it worked and simply is not in the icns).
  const sizes = [16, 32, 128, 256, 512];
  sizes.forEach((size) => {
    run('sips', ['-z', String(size), String(size), SOURCE_ICON, '--out', path.join(iconset, `icon_${size}x${size}.png`)]);
    run('sips', ['-z', String(size * 2), String(size * 2), SOURCE_ICON, '--out', path.join(iconset, `icon_${size}x${size}@2x.png`)]);
  });

  const output = path.join(os.tmpdir(), 'transportial-dev.icns');
  run('iconutil', ['-c', 'icns', iconset, '-o', output]);
  fs.rmSync(iconset, { recursive: true, force: true });

  return output;
}

/**
 * macOS caches app icons per bundle, and the About panel reads
 * `NSApplicationIcon` from that cache — so a replaced icns keeps showing the
 * Electron atom until LaunchServices is told the bundle changed.
 */
function refreshIconCaches() {
  const lsregister =
    '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';

  try {
    fs.utimesSync(ELECTRON_APP, new Date(), new Date());
    if (fs.existsSync(lsregister)) run(lsregister, ['-f', ELECTRON_APP]);
    run('killall', ['Dock']);
    log('icon caches refreshed (the Dock restarts, which is instant)');
  } catch (error) {
    log(`note: could not refresh the icon cache (${error.message})`);
    log('log out and back in, or run: killall Dock');
  }
}

function apply() {
  if (!fs.existsSync(BACKUP_PLIST)) fs.copyFileSync(INFO_PLIST, BACKUP_PLIST);
  if (fs.existsSync(ICNS) && !fs.existsSync(BACKUP_ICNS)) fs.copyFileSync(ICNS, BACKUP_ICNS);

  plistSet('CFBundleName', APP_NAME);
  plistSet('CFBundleDisplayName', APP_NAME);
  log(`menu bar and dock name set to "${APP_NAME}"`);

  try {
    fs.copyFileSync(buildIcns(), ICNS);
    log('dock icon replaced with the Transportial mark');
  } catch (error) {
    log(`WARNING could not build the icns: ${error.message}`);
  }

  resign();
  refreshIconCaches();
  log('done — fully quit the running app (Cmd+Q) and start it again');
}

function revert() {
  if (!fs.existsSync(BACKUP_PLIST)) {
    log('nothing to revert');
    return;
  }

  fs.copyFileSync(BACKUP_PLIST, INFO_PLIST);
  fs.rmSync(BACKUP_PLIST, { force: true });

  if (fs.existsSync(BACKUP_ICNS)) {
    fs.copyFileSync(BACKUP_ICNS, ICNS);
    fs.rmSync(BACKUP_ICNS, { force: true });
  }

  resign();
  refreshIconCaches();
  log('reverted to the stock Electron bundle');
}

function main() {
  if (process.platform !== 'darwin') {
    log('macOS only — Windows and Linux show the right name and icon already');
    return;
  }

  if (!fs.existsSync(INFO_PLIST)) {
    log('no local Electron bundle found — run npm install first');
    return;
  }

  if (process.argv.includes('--revert')) revert();
  else apply();
}

main();

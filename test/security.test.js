import { createRequire } from 'node:module';

import { describe, expect, it } from 'vitest';

// The shell is CommonJS; `require` keeps the tests in the same module registry
// the modules use for each other.
const require = createRequire(import.meta.url);

const navigation = require('../src/security/navigation.js');
const permissions = require('../src/security/permissions.js');
const downloads = require('../src/features/downloads.js');

const ORIGINS = ['https://portal.otms.transportial.com', 'http://localhost:3000'];

describe('navigation.isInternalUrl', () => {
  it('recognises the configured portal', () => {
    expect(navigation.isInternalUrl('https://portal.otms.transportial.com/trips/1', ORIGINS)).toBe(
      true
    );
  });

  it('treats a look-alike host as external', () => {
    expect(
      navigation.isInternalUrl('https://portal.otms.transportial.com.evil.example/trips', ORIGINS)
    ).toBe(false);
  });

  it('treats another tenant portal as external when it is not configured', () => {
    expect(navigation.isInternalUrl('https://app.feelogic.nl/dashboard', ORIGINS)).toBe(false);
  });

  it('handles junk without throwing', () => {
    expect(navigation.isInternalUrl('not-a-url', ORIGINS)).toBe(false);
    expect(navigation.isInternalUrl(undefined, ORIGINS)).toBe(false);
  });
});

describe('navigation.isSafeExternalUrl', () => {
  it('allows the schemes a chat message legitimately contains', () => {
    expect(navigation.isSafeExternalUrl('https://carrier.example/track/1')).toBe(true);
    expect(navigation.isSafeExternalUrl('mailto:planner@example.com')).toBe(true);
    expect(navigation.isSafeExternalUrl('tel:+31101234567')).toBe(true);
  });

  it('blocks schemes that would reach the local machine', () => {
    expect(navigation.isSafeExternalUrl('file:///Users/planner/.ssh/id_rsa')).toBe(false);
    expect(navigation.isSafeExternalUrl('smb://fileserver/share')).toBe(false);
    expect(navigation.isSafeExternalUrl('javascript:alert(1)')).toBe(false);
    expect(navigation.isSafeExternalUrl('')).toBe(false);
  });
});

describe('permissions.isPermissionAllowed', () => {
  const url = 'https://portal.otms.transportial.com/trips/1';

  it('grants what the app actually uses', () => {
    expect(permissions.isPermissionAllowed('notifications', url, ORIGINS)).toBe(true);
    expect(permissions.isPermissionAllowed('geolocation', url, ORIGINS)).toBe(true);
  });

  it('denies every hardware permission the app has no code path for', () => {
    // Electron grants everything by default — the opposite of a browser — so
    // this list is the only thing standing between a compromised page and a
    // dispatcher's webcam.
    permissions.DENIED_PERMISSIONS.forEach((permission) => {
      expect(permissions.isPermissionAllowed(permission, url, ORIGINS)).toBe(false);
    });
  });

  it('denies anything not explicitly granted, including permissions added by a future Chromium', () => {
    expect(permissions.isPermissionAllowed('some-future-capability', url, ORIGINS)).toBe(false);
  });

  it('denies even granted permissions to an unknown origin', () => {
    expect(
      permissions.isPermissionAllowed('notifications', 'https://evil.example/page', ORIGINS)
    ).toBe(false);
  });
});

describe('downloads.canOpen', () => {
  it('allows the document types the platform produces', () => {
    expect(downloads.canOpen('/Users/planner/Downloads/cmr-4821.pdf')).toBe(true);
    expect(downloads.canOpen('/Users/planner/Downloads/export.XLSX')).toBe(true);
  });

  it('refuses executables that would run on one click', () => {
    expect(downloads.canOpen('/Users/planner/Downloads/invoice.exe')).toBe(false);
    expect(downloads.canOpen('/Users/planner/Downloads/setup.sh')).toBe(false);
    expect(downloads.canOpen('')).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';

import { createRequire } from 'node:module';

// The shell is CommonJS. Loading it with `require` (not an ESM import) keeps
// the tests in the same module registry the modules use for each other —
// otherwise a test and the code under test end up with separate copies of the
// settings store.
const require = createRequire(import.meta.url);
const deepLinkUrl = require('../src/util/deepLinkUrl.js');

const { parseDeepLink, parseDeepLinkFromArgv, sanitisePath, toAbsoluteUrl } = deepLinkUrl;

const ORIGINS = ['https://portal.otms.transportial.com'];

describe('sanitisePath', () => {
  it('adds a leading slash', () => {
    expect(sanitisePath('trips/123')).toBe('/trips/123');
  });

  it('rejects protocol-relative paths that would resolve off-origin', () => {
    expect(sanitisePath('//evil.example.com/steal')).toBeNull();
  });

  it('rejects backslashes, which some url parsers treat as separators', () => {
    expect(sanitisePath('/trips\\..\\..\\evil')).toBeNull();
  });

  it('rejects empty input', () => {
    expect(sanitisePath('   ')).toBeNull();
    expect(sanitisePath(null)).toBeNull();
  });
});

describe('parseDeepLink', () => {
  it('reads a path from the host segment', () => {
    expect(parseDeepLink('transportial://trips/123')).toEqual({ path: '/trips/123' });
  });

  it('reads the open?path form and keeps the query string', () => {
    expect(parseDeepLink('transportial://open?path=/planBoard%3Fdate%3D2026-08-06')).toEqual({
      path: '/planBoard?date=2026-08-06',
    });
  });

  it('accepts an absolute url on a known origin', () => {
    expect(
      parseDeepLink('https://portal.otms.transportial.com/transportOrders/9?tab=goods', ORIGINS)
    ).toEqual({ path: '/transportOrders/9?tab=goods' });
  });

  it('refuses an absolute url on an unknown origin', () => {
    expect(parseDeepLink('https://evil.example.com/trips/1', ORIGINS)).toBeNull();
  });

  it('refuses an open?url pointing off-origin', () => {
    expect(
      parseDeepLink('transportial://open?url=https://evil.example.com/trips/1', ORIGINS)
    ).toBeNull();
  });

  it('ignores other schemes and junk', () => {
    expect(parseDeepLink('otherapp://trips/1')).toBeNull();
    expect(parseDeepLink('not a url')).toBeNull();
    expect(parseDeepLink('')).toBeNull();
    expect(parseDeepLink(undefined)).toBeNull();
  });
});

describe('parseDeepLinkFromArgv', () => {
  it('finds the link among chromium switches', () => {
    const argv = ['/Applications/OTMS.app', '--allow-file-access', 'transportial://trips/42'];
    expect(parseDeepLinkFromArgv(argv)).toEqual({ path: '/trips/42' });
  });

  it('returns null when there is no link', () => {
    expect(parseDeepLinkFromArgv(['/Applications/OTMS.app', '--launched-at-login'])).toBeNull();
    expect(parseDeepLinkFromArgv(undefined)).toBeNull();
  });
});

describe('toAbsoluteUrl', () => {
  it('joins without doubling slashes', () => {
    expect(toAbsoluteUrl('https://portal.otms.transportial.com/', '/trips/1')).toBe(
      'https://portal.otms.transportial.com/trips/1'
    );
  });

  it('falls back to the root for an unusable path', () => {
    expect(toAbsoluteUrl('https://portal.otms.transportial.com', '//evil.example.com')).toBe(
      'https://portal.otms.transportial.com/'
    );
  });
});

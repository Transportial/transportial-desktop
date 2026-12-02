import { describe, expect, it } from 'vitest';

import { createRequire } from 'node:module';

// The shell is CommonJS. Loading it with `require` (not an ESM import) keeps
// the tests in the same module registry the modules use for each other —
// otherwise a test and the code under test end up with separate copies of the
// settings store.
const require = createRequire(import.meta.url);
const environments = require('../src/config/environments.js');

const {
  BUILT_IN_ENVIRONMENTS,
  normaliseUrl,
  listEnvironments,
  resolveEnvironment,
  allowedOrigins,
} = environments;

describe('normaliseUrl', () => {
  it('strips trailing slashes so origins compare equal', () => {
    expect(normaliseUrl('https://portal.otms.transportial.com/')).toBe(
      'https://portal.otms.transportial.com'
    );
  });

  it('assumes https for a bare hostname', () => {
    expect(normaliseUrl('portal.dev.otms.transportial.com')).toBe(
      'https://portal.dev.otms.transportial.com'
    );
  });

  it('allows plain http only for loopback', () => {
    expect(normaliseUrl('http://localhost:3000')).toBe('http://localhost:3000');
    expect(normaliseUrl('http://portal.otms.transportial.com')).toBeNull();
  });

  it('treats *.localhost tenant hosts as loopback (RFC 6761)', () => {
    expect(normaliseUrl('http://demo.localhost:3000')).toBe('http://demo.localhost:3000');
    expect(normaliseUrl('http://localhost.evil.com')).toBeNull();
    expect(normaliseUrl('http://demolocalhost:3000')).toBeNull();
  });

  it('rejects non-web schemes, which could otherwise reach shell.openExternal', () => {
    expect(normaliseUrl('file:///etc/passwd')).toBeNull();
    expect(normaliseUrl('javascript:alert(1)')).toBeNull();
    expect(normaliseUrl('')).toBeNull();
    expect(normaliseUrl(undefined)).toBeNull();
  });
});

describe('listEnvironments', () => {
  it('offers production and acceptance, and hides local development by default', () => {
    const ids = listEnvironments().map((environment) => environment.id);
    expect(ids).toEqual(['production', 'acceptance']);
  });

  it('adds local development only when asked for', () => {
    const local = listEnvironments({ includeDevelopment: true }).find(
      (environment) => environment.id === 'development'
    );
    expect(local.url).toBe('http://localhost:3000');
  });

  it('adds a custom entry for a configured url', () => {
    const list = listEnvironments({ customUrl: 'https://otms.example.com/' });
    expect(list.find((environment) => environment.id === 'custom')?.url).toBe(
      'https://otms.example.com'
    );
  });

  it('does not duplicate a custom url that is already built in', () => {
    const list = listEnvironments({ customUrl: 'https://portal.dev.otms.transportial.com' });
    expect(
      list.filter((environment) => environment.url === 'https://portal.dev.otms.transportial.com')
    ).toHaveLength(1);
  });
});

describe('resolveEnvironment', () => {
  it('defaults to production for unknown ids', () => {
    expect(resolveEnvironment({ environmentId: 'does-not-exist' }).id).toBe('production');
    expect(resolveEnvironment().url).toBe(BUILT_IN_ENVIRONMENTS[0].url);
  });

  it('resolves acceptance to the dev portal', () => {
    expect(resolveEnvironment({ environmentId: 'acceptance' }).url).toBe(
      'https://portal.dev.otms.transportial.com'
    );
  });

  it('prefers an explicit override over the stored environment', () => {
    const resolved = resolveEnvironment({
      environmentId: 'production',
      override: 'https://staging.otms.transportial.com',
    });

    expect(resolved.url).toBe('https://staging.otms.transportial.com');
  });

  it('resolves the custom environment to its saved url', () => {
    const resolved = resolveEnvironment({
      environmentId: 'custom',
      customUrl: 'https://otms.example.com',
    });

    expect(resolved.url).toBe('https://otms.example.com');
  });

  it('falls back to production when custom is selected without a url', () => {
    expect(resolveEnvironment({ environmentId: 'custom' }).id).toBe('production');
  });
});

describe('allowedOrigins', () => {
  it('covers every built-in portal plus the local dev server', () => {
    const origins = allowedOrigins();
    BUILT_IN_ENVIRONMENTS.forEach((environment) => {
      expect(origins).toContain(new URL(environment.url).origin);
    });
    expect(origins).toContain('http://localhost:3000');
  });

  it('does not carry white-label tenant domains, which reach the shell as custom urls', () => {
    expect(allowedOrigins()).not.toContain('https://app.feelogic.nl');
  });

  it('includes a configured custom origin and nothing else', () => {
    const origins = allowedOrigins({ customUrl: 'https://otms.example.com' });
    expect(origins).toContain('https://otms.example.com');
    expect(origins).not.toContain('https://evil.example.com');
  });
});

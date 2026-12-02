/**
 * Which OTMS deployment the shell points at.
 *
 * This is not cosmetic: the API derives the tenant platform from the
 * `X-Referer` header, which the web app fills with `window.location.hostname`.
 * The URL loaded here therefore *is* the tenant — a wrong host logs the user
 * into the wrong platform, so every URL that reaches a BrowserWindow goes
 * through `normaliseUrl()` and the navigation allow-list built from these
 * origins.
 *
 * Pure module — no Electron imports — so it is unit-testable and safe to
 * require from the preload script.
 */

/**
 * The deployments the shell ships with.  White-label tenant domains are
 * deliberately not listed — `custom` points the shell at one without a release.
 */
const BUILT_IN_ENVIRONMENTS = [
  {
    id: 'production',
    label: 'Production',
    url: 'https://portal.otms.transportial.com',
  },
  {
    id: 'acceptance',
    label: 'Acceptance',
    url: 'https://portal.dev.otms.transportial.com',
  },
];

const DEVELOPMENT_ENVIRONMENT = {
  id: 'development',
  label: 'Local development',
  url: 'http://localhost:3000',
  development: true,
};

const DEFAULT_ENVIRONMENT_ID = 'production';

/**
 * Trailing slashes and casing differences would otherwise produce origins that
 * fail a strict allow-list comparison.
 *
 * @param {string} value
 * @returns {string|null} normalised `https://host[:port][/path]` or null when unusable
 */
function normaliseUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return null;

  const candidate = /^[a-z]+:\/\//i.test(value.trim()) ? value.trim() : `https://${value.trim()}`;

  let parsed;
  try {
    parsed = new URL(candidate);
  } catch (_e) {
    return null;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  // Plain http is only ever legitimate for a developer's local Vite server.
  if (parsed.protocol === 'http:' && !isLoopbackHost(parsed.hostname)) return null;

  const pathname = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.protocol}//${parsed.host}${pathname}`;
}

function isLoopbackHost(hostname) {
  // *.localhost always resolves to loopback (RFC 6761): local tenants such as demo.localhost.
  return hostname === 'localhost' || hostname.endsWith('.localhost') || hostname === '127.0.0.1' || hostname === '[::1]';
}

/**
 * @param {string} url
 * @returns {string|null} the `scheme://host:port` origin, or null when unparseable
 */
function originOf(url) {
  try {
    return new URL(url).origin;
  } catch (_e) {
    return null;
  }
}

/**
 * The environments offered in the switcher.  The development entry only shows
 * up when the shell itself runs unpackaged or the user opted in, so ordinary
 * users never see a localhost option they cannot use.
 *
 * @param {{customUrl?: string, includeDevelopment?: boolean}} [options]
 */
function listEnvironments(options = {}) {
  const environments = [...BUILT_IN_ENVIRONMENTS];

  if (options.includeDevelopment) {
    environments.push(DEVELOPMENT_ENVIRONMENT);
  }

  const customUrl = normaliseUrl(options.customUrl);
  if (customUrl && !environments.some((environment) => environment.url === customUrl)) {
    environments.push({ id: 'custom', label: customUrl, url: customUrl, custom: true });
  }

  return environments;
}

/**
 * Resolves the URL the shell should load, in precedence order:
 *   1. an explicit override (CLI `--url=` / `TRANSPORTIAL_APP_URL`)
 *   2. the saved custom URL, when the selected environment is `custom`
 *   3. the selected built-in environment
 *   4. production
 *
 * @param {{environmentId?: string, customUrl?: string, override?: string, includeDevelopment?: boolean}} settings
 * @returns {{id: string, label: string, url: string}}
 */
function resolveEnvironment(settings = {}) {
  const override = normaliseUrl(settings.override);
  if (override) {
    return { id: 'override', label: override, url: override, custom: true };
  }

  const environments = listEnvironments({
    customUrl: settings.customUrl,
    includeDevelopment: true,
  });

  const selected = environments.find((environment) => environment.id === settings.environmentId);
  if (selected) return selected;

  return BUILT_IN_ENVIRONMENTS.find((environment) => environment.id === DEFAULT_ENVIRONMENT_ID);
}

/**
 * Origins the shell is allowed to keep inside its own windows.  Anything else
 * (a supplier's tracking page, a Stripe receipt, a phishing link in a chat
 * message) is handed to the OS browser instead — see security/navigation.js.
 *
 * @param {{customUrl?: string, override?: string}} [settings]
 * @returns {string[]}
 */
function allowedOrigins(settings = {}) {
  const urls = [
    ...BUILT_IN_ENVIRONMENTS.map((environment) => environment.url),
    DEVELOPMENT_ENVIRONMENT.url,
    normaliseUrl(settings.customUrl),
    normaliseUrl(settings.override),
  ];

  return [...new Set(urls.filter(Boolean).map(originOf).filter(Boolean))];
}

module.exports = {
  BUILT_IN_ENVIRONMENTS,
  DEVELOPMENT_ENVIRONMENT,
  DEFAULT_ENVIRONMENT_ID,
  normaliseUrl,
  originOf,
  isLoopbackHost,
  listEnvironments,
  resolveEnvironment,
  allowedOrigins,
};

/**
 * `transportial://` deep links.
 *
 * Lets a trip link in an e-mail, a Slack message or an alert notification open
 * straight on the right screen in the app instead of a browser tab that then
 * asks the user to log in again.
 *
 * Accepted shapes:
 *   transportial://trips/123                        -> /trips/123
 *   transportial://open?path=/trips/123             -> /trips/123
 *   transportial://open?url=https://portal…/trips/1 -> /trips/1  (origin checked)
 *   https://portal.otms.transportial.com/trips/123  -> /trips/123 (origin checked)
 *
 * Pure module.  The returned path is always an in-app path: a link can never
 * steer the shell onto another origin, because the caller only ever appends it
 * to the configured environment URL.
 */

const PROTOCOL = 'transportial';

/**
 * Rejects anything that is not a plain in-app path.  `//evil.com` is a
 * protocol-relative URL that would resolve off-origin once appended to a base,
 * and a backslash is treated as a separator by some URL parsers.
 *
 * @param {string} value
 * @returns {string|null}
 */
function sanitisePath(value) {
  if (typeof value !== 'string') return null;

  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.includes('\\')) return null;

  const withLeadingSlash = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  if (withLeadingSlash.startsWith('//')) return null;

  return withLeadingSlash;
}

function pathFromUrl(value, allowedOrigins) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch (_e) {
    return null;
  }

  if (Array.isArray(allowedOrigins) && !allowedOrigins.includes(parsed.origin)) return null;

  return sanitisePath(`${parsed.pathname}${parsed.search}${parsed.hash}`);
}

/**
 * @param {string} link the raw URL handed over by the OS
 * @param {string[]} [allowedOrigins] origins accepted for https links
 * @returns {{path: string}|null}
 */
function parseDeepLink(link, allowedOrigins) {
  if (typeof link !== 'string' || !link.trim()) return null;

  if (/^https?:\/\//i.test(link)) {
    const path = pathFromUrl(link, allowedOrigins);
    return path ? { path } : null;
  }

  if (!link.toLowerCase().startsWith(`${PROTOCOL}://`)) return null;

  let parsed;
  try {
    parsed = new URL(link);
  } catch (_e) {
    return null;
  }

  // `transportial://open?path=…` — the host is the verb, the payload is a param.
  if (parsed.hostname === 'open' || parsed.hostname === '') {
    const urlParameter = parsed.searchParams.get('url');
    if (urlParameter) {
      const path = pathFromUrl(urlParameter, allowedOrigins);
      return path ? { path } : null;
    }

    const path = sanitisePath(parsed.searchParams.get('path'));
    return path ? { path } : null;
  }

  // `transportial://trips/123` — the host is the first path segment.
  const combined = `/${parsed.hostname}${parsed.pathname}${parsed.search}${parsed.hash}`;
  const path = sanitisePath(combined);
  return path ? { path } : null;
}

/**
 * Windows and Linux deliver deep links as an extra argv entry on the second
 * launch rather than through `open-url`, mixed in with Chromium switches.
 *
 * @param {string[]} argv
 * @param {string[]} [allowedOrigins]
 * @returns {{path: string}|null}
 */
function parseDeepLinkFromArgv(argv, allowedOrigins) {
  if (!Array.isArray(argv)) return null;

  const candidate = argv.find(
    (argument) => typeof argument === 'string' && argument.toLowerCase().startsWith(`${PROTOCOL}://`)
  );

  return candidate ? parseDeepLink(candidate, allowedOrigins) : null;
}

/**
 * @param {string} baseUrl environment URL, e.g. https://portal.otms.transportial.com
 * @param {string} path in-app path, already sanitised
 */
function toAbsoluteUrl(baseUrl, path) {
  const safePath = sanitisePath(path) || '/';
  return `${String(baseUrl).replace(/\/+$/, '')}${safePath}`;
}

module.exports = { PROTOCOL, sanitisePath, parseDeepLink, parseDeepLinkFromArgv, toAbsoluteUrl };

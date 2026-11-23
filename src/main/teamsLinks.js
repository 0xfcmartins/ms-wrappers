// Link policy for the Teams wrapper (teams-ew only; Outlook keeps its own
// handler in main.js).
//
// Only Teams itself and the Microsoft sign-in hosts stay inside the app.
// Everything else on http(s) opens in the system browser. Hosts are matched
// exactly or as a subdomain, never as a substring of the whole URL (a query
// string mentioning a Teams host must not pull an external page in-app).

const INTERNAL_HOSTS = [
  'teams.cloud.microsoft',
  'teams.microsoft.com',
  'teams.live.com',
  'login.microsoftonline.com',
  'login.microsoft.com',
  'login.live.com',
];

function parse(url) {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

function isHttp(parsed) {
  return parsed !== null && (parsed.protocol === 'https:' || parsed.protocol === 'http:');
}

function isInternalUrl(url) {
  const parsed = parse(url);
  if (!isHttp(parsed) || parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.toLowerCase();
  return INTERNAL_HOSTS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}

function isBlankUrl(url) {
  return url === '' || url === 'about:blank' || String(url).startsWith('about:blank#') ||
    String(url).startsWith('about:blank?');
}

function isExternalUrl(url) {
  return isHttp(parse(url)) && !isInternalUrl(url);
}

/**
 * Decide what to do with a window.open() / target=_blank request.
 * @param {string} url
 * @returns {'popup'|'internal'|'external'|'deny'}
 *   popup    - about:blank window Teams renders into itself (chat / meeting pop-out);
 *              watch its first navigation, Teams also uses this to open plain links
 *   internal - Teams or sign-in page, open in-app
 *   external - hand to the system browser
 *   deny     - anything else (file:, javascript:, custom schemes)
 */
function classifyWindowOpen(url) {
  if (isBlankUrl(url)) return 'popup';
  if (isInternalUrl(url)) return 'internal';
  if (isExternalUrl(url)) return 'external';
  return 'deny';
}

module.exports = {INTERNAL_HOSTS, isInternalUrl, isExternalUrl, isBlankUrl, classifyWindowOpen};

// Viewer links are bearer capabilities, even when they look like ordinary
// prose. Agent read routes must not hand another session a reveal/submit link.
// Match by route rather than hostname: other sessions may use other viewers.
export const HIDDEN_VIEWER_LINK = '[private viewer link hidden]';

function privateRoute(url) {
  let pathname;
  try { pathname = new URL(url, 'https://viewer.example.com').pathname; }
  catch { return false; }
  for (let i = 0; i < 4; i++) {
    let decoded;
    try { decoded = decodeURIComponent(pathname); } catch { break; }
    if (decoded === pathname) break;
    pathname = decoded;
  }
  return /(?:^|\/)(?:l(?:\/|$)|secret(?:\/|$)|sensitive(?:-download)?(?:\/|$))/i.test(pathname);
}

export function redactViewerLinks(text) {
  // JSON is decoded before this function runs; Markdown, HTML, quoted URLs
  // and scheme-relative links are all ordinary strings at this boundary.
  return text.replace(/(?:https?:\/\/|\/\/)[^\s<>"'`]+|\/(?:l\/|secret\b|sensitive\b)[^\s<>"'`]*/gi,
    url => privateRoute(url) ? HIDDEN_VIEWER_LINK : url);
}

export function redactViewerLinkFields(value) {
  if (typeof value === 'string') return redactViewerLinks(value);
  if (Array.isArray(value)) return value.map(redactViewerLinkFields);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) =>
      [redactViewerLinks(key), redactViewerLinkFields(item)]));
  }
  return value;
}

// Reject non-JSON instead of forwarding an unchecked HTML/error body. Preserve
// unchanged JSON byte-for-byte for the framing layer and existing clients.
export function redactViewerLinksInJson(raw) {
  const parsed = JSON.parse(raw);
  const safe = redactViewerLinkFields(parsed);
  return JSON.stringify(parsed) === JSON.stringify(safe) ? raw : JSON.stringify(safe);
}

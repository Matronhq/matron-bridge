// Only these labels commonly introduce prose rather than a credential.
const AMBIGUOUS = /^(?:session|auth|cookie)$/i;
// Marker labels are output metadata; a surrounding secret assignment still
// masks the entire value, including any marker-shaped input it contains.
const ASSIGNMENT = /(?<![A-Za-z0-9_.-])(?!(?<=\[REDACTED:)[A-Za-z_][A-Za-z0-9_.-]*:[a-f0-9]{8}\])(["']?)([A-Za-z_][A-Za-z0-9_.-]*)\1([^\S\r\n]*[:=][^\S\r\n]*)/gm;
const BARE_VALUE = /[^\r\n,;}\0]*/y;
const LINE_END = /[\r\n\0]|$/g;
const URL_SCHEME = /(?<![a-z0-9+.-])[a-z][a-z0-9+.-]*:\/\//gi;
const URL_AUTHORITY_END = /[/?#\s"'<>]|$/g;
const URL_TOKEN_END = /\s|$/g;
const CLOCK = String.raw`\d{1,2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?(?:Z|[+-]\d{2}:?\d{2}|am|pm)?`;
const TIME = new RegExp(`^(?:\\d{4}[-/]\\d{1,2}[-/]\\d{1,2}T)?${CLOCK}(?:[-–—/]${CLOCK})?$`, 'i');
const STATUS = /^(?:\d{1,6}|\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]\d{2,4}|#?\d+(?:\.\d+)?(?:%|[-–—]#?\d+(?:\.\d+)?%?)|v?\d+\.\d+(?:\.\d+){0,3}(?:-[\w.-]+)?(?:\+[\w.-]+)?)$/i;
const FILE_EXTENSION = /\.(?:[cm]?[jt]sx?|py|rb|php|go|rs|java|kt|swift|c|cc|cpp|h|hpp|cs|sh|bash|zsh|ps1|sql|css|scss|html?|vue|svelte|md|txt|log|jsonl?|ya?ml|toml|xml|ini|conf|env|csv|pdf|png|jpe?g|svg|zip|gz)$/i;

export function roomCredentialValue(value) {
  const start = value.trimStart().replace(/^["']/, '');
  if (/^(?:Bearer|Basic)\s+\S/i.test(start)) return true;
  // Bounded lookahead keeps repeated ordinary labels linear to scan.
  const token = /^[^\s,;}\0]{0,128}/.exec(start)[0].replace(/["'.!?)\]\x60]+$/, '');
  if (token.length < 8 || TIME.test(token) || STATUS.test(token) || FILE_EXTENSION.test(token)) return false;
  if (/^[a-z0-9]{20,}$/i.test(token)) return true;
  if (/^[a-z]+(?:_[a-z]+)+$/.test(token)) return false;
  if (/^(?:\.{0,2}|~)\/|\\/.test(token)) return false;
  if (token.includes('/') && !/[+=]/.test(token) && /^[a-z0-9_./-]+$/.test(token)) return false;
  return /\d|[a-z][A-Z]|[A-Z]{2}[a-z]/.test(token)
    || (token.length >= 16 && /[_.+/=-]/.test(token));
}

export function shouldRedactRoomKey(key, value, isSecretKey) {
  return isSecretKey(key) && (!AMBIGUOUS.test(key) || roomCredentialValue(value));
}

export function redactRoomUserInfo(text, secretMarker) {
  let output = '';
  let through = 0;
  let tokenEnd = 0;
  let tokenLastAt = -1;
  URL_SCHEME.lastIndex = 0;
  for (let match = URL_SCHEME.exec(text); match; match = URL_SCHEME.exec(text)) {
    const scheme = match[0];
    const start = URL_SCHEME.lastIndex;
    if (start >= tokenEnd) {
      URL_TOKEN_END.lastIndex = start;
      tokenEnd = URL_TOKEN_END.exec(text).index;
      // Cache this for nested URLs in one token so rescanning stays linear.
      const at = text.slice(start, tokenEnd).lastIndexOf('@');
      tokenLastAt = at < 0 ? -1 : start + at;
    }
    URL_AUTHORITY_END.lastIndex = start;
    const authorityEnd = URL_AUTHORITY_END.exec(text).index;
    const authority = text.slice(start, authorityEnd);
    let end;
    try {
      // A host:port followed by an email in its path has no credentials.
      new URL(`${scheme}${authority}`);
      const at = authority.lastIndexOf('@');
      if (at < 0) continue;
      // Even a valid authority can be a prefix of a raw password containing
      // @ and /, ? or #. Once userinfo is present, mask through the token's
      // last @ rather than expose the rest of that password as a path/query.
      end = tokenLastAt;
    } catch {
      // Raw connection strings can contain unescaped password punctuation.
      // A user: prefix with an invalid authority is checked through the last
      // @ in its token. Properly formed host:port URLs take the branch above.
      if (!/^[^/?#@\s:]*:/.test(authority) || tokenLastAt < start) continue;
      end = tokenLastAt;
    }
    output += text.slice(through, start) + `[REDACTED:secret-key:${secretMarker(text.slice(start, end))}]`;
    through = end;
    // Only consume the checked userinfo. A later URL in a path/query still
    // needs its own check, even when both URLs are in one whitespace token.
    URL_SCHEME.lastIndex = end + 1;
  }
  return output + text.slice(through);
}

// Scan just the key first, so allowing prose after one label never skips a
// later strict assignment such as "session: done; token: word". Other strict
// keys keep the normal bare-value boundaries. Passwords may contain those
// punctuation characters, so an unquoted password runs to the line end.
// Quoted JSON fields retain their quotes.
export function redactRoomBareValues(text, isSecretKey, secretMarker, quotedMarkers) {
  let output = '';
  let through = 0;
  ASSIGNMENT.lastIndex = 0;
  for (let pair = ASSIGNMENT.exec(text); pair; pair = ASSIGNMENT.exec(text)) {
    const key = pair[2];
    const start = ASSIGNMENT.lastIndex;
    if (!isSecretKey(key)) continue;
    if (AMBIGUOUS.test(key) && !roomCredentialValue(text.slice(start, start + 256))) continue;
    let end;
    if (key.split(/[_.-]+/).some((part) => /^(?:password|passwd)$/i.test(part)) && !/^["'|>]/.test(text.slice(start, start + 1))) {
      LINE_END.lastIndex = start;
      end = LINE_END.exec(text).index;
    } else {
      BARE_VALUE.lastIndex = start;
      BARE_VALUE.exec(text);
      end = BARE_VALUE.lastIndex;
    }
    const bare = text.slice(start, end);
    if (quotedMarkers.has(bare.trimEnd())) { ASSIGNMENT.lastIndex = end; continue; }
    output += text.slice(through, start) +
      `[REDACTED:secret-key:${secretMarker(bare)}]`;
    through = end;
    ASSIGNMENT.lastIndex = end;
  }
  return output + text.slice(through);
}

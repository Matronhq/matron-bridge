import { containsKnownSecret } from './known-secret-redaction.js';
import { KEY_NAME, credentialShapedKey, camelCaseKey } from './secret-key-names.js';

// Only these labels commonly introduce prose rather than a credential.
const AMBIGUOUS = /^(?:session|auth|cookie)$/i;
// Formatting can appear after list, quote or table markers too.
const formattingRow = row => (row.length >= 7 && row.startsWith('<!--')
  && (row.endsWith('-->') || (row.length >= 8 && row.endsWith('--!>'))))
  || /^(?:`{3,}[^`]*|~{3,}[^~]*|#.*|\/\/.*|--(?:\s.*)?|;.*|\/\*.*\*\/|\\|[^\p{L}\p{N}]+|(?:<\/?[A-Za-z][^>]*>)+|.*:)$/u.test(row);
// Marker labels are output metadata; a surrounding secret assignment still
// masks the entire value, including any marker-shaped input it contains.
// Serialized text escapes the quotes around a name: \"password\": \"x\"
const ESCAPED_QUOTE = String.raw`\\{0,31}["']`;
const ASSIGNMENT = new RegExp(String.raw`(?<![A-Za-z0-9_.-])(?!(?<=\[REDACTED:)[A-Za-z_][A-Za-z0-9_.-]*:[a-f0-9]{8}\])(${ESCAPED_QUOTE}|)(${KEY_NAME})(?::(?=${ESCAPED_QUOTE}))?\1([^\S\r\n]*[:=][^\S\r\n]*)`, 'gm');
const ROW_KEY = new RegExp(KEY_NAME, 'g');
// Markdown can close a label's emphasis before its separator: **Password**: x
// The name inside can have its own quotes: **"password"**: x
const EMPHASIZED_NAME = new RegExp(String.raw`(?<![A-Za-z0-9_.-])(${KEY_NAME})(?:${ESCAPED_QUOTE}[*_\x60]{1,5}|[*\x60]{1,5})[^\S\r\n]*[:=][^\S\r\n]*`, 'g');
// What can stand between a label and its value on a later line: an empty line,
// the opening of a code block, and the marker of a list item or a quoted line.
const NEXT_LINE = String.raw`(?:\r\n|\r|\n|\\+r\\+n|\\+[rn])[^\S\r\n]*`;
const ROWS_ABOVE_VALUE = new RegExp(String.raw`^(?:${NEXT_LINE}){1,2}(?:(?:\x60{3,}|~{3,})[\w+-]{0,20}[^\S\r\n]*(?:${NEXT_LINE}){1,2})?(?:(?:[-*+>\u2022]|\d{1,2}[.)])[^\S\r\n]+){0,3}`);
const JOINED_LINE = new RegExp(`^${NEXT_LINE}`);
// Whatever opens a value: a quote, and the scheme in front of a credential
// such as `Bearer x`. The end of a label's emphasis comes first, but only
// when it directly follows the separator: **Password:** x
const OPENING = String.raw`[^\S\r\n]*(\\*["']|[*_\x60]+)?[^\S\r\n]*((?:basic|bearer|token)[ \t]+(?=\S))?`;
const VALUE_OPENING = new RegExp(`^${OPENING}`, 'i');
const LABELED_OPENING = new RegExp(String.raw`^(?:[*_\x60]+(?=[^\S\r\n]|$))?${OPENING}`, 'i');
const SESSION_USAGE = /^\s*(?:\d{1,3}(?:\.\d+)?%|\d{1,6}(?:\.\d+)?[km]?\/\d{1,6}(?:\.\d+)?[km]?)(?=$|[\s,;.)])/i;
const AUTHORIZATION = /^(?:proxy-)?authorization$/i;
const SCHEME_FIELD = /^[A-Za-z][\w-]*[ \t]+[A-Za-z][\w-]*[ \t]*=[ \t]*\S/;
// On a line of its own, that form is also a line of code: const total = 1
const SCHEME_FIELD_BELOW = /^[A-Z][\w-]*[ \t]+[A-Za-z][\w-]*=\S/;
const KNOWN_SCHEME_FIELD = /^(?:digest|hawk|hmac(?:-sha\d+)?|mac|mutual|negotiate|ntlm|oauth|scram-sha-\d+|signature|aws4-hmac-sha256)[ \t]+[a-z][\w-]*[ \t]*=[ \t]*\S/i;
// response.data.token, $this->secret, Scope::TYPE and createToken(...) name a
// value without containing it. Digits are left to the credential checks.
const CODE_WORD = String.raw`^[!&*([{<:]*\$?\{?[A-Za-z_]+`;
const CODE_CHAIN = new RegExp(String.raw`${CODE_WORD}(?:(?:(?:\?\.|\.|->|::)\$?[A-Za-z_]+)+(?![A-Za-z0-9+/=_-])|(?:(?:\?\.|\.|->|::)\$?[A-Za-z_]+)*(?:<[A-Za-z_][\w.\[\]|<>]{0,80}>)?[([]|<[A-Za-z_]+$)`);
const CODE_NAME = new RegExp(String.raw`${CODE_WORD}(?=$|[;,)\]}>?|!])`);
const BARE_VALUE = /[^\r\n,;}\0]*/y;
const LINE_END = /[\r\n\0]|$/g;
const WORD_END = /[\s\0]|$/g;
const URL_SCHEME = /(?<![a-z0-9+.-])[a-z][a-z0-9+.-]*:\/\//gi;
const URL_AUTHORITY_END = /[/?#\s"'<>]|$/g;
const URL_FULL_AUTHORITY_END = /[/?#\s]|$/g;
const URL_TOKEN_END = /\s|$/g;
// In '...?accessToken=' . value the quote closes the address.
const CLOSING_QUOTE = /^\\*["'`](?=$|[\s;,.+)\]}]|\\+[nrt])/;
const QUERY_VALUE_END = /[&#\s"'<>`\0]|$/g;
// Inside JSON, a run of this many backslashes is one backslash of the value.
// Any other run escapes what follows it, such as a quote or a line break.
const queryFieldEnd = run => new RegExp(String.raw`[&#\s"'<>\x60\0]|(?<!\\)(?=\\)(?!(?:\\{${run}})+(?!\\))|$`, 'g');
const CLOCK = String.raw`\d{1,2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?(?:Z|[+-]\d{2}:?\d{2}|am|pm)?`;
const TIME = new RegExp(`^(?:\\d{4}[-/]\\d{1,2}[-/]\\d{1,2}T)?${CLOCK}(?:[-–—/]${CLOCK})?$`, 'i');
const STATUS = /^(?:\d{1,6}|\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]\d{2,4}|#?\d+(?:\.\d+)?(?:%|[-–—]#?\d+(?:\.\d+)?%?)|v?\d+\.\d+(?:\.\d+){0,3}(?:-[\w.-]+)?(?:\+[\w.-]+)?)$/i;
const FILE_EXTENSION = /\.(?:[cm]?[jt]sx?|py|rb|php|go|rs|java|kt|swift|c|cc|cpp|h|hpp|cs|sh|bash|zsh|ps1|sql|css|scss|html?|vue|svelte|md|txt|log|jsonl?|ya?ml|toml|xml|ini|conf|env|csv|pdf|png|jpe?g|svg|zip|gz)$/i;
const QUOTED_CONTROL_ESCAPES = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' };
const COOKIE_ATTRIBUTE = /^(?:SameSite=(?:Lax|Strict|None)|Secure|HttpOnly|Partitioned)$/i;
const REGION = /^(?:us|eu|ap|sa|ca|cn|me|af|il|mx)-(?:gov-)?(?:east|west|north|south|central|northeast|southeast|northwest|southwest)-\d{1,2}$/i;
const ordinaryPathWord = value => value.length < 20 && /^(?:[a-z]+|[A-Z][a-z]+(?:[A-Z][a-z]+){0,2})$/.test(value);
const ordinaryComponent = value => TIME.test(value) || STATUS.test(value) || /^v\d+$/i.test(value) || COOKIE_ATTRIBUTE.test(value) || REGION.test(value);

function credentialCandidate(start, quoted) {
  if (containsKnownSecret(start.slice(0, 256))) return true;
  if (/^(?:Bearer|Basic)\s+\S/i.test(start)) return true;
  // Bounded lookahead keeps repeated ordinary labels linear to scan.
  const token = (quoted ? start.slice(0, 128).trimEnd() : /^[^\s,;}\0]{0,128}/.exec(start)[0]).replace(/["'.!?)\]\x60]+$/, '');
  if (quoted && /\s/.test(token)) return false;
  const components = token.split(/[,;]/);
  if (components.length > 1 && components.every(part => ordinaryComponent(part) || /^[a-z]{1,19}$/.test(part))) return false;
  // A domain-qualified login carries a password even when that password is
  // all letters or has a filename-like suffix.
  if (/^[^\\:\s]+\\+[^\\:\s]+:\S/.test(token)) return true;
  if (/^(?:[a-z]:\\|\\\\|\.{1,2}\\)/i.test(token) || /\\[\s\S]*\\/.test(token)) return false;
  if (/^(?:\.{1,2}|~)\//.test(token) && FILE_EXTENSION.test(token)) return false;
  if (FILE_EXTENSION.test(token)) {
    const stem = token.replace(FILE_EXTENSION, '');
    // A suffix does not turn a credential into a file. Keep ordinary short
    // filenames, while protecting random-looking stems and appended filenames.
    return containsKnownSecret(stem) || (/\d/.test(stem) && /[a-z]/.test(stem) && /[A-Z]/.test(stem))
      || /^[a-z0-9]{20,}$/i.test(stem);
  }
  if (token.length < 8 || ordinaryComponent(token)) return false;
  if (/^[a-z0-9]{20,}$/i.test(token)) return true;
  if (/^[a-z]+(?:_[a-z]+)+$/.test(token)) return false;
  if (/^(?:\.{0,2}|~)\//.test(token)) return false;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(token)) return false;
  // One backslash can separate a domain from a login. Exempt recognizable
  // Windows path prefixes and multi-component paths, not every backslash.
  if (token.includes('/') && !/[+=]/.test(token) && /^[a-z0-9_./-]+$/.test(token)) return false;
  return /\d|[a-z][A-Z]|[A-Z]{2}[a-z]/.test(token)
    || (token.length >= 16 && /[_.+/=-]/.test(token));
}

export function roomCredentialValue(value, quoted = false) {
  const start = value.trimStart().replace(/^["']/, '').trimStart();
  const unformatted = start.replace(/^[*_`]+/, '').trimStart().replace(/^["']/, '').trimStart();
  // Formatting and complete quoted-value checks only add protection; keep
  // the original candidate too so a formatting-like credential cannot escape.
  const candidates = text => {
    if (credentialCandidate(text, false) || (quoted && credentialCandidate(text, true))) return true;
    // File suffixes and encoded whitespace must not hide an earlier component
    // of a complete value. Explicit Windows path prefixes remain ordinary paths.
    if (/^(?:[a-z]:\\|\\\\|\.{1,2}\\)/i.test(text)) return false;
    const complete = quoted ? text.slice(0, 256) : /^[^\s\0]{0,256}/.exec(text)[0];
    if (/[,;]/.test(complete) && complete.split(/[,;]/).some(part => {
      const value = part.trim();
      const first = /^[^\s]*/.exec(value)[0];
      return credentialCandidate(value, /\s/.test(value))
        || (!ordinaryPathWord(first) && credentialCandidate(first, false));
    })) return true;
    if (quoted && /\s/.test(complete) && !/\d|[A-Za-z0-9]{20}/.test(complete)) return false;
    if (!/[,;\p{Cc}]|\\(?:[nrtbf]|u(?:000[019abd]|0020))/iu.test(complete) && !(quoted && /\s/.test(complete))) return false;
    const parts = complete.replace(/\\(?:[nrtbf]|u(?:000[019abd]|0020))/gi, ' ').split(/[\s,;\p{Cc}]+/u);
    const prose = /\s/.test(complete);
    if (parts.some(part => credentialCandidate(part, false) && (!prose || /\d/.test(part) || part.length >= 20))) return true;
    // A short first piece can introduce a split credential. Times, versions
    // and ordinary words do not make a whole sentence a credential.
    const first = parts.find(Boolean) ?? '';
    return prose && /[a-z]/i.test(first) && /\d/.test(first) && !ordinaryComponent(first)
      && credentialCandidate(parts.join(''), true);
  };
  return candidates(start) || (unformatted !== start && candidates(unformatted));
}

function roomKey(key) {
  return key.replace(/^_+(?=(?:auth|session|cookie)$)/i, '');
}

export function shouldRedactRoomKey(key, value, isSecretKey, quoted = false) {
  key = roomKey(key);
  if (/^cookie$/i.test(key) && /^[\w.!#$%&*+^|~-]+\s*=/.test(value)
      && !value.split(/[;,]/).every(part => COOKIE_ATTRIBUTE.test(part.trim()))) return true;
  return isSecretKey(key) && (!(AMBIGUOUS.test(key) || credentialShapedKey(key)) || roomCredentialValue(value, quoted));
}

// A long unbroken word may be an all-letter credential.
const possibleSecretText = value => /[A-Za-z0-9]{12}/.test(value) || roomCredentialValue(value, true);

// A usage line reports how full a session is. Anything that could be a
// credential after the amount keeps the whole value protected.
export function sessionUsageValue(key, value) {
  if (!/^session$/i.test(key) || value.length > 256) return false;
  const amount = SESSION_USAGE.exec(value)?.[0];
  return amount !== undefined && !possibleSecretText(value.slice(amount.length));
}

const mixedWord = value => /[a-z]/i.test(value) && /\d/.test(value) && !ordinaryComponent(value);

// A heading such as "Where the token is read:" introduces files, addresses and
// further labels as readily as it introduces a token.
const LABEL_ONLY = /^[A-Za-z_][\w.-]*[:=]$/;
// The = that ends NAME= can also be the padding of a base64 value, so the rest
// has to read as a name: STORED_VALUE, stored_value2 or storedValueId.
const NAME_WORDS = /^(?:[A-Z]?[a-z]+(?:[A-Z][a-z]+)*[A-Z]{0,3}|[A-Z]{1,19})$/;
function readsAsName(name) {
  if (name.length > 64) return false;
  if (name.includes('_') && /^[A-Z0-9_]+$/.test(name)) return true;
  const parts = name.split(/[_.-]/);
  return parts.every(part => {
    const words = parts.length > 1 ? part.replace(/\d{1,2}$/, '') : part;
    return words === '' || (NAME_WORDS.test(words) && words.length >= 3 * (words.match(/[A-Z][a-z]+/g)?.length ?? 0));
  });
}
// A word of an address is lower case, Capitalised or all capitals. Other mixed
// case is more likely to be a credential with dots in it. So is a single word
// with a port: db01:5432 reads like user:password.
const HOST_WORD = String.raw`(?:[A-Z]?[a-z0-9-]{1,30}|[A-Z0-9-]{1,30})`;
const TOP_LEVEL = String.raw`(?:[A-Z]?[a-z]{2,12}|[A-Z]{2,12})`;
const ADDRESS = new RegExp(String.raw`^(?:[A-Za-z][A-Za-z0-9+.-]*:\/\/.*`
  + String.raw`|(?:\d{1,3}(?:\.\d{1,3}){3}|localhost)(?::\d{1,5})?`
  + String.raw`|(?:${HOST_WORD}\.){1,4}${TOP_LEVEL}:\d{1,5}|(?:${HOST_WORD}\.){2,4}${TOP_LEVEL}`
  + String.raw`|(?:[A-Z]?[a-z0-9_]{1,40}(?:[.+-][A-Z]?[a-z0-9_]{1,40}){0,4}|[A-Z0-9._+-]{1,40})@(?:${HOST_WORD}\.){1,4}${TOP_LEVEL})$`, 's');
// Brackets around a value and the punctuation of its sentence are not part of it.
const withoutPunctuation = value => (value.length > 256 ? value : value.replace(/^[(<[]+/, '').replace(/[.,;:!?)>\]]+$/, ''));
function ordinaryBelowLabel(value) {
  if (LABEL_ONLY.test(value)) return value.endsWith(':') || readsAsName(value.slice(0, -1));
  const bare = withoutPunctuation(value);
  return (ADDRESS.test(bare) && !containsKnownSecret(bare)) || ordinaryCliReference(bare);
}

// Whether a value qualifies by itself: for names that do not settle it, and
// for any name when the value is below the label instead of next to it.
function decidedCredential(key, value, { quoted, alone, delimiter = '', scheme, below = false }) {
  if (below && !scheme && ordinaryBelowLabel(value)) return false;
  if (quoted && camelCaseKey(key) && /["']$/.test(delimiter)) return value !== '';
  // Documentation puts types and references in backticks too, so only a long
  // word there, or alone after a scheme, is a credential without a digit.
  if ((scheme ? alone : camelCaseKey(key) && delimiter.includes('`'))
      && /[A-Za-z0-9]{12}/.test(value) && !/\S\s+\S|^\s*[${<]/.test(value) && !CODE_CHAIN.test(value)) return true;
  if ((!quoted || delimiter.includes('`')) && (CODE_CHAIN.test(value) || ((below || camelCaseKey(key)) && CODE_NAME.test(value)))) return false;
  return roomCredentialValue(value, quoted)
    || (alone && !credentialShapedKey(key) && !(below && AMBIGUOUS.test(key)) && value.length >= 6 && !/\s/.test(value) && mixedWord(value));
}

export function ordinaryCliReference(value) {
  const token = value.trim();
  return (FILE_EXTENSION.test(token) || /^(?:[a-z]:\\|\\\\|\.{1,2}\\|\.{0,2}\/|~\/)/i.test(token)
    || (token.split(/[,;]/).length > 1 && token.split(/[,;]/).every(part => ordinaryComponent(part) || /^[a-z]{1,19}$/.test(part))))
    && !roomCredentialValue(token, true);
}

function quoteLevel(delimiter) {
  let slashes = delimiter.length - 1;
  let level = 0;
  while (slashes % 2 === 1) { level++; slashes = Math.floor(slashes / 2); }
  return level;
}

function quotedClassificationValue(value, encodingLevel = 0) {
  let decoded = value.slice(0, 256);
  // The quote's encoding level tells us how many layers protect its content.
  // Interpret quoting and control escapes for classification only. Escaped
  // path separators remain backslashes; ranges still address the original.
  for (let level = encodingLevel; level > 0; level--) {
    decoded = decoded.replace(/\\(u[0-9a-fA-F]{4}|[\\/"'nrtbf])/g, (_match, escaped) => (
      escaped[0] === 'u' ? String.fromCharCode(Number.parseInt(escaped.slice(1), 16)) : QUOTED_CONTROL_ESCAPES[escaped] ?? escaped
    ));
  }
  // Quoted source values can escape a literal slash even outside JSON.
  // Decode that quoting without interpreting control-looking characters in
  // genuine paths such as C:\temp99 or changing a UNC prefix.
  const relativePath = FILE_EXTENSION.test(decoded) && /\\[\s\S]*\\/.test(decoded)
    && decoded.split(/\\+/).slice(0, -1).every(ordinaryPathWord);
  if (!/^(?:[a-z]:\\|\\\\|\.{1,2}\\)/i.test(decoded) && !relativePath) {
    decoded = decoded.replace(/\\([\\/"'])/g, '$1');
  }
  // Serialized objects can add more string layers than the surrounding
  // delimiter reveals. A slash run immediately before a quote is ambiguous
  // syntax, so do not let it exempt a credential as a path. Other path
  // separators remain intact.
  return decoded.replace(/\\+(?=["'])/g, '');
}

function bareClassificationValue(value, encodingLevel = 0) {
  // Actual source whitespace ends a bare token; encoded whitespace belongs
  // to it. Decode that token without pulling later prose into classification.
  const token = /^[^\s,;}\0]{0,256}/.exec(value)[0];
  const decoded = quotedClassificationValue(token, encodingLevel);
  return decoded === token ? value : decoded;
}

// Read each name once, then inspect its delimiter. Searching for a complete
// assignment at every suffix makes long unassigned words quadratic.
function decodedRowAssignments(content) {
  const labelKeys = [];
  let trailingKey;
  for (const name of content.matchAll(ROW_KEY)) {
    let end = name.index + name[0].length;
    const quote = content[name.index - 1];
    if ((quote === '"' || quote === "'") && content[end] === quote) end++;
    while (end < content.length && /[^\S\r\n]/.test(content[end])) end++;
    if (content[end] !== ':' && content[end] !== '=') continue;
    labelKeys.push(name[0]);
    if (end + 1 === content.length) trailingKey = name[0];
  }
  return { labelKeys, trailingKey };
}

function verifiedJsonStringFields(text) {
  const fields = [];
  const pending = [{ source: text, offsets: null, fields, depth: 0 }];
  // Repeatedly serialized strings can otherwise multiply parsing work by
  // their nesting depth. Exhausting this linear budget fails the send closed.
  let remaining = text.length * 8;
  while (pending.length) {
    const frame = pending.pop();
    if (!/^\s*[[{"]/.test(frame.source)) continue;
    remaining -= frame.source.length;
    if (remaining < 0) throw new Error('Nested JSON exceeds the secret-checking work limit');
    try { JSON.parse(frame.source); } catch { continue; }
    const original = (index) => frame.offsets ? frame.offsets[index] : index;
    for (const match of frame.source.matchAll(/"(?:\\[\s\S]|[^"\\])*"/g)) {
      const after = match.index + match[0].length;
      const field = { start: original(match.index), end: original(after), contentEnd: original(after - 1), depth: frame.depth, children: [], lines: [], credentialLines: [], contentLines: [] };
      frame.fields.push(field);
      const decoded = JSON.parse(match[0]);
      // Map each decoded code unit back to its original source boundary.
      // Replacements always address the original, including escaped quotes.
      const offsets = new Uint32Array(decoded.length + 1);
      let through = match.index + 1;
      for (let index = 0; index < decoded.length; index++) {
        offsets[index] = original(through);
        const newline = /[\r\n]/.test(decoded[index]);
        if (newline) field.lines.push(original(through));
        through += frame.source[through] === '\\' ? (frame.source[through + 1] === 'u' ? 6 : 2) : 1;
      }
      offsets[decoded.length] = original(after - 1);
      // Index continuation credentials once per verified field. Repeated
      // assignments can then protect distant lines without rescanning the
      // field's suffix or treating an encoded newline as a value boundary.
      if (field.lines.length) {
        let previousEnd = -2;
        let previousContent = false;
        for (const line of decoded.matchAll(/[^\r\n\0]+/g)) {
          const content = line[0].trim();
          const value = content.replace(/^(?:(?:[-*+\u2022\u00b7\u2013\u2014]|\d+[.)]|[A-Za-z][.)]|\(\d+\)|\[[ xX]\])[ \t]+|>+[ \t]*|\|[ \t]*)+/, '').replace(/\|$/, '').trimEnd();
          let slashes = 0;
          while (slashes < line[0].length && line[0][line[0].length - 1 - slashes] === '\\') slashes++;
          const adjacent = previousContent && (line.index === previousEnd + 1 || (line.index === previousEnd + 2 && decoded[previousEnd] === '\r'));
          previousEnd = line.index + line[0].length;
          previousContent = !!content;
          if (content) field.contentLines.push({
            start: offsets[line.index + line[0].search(/\S/)],
            end: offsets[line.index + line[0].trimEnd().length],
            formatting: !value || formattingRow(content) || formattingRow(value),
            continues: slashes % 2 === 1,
            adjacent,
            singleWord: !!value && !/\s/.test(value),
            mixedWord: !!value && !/\s/.test(value) && (roomCredentialValue(value, true)
              || mixedWord(value)),
            assignmentKey: /^([A-Za-z_][A-Za-z0-9_.-]*)[:=]$/.exec(value)?.[1],
            ...decodedRowAssignments(content),
          });
          if (line[0].length >= 8 && roomCredentialValue(line[0], true)) field.credentialLines.push(offsets[line.index]);
        }
        // Link formatting rows to their next value once. Looking past a long
        // run of fences or comments must not rescan it for each secret label.
        let valueLine;
        let formattingEnd;
        for (let index = field.contentLines.length - 1; index >= 0; index--) {
          const line = field.contentLines[index];
          const next = field.contentLines[index + 1];
          // Cache complete shell continuations once, including long chains.
          line.joinedEnd = line.continues && next?.adjacent ? next.joinedEnd : line.end;
          if (line.formatting) {
            formattingEnd ??= line.end;
            line.valueLine = valueLine;
            line.formattingEnd = formattingEnd;
          } else {
            valueLine = line;
            formattingEnd = undefined;
          }
        }
      }
      if (/^\s*[[{"]/.test(decoded)) pending.push({ source: decoded, offsets, fields: field.children, depth: frame.depth + 1 });
    }
  }
  return fields;
}

// Track quote pairs once, including escaped quotes in JSON prose. A quote
// closing an earlier string must never exempt a following secret assignment.
function quoteOpeners(text, recordDelimiter) {
  const openers = new Map();
  const states = new Map();
  const finishLine = (minimumLevel) => {
    for (const state of states.values()) {
      if (state.level < minimumLevel) continue;
      if (state.pending) for (const start of state.starts) openers.delete(start);
      state.starts = [];
      state.pending = false;
    }
  };
  // Consume even a backslash run without a following quote in one match.
  for (const match of text.matchAll(/\\+["'nr]?|["'\r\n]/g)) {
    const delimiter = match[0];
    if (/[\r\n]$/.test(delimiter)) { finishLine(0); continue; }
    if (/[nr]$/.test(delimiter)) {
      // JSON doubles the slash run at each encoding of a newline.
      let slashes = delimiter.length - 1;
      let level = 1;
      while (slashes % 2 === 0) { level++; slashes /= 2; }
      finishLine(level);
      continue;
    }
    if (!/["']$/.test(delimiter)) continue;
    // Each JSON encoding doubles backslashes and adds one before a quote.
    // Remove those odd layers to find the quote's level; even backslashes
    // are literal characters before an unescaped quote at that same level.
    const level = quoteLevel(delimiter);
    const pair = `${delimiter.at(-1)}:${level}`;
    recordDelimiter?.(match.index + delimiter.length, delimiter);
    // Apostrophes within words do not open or close quoted prose.
    if (delimiter === "'" && /[A-Za-z0-9]/.test(text[match.index - 1] || '') && /[A-Za-z0-9]/.test(text[match.index + 1] || '')) continue;
    let state = states.get(pair);
    if (!state) { state = { level, pending: false, starts: [] }; states.set(pair, state); }
    if (state.pending) state.pending = false;
    else {
      state.pending = true;
      openers.set(match.index + delimiter.length, delimiter);
      state.starts.push(match.index + delimiter.length);
    }
  }
  // An unmatched quote can shift every later apparent opener at its level.
  // Keep strict assignment checking on that line, without changing other lines.
  finishLine(0);
  return openers;
}

// "token:" names a label only when its first quote opens the quoted text.
// Quoted assignment keys are handled separately by the callers.
function quotedLabelEnd(text, openers, keyStart, valueStart, separator) {
  const delimiter = openers.get(keyStart);
  if (!separator.endsWith(':') || !delimiter) return 0;
  return text.startsWith(delimiter, valueStart) ? valueStart + delimiter.length : 0;
}

function roomUserInfoRanges(text, quotedValues) {
  const ranges = [];
  let whitespaceEnd = 0;
  let tokenEnd = 0;
  let tokenLastAt = -1;
  let quotedIndex = 0;
  URL_SCHEME.lastIndex = 0;
  for (let match = URL_SCHEME.exec(text); match; match = URL_SCHEME.exec(text)) {
    const scheme = match[0];
    const start = URL_SCHEME.lastIndex;
    while (quotedIndex < quotedValues.length && quotedValues[quotedIndex].end <= start) quotedIndex++;
    const quoted = quotedValues[quotedIndex];
    // Verified JSON fields bound their URIs. In plain text a quote may be
    // part of a raw password, so only whitespace can safely bound the token.
    const quotedEnd = quoted && quoted.start < start ? quoted.end - 1 : text.length;
    if (tokenEnd > quotedEnd) tokenEnd = 0;
    if (start >= tokenEnd) {
      if (start >= whitespaceEnd) {
        URL_TOKEN_END.lastIndex = start;
        whitespaceEnd = URL_TOKEN_END.exec(text).index;
      }
      tokenEnd = Math.min(whitespaceEnd, quotedEnd);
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
      if (at < 0) {
        // An empty port is valid, so app: followed by a raw quote can look
        // like a host even though the full authority contains credentials.
        // Paths and queries cannot add userinfo. Only retry at a raw quote
        // or angle bracket, and stop at the next authority delimiter, never
        // parse the remaining token once for every nested scheme.
        if (tokenLastAt < start || authorityEnd >= tokenEnd || !/["'<>]/.test(text[authorityEnd])) continue;
        URL_FULL_AUTHORITY_END.lastIndex = authorityEnd;
        const completeEnd = Math.min(tokenEnd, URL_FULL_AUTHORITY_END.exec(text).index);
        const complete = new URL(text.slice(match.index, completeEnd));
        if (!complete.username && !complete.password) continue;
      }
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
    ranges.push({ start, end });
    // Only consume the checked userinfo. A later URL in a path/query still
    // needs its own check, even when both URLs are in one whitespace token.
    URL_SCHEME.lastIndex = end + 1;
  }
  return ranges;
}

// Every detector sees the same text. Replacing an assignment before scanning
// URI userinfo (or the reverse) can erase the other rule's key or delimiter
// and expose a credential suffix. Merge overlapping spans before replacing.
export function redactRoomSecretValues(text, { isSecretKey, secretMarker, quotedKeyValue, structuredQuotedKeyValue, secretCliFlag, protectedHeader = () => false, strictAssignments = false }) {
  const shouldRedact = (key, value, _isSecretKey, quoted) =>
    (strictAssignments && isSecretKey(roomKey(key))) || shouldRedactRoomKey(key, value, isSecretKey, quoted);
  // A name that settles the question without looking at its value.
  const queryParameter = (index, separator) => separator === '=' && /[?&]/.test(text[index - 1] ?? '');
  const strictName = name => {
    const key = roomKey(name);
    return isSecretKey(key) && !credentialShapedKey(key) && !camelCaseKey(key) && (strictAssignments || !AMBIGUOUS.test(key));
  };
  const ranges = [];
  const valueEnds = new Map();
  const queryFieldEnds = new Map();
  const queryValueEnd = start => {
    const field = containingField(start);
    if (!field) return unquotedEnd(QUERY_VALUE_END, start);
    const run = 2 ** (field.depth + 1);
    if (!queryFieldEnds.has(run)) queryFieldEnds.set(run, queryFieldEnd(run));
    return unquotedEnd(queryFieldEnds.get(run), start);
  };
  const unquotedEnd = (pattern, start) => {
    const cached = valueEnds.get(pattern);
    if (cached && start >= cached.start && start <= cached.end) return cached.end;
    pattern.lastIndex = start;
    const match = pattern.exec(text);
    const end = pattern === BARE_VALUE ? pattern.lastIndex : match.index;
    valueEnds.set(pattern, { start, end });
    return end;
  };
  // Regex alone cannot prove a quote ends a field rather than belongs to a
  // raw URI password. Only valid JSON provides that structural guarantee.
  const jsonFields = verifiedJsonStringFields(text);
  const containingField = (index) => {
    let fields = jsonFields;
    let containing = null;
    while (fields.length) {
      let low = 0;
      let high = fields.length;
      while (low < high) {
        const middle = (low + high) >>> 1;
        if (fields[middle].end <= index) low = middle + 1;
        else high = middle;
      }
      const field = fields[low];
      if (!field || field.start > index) break;
      containing = field;
      fields = field.children;
    }
    return containing;
  };
  const containingFieldEnd = (index) => {
    const field = containingField(index);
    return field ? field.contentEnd : text.length;
  };
  const decodedLineEnd = start => {
    const field = containingField(start);
    const bound = field?.contentEnd ?? text.length;
    const lines = field?.lines ?? [];
    let low = 0;
    let high = lines.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (lines[middle] < start) low = middle + 1;
      else high = middle;
    }
    return Math.min(unquotedEnd(LINE_END, start), lines[low] ?? bound, bound);
  };
  // An empty label can declare a value beyond formatting rows.
  const declaredRow = (start, bound) => {
    const field = containingField(start);
    if (!field?.contentLines.length) return undefined;
    const lineEnd = decodedLineEnd(start);
    let low = 0;
    let high = field.contentLines.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (field.contentLines[middle].end <= start) low = middle + 1;
      else high = middle;
    }
    const first = field.contentLines[low];
    // Same-line text, even prose ending in a colon, means the label is occupied.
    if (!first || first.start < start) return undefined;
    const next = first.formatting ? first.valueLine : first;
    return next?.singleWord && next.start >= lineEnd && next.start < bound ? next : undefined;
  };
  // Index decoded rows that assign secret keys once per field. Room mode
  // retains its existing policy for ambiguous labels.
  const secretKeyRows = new Map();
  const secretKeyLines = field => {
    let starts = secretKeyRows.get(field);
    if (!starts) {
      starts = field.contentLines.filter(line => line.labelKeys.some(strictName)).map(line => line.start);
      secretKeyRows.set(field, starts);
    }
    return starts;
  };
  const trailingLabelRows = new Map();
  const trailingSecretLabels = field => {
    let ends = trailingLabelRows.get(field);
    if (!ends) {
      ends = field.contentLines.filter(line => line.trailingKey && strictName(line.trailingKey)).map(line => line.end);
      trailingLabelRows.set(field, ends);
    }
    return ends;
  };
  // Neighbouring labels can preview identical lines. Classification depends
  // only on that line, so reuse it within this call.
  const previewCredentials = new Map();
  const previewCredential = line => {
    let found = previewCredentials.get(line);
    if (found === undefined) previewCredentials.set(line, found = roomCredentialValue(line, true));
    return found;
  };
  // An odd trailing backslash joins the next decoded shell value line.
  // Follow only adjacent rows, before applying ordinary prose boundaries.
  const joinedRowEnd = (field, start, bound) => {
    const lineEnd = decodedLineEnd(start);
    let low = 0;
    let high = field.contentLines.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (field.contentLines[middle].end < start) low = middle + 1;
      else high = middle;
    }
    const first = field.contentLines[low];
    return Math.min(first?.start <= lineEnd && first.joinedEnd > lineEnd ? decodedLineEnd(Math.min(first.joinedEnd, bound)) : lineEnd, bound);
  };
  const continuedLineEnd = (start, bound, declared = false) => {
    const field = containingField(start);
    if (!field) return Math.min(decodedLineEnd(start), bound);
    const lineEnd = joinedRowEnd(field, start, bound);
    if (lineEnd >= bound) return bound;
    const continuation = quotedClassificationValue(text.slice(lineEnd, Math.min(bound, lineEnd + 256)), field.depth + 1).trimStart();
    const nextLine = continuation.split(/[\r\n\0]/, 1)[0];
    const quotedContinuation = /^[^\s"']+["']|["'][ \t]*[^\s]+$/.test(nextLine);
    let low = 0;
    let high = field.credentialLines.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (field.credentialLines[middle] <= lineEnd) low = middle + 1;
      else high = middle;
    }
    // A short first continuation does not end an attached quoted value.
    // Query the first credential after this line: another beyond the value's
    // bound must not hide one inside it. Keep the local preview for fragments
    // cut by a narrower assignment boundary.
    const laterCredential = (field.credentialLines[low] ?? bound) < bound
      || continuation.split(/[\r\n\0]+/).some(previewCredential);
    // A later secret assignment keeps the mask through the field: encoded
    // quotes or attached names can prevent the raw key scan from reaching it.
    const keyLines = secretKeyLines(field);
    low = 0;
    high = keyLines.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (keyLines[middle] <= lineEnd) low = middle + 1;
      else high = middle;
    }
    // Include empty secret labels ending this row or a later row, whose
    // declared value may also be outside the raw key scan's reach.
    const labelEnds = trailingSecretLabels(field);
    let first = 0;
    let last = labelEnds.length;
    while (first < last) {
      const middle = (first + last) >>> 1;
      if (labelEnds[middle] <= start) first = middle + 1;
      else last = middle;
    }
    const laterSecretKey = (keyLines[low] ?? bound) < bound || (labelEnds[first] ?? bound) < bound;
    if (laterCredential || laterSecretKey || quotedContinuation) return bound;
    if (declared) {
      // A strict label with no value on its line still declares the first
      // following word. Use indexed decoded lines to skip formatting once,
      // while retaining multiword prose and the next field's boundary.
      low = 0;
      high = field.contentLines.length;
      while (low < high) {
        const middle = (low + high) >>> 1;
        if (field.contentLines[middle].end <= start) low = middle + 1;
        else high = middle;
      }
      const first = field.contentLines[low];
      const next = first?.formatting ? first.valueLine : first;
      if (next?.singleWord && next.start >= lineEnd && next.start < bound) {
        // Another empty secret label is not the value: retaining the bound
        // protects its continuation even when the encoded newline joins the
        // next key to an escape letter in the raw assignment matcher.
        if (next.assignmentKey && isSecretKey(roomKey(next.assignmentKey))) return bound;
        return Math.min(next.joinedEnd, bound);
      }
      // Keep the existing protection when a formatting-like row is itself
      // the value, without pulling later multiword prose into the mask.
      if (first?.formatting && first.start >= lineEnd && first.start < bound) return Math.min(first.formattingEnd, bound);
    }
    return lineEnd;
  };
  // NAME="value" is complete at its closing quote unless more is attached, as
  // it is in a shell. Later words are ordinary unless one could be a secret,
  // or the surrounding JSON field continues the value.
  const completeQuotedValue = (start, bound) => {
    const opening = /^\\*["']/.exec(text.slice(start, Math.min(bound, start + 256)))?.[0];
    if (!opening) return null;
    const lineEnd = Math.min(decodedLineEnd(start), bound);
    const contentStart = start + opening.length;
    const close = closingQuote(opening, contentStart, lineEnd);
    if (!close || lineEnd - close.after > 256) return null;
    const tail = text.slice(close.after, lineEnd);
    if (/^\S/.test(tail) || continuedLineEnd(start, bound) > lineEnd) return null;
    const field = containingField(start);
    if (possibleSecretText(field ? quotedClassificationValue(tail, field.depth + 1) : tail)) return null;
    return { start: contentStart, end: close.end };
  };
  // Where a delimited value may close, most likely first. An apostrophe with a
  // letter after it may belong to a word such as don't. If the line has no other
  // one, the value is not closed.
  const emphasizedValueEnds = (delimiter, from, bound) => {
    if (!delimiter) return [];
    if (!/^(?:\\*"|')$/.test(delimiter)) {
      const index = text.slice(from, Math.min(bound, from + 256)).indexOf(delimiter);
      return index > 0 ? [{ end: from + index, after: from + index + delimiter.length }] : [];
    }
    const first = closingQuote(delimiter, from, bound);
    const final = delimiter === "'" ? quoteAfter(finalApostrophes(), from, bound) : first;
    return [final, first !== final && first && { ...first, open: !final }].filter(close => close && close.end > from);
  };
  // Whether only a shell's line continuation stands between two positions: an
  // odd number of backslashes, each doubled by every enclosing JSON string.
  const lineContinuation = (start, end) => {
    const field = containingField(start);
    const unit = field ? 2 ** (field.depth + 1) : 1;
    return end > start && end - start <= 256 && (end - start) % (2 * unit) === unit && /^\\+$/.test(text.slice(start, end));
  };
  // The line that a shell joins to the end of this one, and where the
  // backslashes in front of it start.
  const joinedRow = (from, bound) => {
    const lineEnd = Math.min(decodedLineEnd(from), bound);
    let slashes = lineEnd;
    while (slashes > from && lineEnd - slashes <= 256 && text[slashes - 1] === '\\') slashes--;
    const newline = lineContinuation(slashes, lineEnd) && JOINED_LINE.exec(text.slice(lineEnd, Math.min(bound, lineEnd + 256)))?.[0];
    return newline ? { slashes, lineEnd, start: lineEnd + newline.length, indented: /[^\S\r\n]$/.test(newline) } : null;
  };
  // For a name that does not settle it, find the value it introduces and mask
  // that value only if it qualifies. It stays on the label's line, or is the
  // only word on a later one. Set below to look only at the later lines.
  const decidedRange = (key, start, bound, below = false) => {
    let lineEnd = Math.min(decodedLineEnd(start), bound);
    const pattern = /\s/.test(text[start - 1] ?? '') ? VALUE_OPENING : LABELED_OPENING;
    let opening = pattern.exec(text.slice(start, Math.min(lineEnd, start + 64)));
    const joined = lineContinuation(start + opening[0].length, lineEnd);
    const nextLine = (joined || start + opening[0].length === lineEnd) && !opening[1]
      && (joined ? JOINED_LINE : ROWS_ABOVE_VALUE).exec(text.slice(lineEnd, Math.min(bound, lineEnd + 96)))?.[0];
    if (below && !nextLine) return null;
    if (nextLine) {
      start = lineEnd + nextLine.length;
      lineEnd = Math.min(decodedLineEnd(start), bound);
      opening = VALUE_OPENING.exec(text.slice(start, Math.min(lineEnd, start + 64)));
    }
    const contentStart = start + opening[0].length;
    const preview = text.slice(contentStart, Math.min(lineEnd, contentStart + 256));
    if (below && AUTHORIZATION.test(key) && (SCHEME_FIELD_BELOW.test(preview) || KNOWN_SCHEME_FIELD.test(preview))) return { start: contentStart, end: lineEnd };
    const delimiter = opening[1];
    const field = containingField(contentStart);
    const decode = value => field ? quotedClassificationValue(value, field.depth + 1) : value;
    const credential = (word, after, quoted) => {
      const rest = text.slice(after, Math.min(lineEnd, after + 256));
      const alone = after + rest.length === lineEnd && !/[^\s.,;]/.test(rest);
      if (nextLine && !joined && !alone) return null;
      const value = quoted ? decode(word) : decode(word).replace(/(?:["'`]|[,;)>\]}])+$/, '');
      return decidedCredential(key, value, { quoted, alone, delimiter, scheme: opening[2], below }) ? { rest: decode(rest) } : null;
    };
    let settled = false;
    for (const close of emphasizedValueEnds(delimiter, contentStart, lineEnd)) {
      const attached = close.after < lineEnd && /[A-Za-z0-9]/.test(text[close.after]);
      const found = credential(text.slice(contentStart, Math.min(close.end, contentStart + 256)), close.after, true);
      if (found) {
        if (close.open || roomCredentialValue(found.rest, true)) return { start: contentStart, end: lineEnd };
        return { start: contentStart, end: attached ? Math.min(unquotedEnd(WORD_END, close.after), lineEnd) : close.end };
      }
      // The quotes do not settle a value that runs past them, or past the preview.
      settled = !attached && close.end <= contentStart + 256;
    }
    if (settled) return null;
    const word = /^\S*/.exec(preview)[0];
    if (!credential(word, contentStart + word.length, false)) return null;
    // Keys and session IDs are one word. A password may contain spaces.
    if (/(?:pwd|passwd|password|passphrase)_*$/i.test(key)) return { start: contentStart, end: lineEnd };
    const end = Math.min(unquotedEnd(WORD_END, contentStart), lineEnd);
    const closing = /(?:\\*["'`]|[,;)>\]}])+$/.exec(text.slice(Math.max(contentStart, end - 64), end))?.[0] ?? '';
    return { start: contentStart, end: end - closing.length };
  };
  // The value of a name in escaped quotes, when it has the same kind of quotes.
  // Text after the closing quote belongs to the value up to the next comma.
  const escapedQuotedValue = (start, bound) => {
    const opening = /^\\*["']/.exec(text.slice(start, Math.min(bound, start + 64)))?.[0];
    if (!opening) return null;
    const close = (opening === "'" && quoteAfter(finalApostrophes(), start + 1, Math.min(decodedLineEnd(start), bound)))
      || closingQuote(opening, start + opening.length, bound);
    if (!close) return null;
    const tailEnd = joinedTailEnd(close.after, Math.min(unquotedEnd(BARE_VALUE, close.after), decodedLineEnd(close.after), bound), bound);
    const field = containingField(start);
    return {
      start: start + opening.length, end: close.end, after: close.after, depth: Math.max(quoteLevel(opening), (field?.depth ?? -1) + 1),
      tailEnd: /\S/.test(text.slice(close.after, tailEnd)) ? tailEnd : close.after,
    };
  };
  // In a shell, a backslash at the end of a line joins the next one. A value
  // goes on there unless a space before the backslash has ended it. After NAME=
  // any space ends it, unless it can be quoted or escaped: TOKEN=x ./run\
  // Each line is measured once, however many names its text contains.
  const lineTails = new Map();
  const lineTail = end => {
    let tail = lineTails.get(end);
    if (!tail) {
      let slashes = end;
      while (slashes > 0 && text[slashes - 1] === '\\') slashes--;
      lineTails.set(end, tail = { slashes, joins: (end - slashes) % 2 === 1, attached: /\S/.test(text[slashes - 1] ?? '') });
    }
    return tail;
  };
  const spaceEnds = (start, slashes) => {
    const end = unquotedEnd(WORD_END, start);
    return end < slashes && end - start <= 256 && !/["'\\]/.test(text.slice(start, end).replace(/(\\*["'])[^"'\\]*\1/g, ''));
  };
  const joinedLineEnds = new Map();
  const joinedWordEnds = new Map();
  const joinedLineEnd = (start, oneWord = false) => {
    const joinedEnds = oneWord ? joinedWordEnds : joinedLineEnds;
    const passed = [];
    let end = unquotedEnd(LINE_END, start);
    for (;;) {
      const tail = lineTail(end);
      const complete = oneWord && spaceEnds(start, tail.slashes);
      const newline = tail.joins && !complete && (tail.attached || tail.slashes <= start) && /^(?:\r\n|\r|\n)[^\S\r\n]*/.exec(text.slice(end, end + 256))?.[0];
      if (!newline) break;
      start = end + newline.length;
      const known = joinedEnds.get(start);
      if (known !== undefined) { end = known; break; }
      passed.push(start);
      end = unquotedEnd(LINE_END, start);
    }
    for (const index of passed) joinedEnds.set(index, end);
    return end;
  };
  // Text attached to a closing quote belongs to the value, and a backslash
  // there joins the next line to it: "abc"\
  const joinedTailEnd = (after, end, bound) => {
    const row = joinedRow(after, bound);
    if (!row || end !== row.lineEnd || /\s/.test(text[row.slashes - 1]) || spaceEnds(after, row.slashes)) return end;
    const field = containingField(after);
    return field ? joinedRowEnd(field, after, bound) : Math.min(joinedLineEnd(after), bound);
  };
  // The same for one argument of a command, which a space or an indented line
  // ends. Null when nothing is joined to it.
  const joinedArgumentEnd = (at, bound) => {
    const wordEnd = () => Math.min(unquotedEnd(WORD_END, at), decodedLineEnd(at), bound);
    let end = null;
    for (;;) {
      const row = joinedRow(at, bound);
      if (!row || row.indented || wordEnd() !== row.lineEnd || !/^(?!--)\S/.test(text.slice(row.start, Math.min(bound, row.start + 2)))) return end;
      at = row.start;
      end = wordEnd();
    }
  };
  const possibleLabels = new Map();
  const fieldEnds = new Map();
  const closingQuotes = new Map();
  const recordDelimiter = (index, delimiter) => {
    possibleLabels.set(index, delimiter);
    const quote = delimiter.at(-1);
    // Nested serialization makes apostrophe escape depth ambiguous. Keep
    // requiring an unescaped apostrophe, but index each candidate only once.
    if (quote === "'" && delimiter.length > 1) return;
    const level = quote === "'" ? 0 : quoteLevel(delimiter);
    const key = `${quote}:${level}`;
    if (!closingQuotes.has(key)) closingQuotes.set(key, []);
    closingQuotes.get(key).push({ start: index - delimiter.length, after: index, end: index - 2 ** level });
  };
  const openers = jsonFields.length ? new Map() : quoteOpeners(text, recordDelimiter);
  // An unmatched quote in one JSON string says nothing about another string.
  // Keep the strict fallback within each independently verified boundary.
  for (const { start, end } of jsonFields) {
    const fieldOpeners = quoteOpeners(text.slice(start, end), (index, delimiter) => {
      recordDelimiter(start + index, delimiter);
      fieldEnds.set(start + index, end - 1);
    });
    for (const [index, delimiter] of fieldOpeners) {
      openers.set(start + index, delimiter);
    }
  }
  const closingQuote = (opening, from, bound) => {
    const quote = opening.at(-1);
    return quoteAfter(closingQuotes.get(`${quote}:${quote === "'" ? 0 : quoteLevel(opening)}`), from, bound);
  };
  let wordFinal;
  const finalApostrophes = () => (wordFinal ??= (closingQuotes.get("':0") ?? []).filter(({ after }) => !/[A-Za-z0-9]/.test(text[after] ?? '')));
  const quoteAfter = (candidates, from, bound) => {
    if (!candidates) return null;
    let low = 0;
    let high = candidates.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (candidates[middle].start < from) low = middle + 1;
      else high = middle;
    }
    const candidate = candidates[low];
    return candidate && candidate.start < bound ? candidate : null;
  };
  const checkLabelValue = (key, keyStart, labelEnd, declared = false) => {
    key = roomKey(key);
    if (!isSecretKey(key)) return labelEnd;
    const bound = Math.min(fieldEnds.get(keyStart) ?? text.length, containingFieldEnd(keyStart));
    let start = labelEnd;
    while (start < bound && /[^\S\r\n]/.test(text[start])) start++;
    const assignment = text[start] === '=' || text[start] === ':';
    if (assignment) {
      start++;
      while (start < bound && /[^\S\r\n]/.test(text[start])) start++;
    }
    // Closing Markdown emphasis belongs to the label. Look through it only
    // when a quoted value follows on this line or the next (raw or encoded),
    // keeping the existing bare-value checks.
    const formatting = /^[*_`]+[^\S\r\n]*(?=(?:(?:\r\n|\r|\n|\\+r(?:\\+n)?|\\+n)[^\S\r\n]*)?\\*["'])/.exec(text.slice(start, Math.min(bound, start + 256)))?.[0];
    if (formatting) start += formatting.length;
    let newline = /^(?:\r\n|\r|\n)/.exec(text.slice(start, start + 2))?.[0];
    if (!newline) {
      newline = /^(?:\\+r(?:\\+n)?|\\+n)/.exec(text.slice(start, Math.min(bound, start + 256)))?.[0];
    }
    if (newline) {
      start += newline.length;
      while (start < bound && /[^\S\r\n]/.test(text[start])) start++;
    }
    const opening = /^(\\*["'])/.exec(text.slice(start, Math.min(bound, start + 256)))?.[0];
    // Only a quoted value directly on the next line extends label checking.
    // Ordinary following prose and additional blank lines remain independent.
    if (newline && !opening) return labelEnd;
    const contentStart = start + (opening?.length ?? 0);
    const encodingLevel = opening ? quoteLevel(opening) : 0;
    let quotedEnd = bound;
    let quotedAfter = bound;
    if (opening) {
      // A credential-looking quoted value is one value even across commas,
      // semicolons, braces or lines. Match its quote at the same JSON level;
      // escaped quotes inside it must not expose the remaining characters.
      const close = closingQuote(opening, contentStart, bound);
      if (close) {
        quotedAfter = close.after;
        quotedEnd = close.end;
      }
    }
    // Exclude the closing quote before classifying the value. JSON escapes
    // around that quote are syntax, not a backslash inside the credential.
    let adjacentEnd = opening && quotedAfter < bound
      ? Math.min(unquotedEnd(WORD_END, quotedAfter), bound) : quotedAfter;
    const attachedOpening = opening && quotedAfter < bound
      ? /^(\\*["'])/.exec(text.slice(quotedAfter, Math.min(bound, quotedAfter + 256)))?.[0] : null;
    if (attachedOpening) {
      // An attached quoted suffix remains one value across spaces. Reuse the
      // quote index and the verified field bound instead of scanning its tail.
      const close = closingQuote(attachedOpening, quotedAfter + attachedOpening.length, bound);
      adjacentEnd = close ? Math.min(unquotedEnd(WORD_END, close.after), bound) : bound;
    }
    if (strictAssignments && opening && /["']/.test(text[labelEnd - 1] ?? '')
        && adjacentEnd === quotedAfter && quotedAfter < bound) {
      const lineEnd = continuedLineEnd(quotedAfter, bound);
      // In strict chat, a quoted label still owns a separate same-line tail.
      // Keep complete values bounded by their line and verified JSON field.
      if (/\S/.test(text.slice(quotedAfter, lineEnd))) adjacentEnd = lineEnd;
    }
    const preview = text.slice(contentStart, Math.min(quotedEnd, contentStart + 256));
    const rawValue = opening ? preview : preview.split(/[\r\n\0]/, 1)[0];
    const field = containingField(contentStart);
    const depth = Math.max(encodingLevel, (field?.depth ?? -1) + 1);
    const value = opening ? quotedClassificationValue(rawValue, depth)
      : field ? bareClassificationValue(rawValue, field.depth + 1) : rawValue;
    // An escaped control remains part of one source value. Decoding it must
    // not hide a credential tail by turning it into a bare-token boundary.
    const completeValue = !!opening || value !== rawValue;
    const redactValue = candidate => (assignment || declared || strictAssignments)
      ? shouldRedact(key, candidate, isSecretKey, completeValue) : roomCredentialValue(candidate, completeValue);
    // Joining a suffix only adds protection. A path-like suffix must not
    // exempt a quoted credential that already qualified on its own.
    const attached = opening && adjacentEnd > quotedAfter
      ? text.slice(quotedAfter, Math.min(adjacentEnd, quotedAfter + 256)) : '';
    const joined = attached ? quotedClassificationValue(preview + attached, depth) : '';
    // An ordinary quoted prefix cannot turn an attached credential into a
    // path. Check its components too, while keeping ordinary path words safe.
    const attachedValue = attached && quotedClassificationValue(attached, depth);
    const attachedPath = attachedValue && FILE_EXTENSION.test(attachedValue) && /\\[\s\S]*\\/.test(attachedValue);
    const attachedCredential = attachedValue && attachedValue.split(/\\+/).some(part =>
      (!attachedPath || !ordinaryPathWord(part) || containsKnownSecret(part)) && redactValue(part));
    // A scheme and its first field make the label an actual header, whose
    // later fields can carry the credential. Other prose stays readable.
    if (!opening && AUTHORIZATION.test(key) && SCHEME_FIELD.test(rawValue)) {
      const end = Math.min(decodedLineEnd(start), bound);
      ranges.push({ start, end });
      return end;
    }
    const rawCredential = field && value !== rawValue && /^[^\s,;}\0]*["']/.test(rawValue) && redactValue(rawValue);
    if (!redactValue(value) && !rawCredential && !(joined && redactValue(joined)) && !attachedCredential) return labelEnd;
    if (opening) {
      ranges.push({ start: contentStart, end: quotedEnd });
      // Quoting one prefix does not exempt a directly attached suffix.
      // Keep the closing delimiter and verified JSON field boundary intact.
      if (adjacentEnd > quotedAfter) ranges.push({ start: quotedAfter, end: adjacentEnd });
      return adjacentEnd;
    }
    let end;
    end = unquotedEnd(LINE_END, start);
    end = Math.min(end, bound);
    ranges.push({ start, end });
    return end;
  };
  const quotedValues = [];
  const quotedByStart = new Map();
  for (const parser of [quotedKeyValue, structuredQuotedKeyValue].filter(Boolean)) {
    parser.lastIndex = 0;
    for (let match = parser.exec(text); match; match = parser.exec(text)) {
      const secret = match[5] ?? match[6];
      const end = match.index + match[0].length;
      const start = end - secret.length - 2;
      // A quote in a later JSON string cannot close this field's value.
      // Keep both the recorded match and its replacement inside the field.
      const quoted = { start, end: Math.min(end, containingFieldEnd(start) + 1) };
      // Another assignment can start inside this match and continue beyond
      // it. Resume at the value opener so its complete value is checked too.
      parser.lastIndex = quoted.start;
      if (credentialShapedKey(match[3])) continue;
      if (camelCaseKey(match[3]) && queryParameter(match.index + match[1].length, match[4]) && CLOSING_QUOTE.test(text.slice(quoted.start, quoted.start + 64))) continue;
      const labelEnd = !match[2] && quotedLabelEnd(text, openers, match.index + match[1].length, quoted.start, match[4]);
      if (labelEnd) {
        // Resume at the label's end, not at a later quote that the value regex
        // consumed: a real assignment in between still needs its own check.
        if (!camelCaseKey(match[3])) checkLabelValue(match[3], match.index + match[1].length, labelEnd);
        parser.lastIndex = labelEnd;
        continue;
      }
      // A multiline quoted value can leave quote pairing ambiguous on its
      // first line. Add protection for the value without exempting the label
      // from any strict checks when its opening quote could not be verified.
      const possibleLabelEnd = !match[2] && quotedLabelEnd(text, possibleLabels, match.index + match[1].length, quoted.start, match[4]);
      if (possibleLabelEnd) checkLabelValue(match[3], match.index + match[1].length, possibleLabelEnd);
      if (!possibleLabelEnd && protectedHeader(match[3], secret)) continue;
      quotedValues.push(quoted);
      quotedByStart.set(quoted.start, quoted);
      if (shouldRedact(match[3], quotedClassificationValue(text.slice(quoted.start + 1, quoted.end - 1)), isSecretKey, true)) {
        ranges.push({ start: quoted.start + 1, end: quoted.end - 1 });
      }
    }
  }
  for (const range of roomUserInfoRanges(text, jsonFields)) ranges.push(range);
  // Scan just the key first so allowed prose never skips a later strict key.
  ASSIGNMENT.lastIndex = 0;
  for (let pair = ASSIGNMENT.exec(text); pair; pair = ASSIGNMENT.exec(text)) {
    let key = roomKey(pair[2]);
    // After a backslash, n, r or t can belong to an encoded line break or tab.
    // Read the name both ways and retain either interpretation as a secret key.
    if (!isSecretKey(key) && /^[nrt][A-Za-z_]/.test(pair[2]) && text[pair.index + pair[1].length - 1] === '\\'
      && isSecretKey(roomKey(pair[2].slice(1)))) key = roomKey(pair[2].slice(1));
    const start = ASSIGNMENT.lastIndex;
    const bound = containingFieldEnd(start);
    if (!isSecretKey(key)) continue;
    const opening = text.slice(start, Math.min(bound, start + 64));
    if (queryParameter(pair.index, pair[3]) && (credentialShapedKey(key)
      || (camelCaseKey(key) && (!/^\\*["'`]/.test(opening) || CLOSING_QUOTE.test(opening))))) {
      // The next parameter bounds this one. Only a session ID can be ordinary
      // text here; the others are secret however short the value is.
      const end = Math.min(queryValueEnd(start), bound);
      const value = text.slice(start, Math.min(end, start + 256));
      const field = containingField(start);
      const decoded = field ? quotedClassificationValue(value, field.depth + 1) : value;
      if (camelCaseKey(key) ? /^[^${\\]/.test(value) : /pwd$/i.test(key) || [value, decoded, value.split('\\', 1)[0]].some(part => roomCredentialValue(part, true))) ranges.push({ start, end });
      continue;
    }
    if (/^session$/i.test(key)) {
      const end = Math.min(decodedLineEnd(start), bound);
      if (sessionUsageValue(key, text.slice(start, Math.min(end, start + 257))) && continuedLineEnd(start, bound) <= end) continue;
    }
    const labelEnd = !pair[1] && quotedLabelEnd(text, openers, pair.index, start, pair[3]);
    if (credentialShapedKey(key) || (camelCaseKey(key)
      && (labelEnd || !/^\\*["']/.test(text.slice(start, Math.min(bound, start + 256)))))) {
      const range = decidedRange(key, labelEnd || start, bound);
      if (range) ranges.push(range);
      continue;
    }
    if (labelEnd) {
      checkLabelValue(key, pair.index, labelEnd);
      ASSIGNMENT.lastIndex = labelEnd;
      continue;
    }
    const below = decidedRange(key, start, bound, true);
    if (below) ranges.push(below);
    const escaped = pair[1].length > 1 && escapedQuotedValue(start, bound);
    if (escaped) {
      // Text attached after the closing quote can also make it a credential.
      if ([escaped.end, escaped.tailEnd].some(end => shouldRedact(key, quotedClassificationValue(text.slice(escaped.start, end), escaped.depth), isSecretKey, true))) {
        ranges.push(escaped, { start: escaped.after, end: escaped.tailEnd });
      }
      continue;
    }
    const possibleLabelEnd = !pair[1] && quotedLabelEnd(text, possibleLabels, pair.index, start, pair[3]);
    if (possibleLabelEnd) checkLabelValue(key, pair.index, possibleLabelEnd);
    else if (protectedHeader(key, text.slice(start, start + 64))) continue;
    else if (AMBIGUOUS.test(key) || (containingField(start) && /^\\*["']/.test(text.slice(start, start + 256)))) {
      checkLabelValue(key, pair.index, start, true);
    }
    const raw = text.slice(start, Math.min(bound, start + 256)).split(/[\r\n\0]/, 1)[0];
    const field = containingField(start);
    const candidate = field ? bareClassificationValue(raw, field.depth + 1) : raw;
    // Decoding can split an attached quoted segment into shorter words. Keep
    // its source classification too, while ordinary encoded prose still uses
    // decoded line boundaries.
    const credential = AMBIGUOUS.test(key) && (roomCredentialValue(candidate, true)
      || (field && candidate !== raw && /^[^\s,;}\0]*["']/.test(raw) && roomCredentialValue(raw, true)));
    // Room labels still declare a following mixed word when their own line
    // has no value. Ordinary words, versions and times remain readable.
    const declaredCredential = AMBIGUOUS.test(key) && !strictAssignments && !credential
      && !!declaredRow(start, bound)?.mixedWord;
    if (AMBIGUOUS.test(key) && !strictAssignments && !credential && !declaredCredential) continue;
    const complete = pair[3].includes('=') && completeQuotedValue(start, bound);
    if (complete) {
      ranges.push(complete);
      continue;
    }
    const quoted = quotedByStart.get(start);
    if (quoted) {
      const end = joinedTailEnd(quoted.end, continuedLineEnd(quoted.end, Math.min(unquotedEnd(BARE_VALUE, quoted.end), bound)), bound);
      // Preserve quotes around a complete value, but also protect any extra
      // text after the closing quote, as the normal publication rules do.
      ranges.push(text.slice(quoted.end, end).trim()
        ? { start, end }
        : { start: start + 1, end: quoted.end - 1 });
      continue;
    }
    // A name in escaped quotes owns the rest of its line. Later lines of the
    // same serialized text have names of their own.
    if (pair[1].length > 1) {
      ranges.push({ start, end: field ? joinedRowEnd(field, start, bound) : joinedLineEnd(start) });
      continue;
    }
    let end;
    if ((!AMBIGUOUS.test(key) || credential || declaredCredential) && !/^["'|>]/.test(text.slice(start, start + 1))) {
      end = unquotedEnd(LINE_END, start);
    } else {
      end = unquotedEnd(BARE_VALUE, start);
    }
    end = Math.min(end, bound);
    end = !field && end === unquotedEnd(LINE_END, start) ? joinedLineEnd(start, pair[3] === '=')
      : continuedLineEnd(start, end, strictAssignments || !AMBIGUOUS.test(key) || credential || declaredCredential);
    ranges.push({ start, end });
    // Keep finding keys inside this value: a nested password can extend past
    // its comma boundary. Cached ends avoid rescanning the same remaining text.
  }
  // Parameter lists describe names in the same form, so the value decides
  // here for every name.
  for (const match of text.matchAll(EMPHASIZED_NAME)) {
    if (!isSecretKey(roomKey(match[1]))) continue;
    const start = match.index + match[0].length;
    const range = decidedRange(roomKey(match[1]), start, containingFieldEnd(start));
    if (range) ranges.push(range);
  }
  secretCliFlag.lastIndex = 0;
  for (let match = secretCliFlag.exec(text); match; match = secretCliFlag.exec(text)) {
    const [, boundary, flag, separator] = match;
    let secret = match[4];
    let start = match.index + boundary.length + flag.length + separator.length;
    const bound = containingFieldEnd(start);
    const key = flag.replace(/^-+/, '');
    const declares = value => (strictAssignments && isSecretKey(key) && !credentialShapedKey(key) && !ordinaryCliReference(value))
      || shouldRedactRoomKey(key, value, isSecretKey, true);
    // The value can follow on a later line: --password \
    if (secret[0] === '\\' && !/-stdin$/i.test(flag)) {
      let next = start;
      for (let row = joinedRow(next, bound); row?.slashes === next; row = joinedRow(next, bound)) next = row.start;
      if (next !== start && /^(?!-)\S/.test(text.slice(next, Math.min(bound, next + 2)))) {
        // Inside JSON a line break is not white space, so the matched argument
        // can already reach past this line.
        const whole = Math.min(start + secret.length, bound);
        const field = containingField(start);
        const argument = text.slice(start, Math.min(whole, start + 256));
        if (whole > next && declares(field ? quotedClassificationValue(argument, field.depth + 1) : argument)) ranges.push({ start: next, end: whole });
        start = next;
        secret = text.slice(start, Math.min(unquotedEnd(WORD_END, start), decodedLineEnd(start)));
      }
    }
    const opening = /^(\\*["'])/.exec(text.slice(start, Math.min(bound, start + 256)))?.[0];
    const contentStart = start + (opening?.length ?? 0);
    const close = opening && closingQuote(opening, contentStart, bound);
    let end = opening ? close?.end ?? bound : Math.min(start + secret.length, bound);
    const joined = opening && !close ? null : joinedArgumentEnd(close?.after ?? contentStart, bound);
    if (joined && !opening) end = Math.max(end, joined);
    // The regex can consume neighbouring JSON fields or another flag inside
    // a quoted value. Resume after this flag so those candidates get checked.
    secretCliFlag.lastIndex = contentStart;
    const inner = text.slice(contentStart, Math.min(end, contentStart + 256));
    const field = containingField(contentStart);
    // Apostrophes are not escaped by JSON, so their delimiter alone cannot
    // reveal the containing string's encoding depth.
    const value = opening ? quotedClassificationValue(inner, Math.max(quoteLevel(opening), (field?.depth ?? -1) + 1))
      : field ? quotedClassificationValue(inner, field.depth + 1) : inner;
    // The CLI matcher already bounded this complete token by source
    // whitespace. Commas, semicolons and braces remain part of its value.
    if (/^cookie$/i.test(key) && !opening && !ordinaryCliReference(value)) {
      const next = /^[ \t]+([^\s]+)/.exec(text.slice(end, Math.min(bound, end + 256)));
      if (next && roomCredentialValue(next[1], true)) {
        const nextStart = end + next[0].length - next[1].length;
        ranges.push({ start: nextStart, end: nextStart + next[1].length });
      }
    }
    // Text joined after the closing quote can also make it a credential.
    const attached = joined && close ? text.slice(close.after, Math.min(joined, close.after + 256)) : '';
    if (!declares(value) && !(attached && declares(value + (field ? quotedClassificationValue(attached, field.depth + 1) : attached)))) continue;
    ranges.push({ start: contentStart, end });
    if (joined && close) ranges.push({ start: close.after, end: joined });
  }
  ranges.sort((a, b) => a.start - b.start || a.end - b.end);
  const merged = [];
  for (const range of ranges) {
    // No credential characters exist in an empty assignment. Inserting a
    // marker there can turn a harmless label into a new apparent value.
    if (range.start === range.end) continue;
    const previous = merged.at(-1);
    if (previous && range.start <= previous.end) previous.end = Math.max(previous.end, range.end);
    else merged.push({ ...range });
  }
  let output = '';
  let through = 0;
  for (const { start, end } of merged) {
    output += text.slice(through, start) + `[REDACTED:secret-key:${secretMarker(text.slice(start, end))}]`;
    through = end;
  }
  return output + text.slice(through);
}

// Which names introduce a credential, and whether the name alone settles it.
const SECRET_KEY_SEGMENT = /^(?:PASSWORD|PASSWD|PASSPHRASE|SECRET|TOKEN|APIKEY|CREDENTIAL|BEARER)$/i;
// AUTHORIZATION: the HTTP header as curl -v / raw request dumps print it —
// `Authorization: Bearer <token>` — carries the whole credential as its value.
const SECRET_KEY_EXACT = /^(?:AUTH|(?:PROXY-)?AUTHORIZATION|SESSION|(?:SET-)?COOKIE)$/i;
const JOINED_KEY = /^(?:private|access|secret|signing|encryption)key$/;
// On its own PWD is the shell's working directory; DB_PWD is a password.
const SEPARATED_PWD = /[A-Za-z0-9][_-]pwd$/i;
// Camel case joins the words that separators split. Only the last word says
// what the value is: clientSecret holds a secret, tokenCount a number. Other
// ...Key names mostly identify rows and caches, so those stay readable.
const CAMEL_CASE_KEY = /(?:Password|Passwd|Passphrase|Pwd|Secret|Token|Credential|(?:[Aa]pi|API|[Pp]rivate|[Aa]ccess|[Ss]ecret|[Ss]igning|[Ee]ncryption)Key)$/;

// Names written as two words. The patterns using these mix case-sensitive
// parts, so spell out both cases instead of ignoring case throughout.
const bothCases = word => word.replace(/[a-z]/g, letter => `[${letter.toUpperCase()}${letter}]`);
const SPACED_KEY = String.raw`_*(?:${['api', 'private', 'access', 'secret'].map(bothCases).join('|')})[ \t]{1,4}${bothCases('key')}_*`;
export const KEY_NAME = String.raw`(?:${SPACED_KEY}|[A-Za-z_][A-Za-z0-9_.-]*)`;
const CREDENTIAL_SHAPED = new RegExp(String.raw`(?:^|\.)(?:pwd|sid)$|^(?:jsessionid|phpsessid|${SPACED_KEY})$`, 'i');

// Markdown's __name__ emphasis reads as part of the name.
const withoutEmphasis = key => key.replace(/^_+|(?<!_)_+$/g, '');

function separatedSecretKey(key) {
  key = key.replace(/^_+(?=(?:auth|session|cookie)$)/i, '');
  const segments = key.split(/[_.-]+/).filter(Boolean);
  const hasKeySuffix = segments.length > 1 && /^KEY$/i.test(segments.at(-1));
  return SECRET_KEY_EXACT.test(key) || hasKeySuffix || SEPARATED_PWD.test(withoutEmphasis(key)) ||
    segments.some(segment => SECRET_KEY_SEGMENT.test(segment)
      || ((segment === segment.toLowerCase() || segment === segment.toUpperCase()) && JOINED_KEY.test(segment.toLowerCase())));
}

// These also name something ordinary: a folder, a page section, a menu
// shortcut. Their value decides, in chat as well as in rooms. In password.pwd
// another part of the name already settles it.
export function credentialShapedKey(key) {
  return CREDENTIAL_SHAPED.test(withoutEmphasis(key)) && !separatedSecretKey(key);
}

// Code spells its variables this way, so an unquoted value is usually an
// expression or a type. A quoted value is as secret as client_secret's.
export function camelCaseKey(key) {
  return CAMEL_CASE_KEY.test(withoutEmphasis(key)) && !separatedSecretKey(key);
}

export function isSecretKey(key) {
  return separatedSecretKey(key) || camelCaseKey(key) || credentialShapedKey(key);
}

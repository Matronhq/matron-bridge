import { describe, expect, it } from 'vitest';
import { createPublishRedactor } from '../lib/redact.js';

const SECRET = ['demo', 'Value', '42'].join('');
const variants = [
  `"Authorization:" Digest username="demo", response="${SECRET}", nonce="tail"`,
  `'Proxy-Authorization:' Digest username="demo", response="${SECRET}"`,
  `"authorization:" AWS4-HMAC-SHA256 Credential=demo, Signature=${SECRET}`,
  `"Authorization:"   Custom a = b, extra='${SECRET}'`,
];

describe.each([false, true])('a quoted Authorization label (room %s)', roomText => {
  const redact = createPublishRedactor({ env: {}, roomText });
  it.each(variants)('masks every field after %s', text => {
    const safe = redact(`${text}\nordinary next line`);
    expect(safe).not.toContain(SECRET);
    expect(safe).toContain('\nordinary next line');
    const json = JSON.parse(redact(JSON.stringify({ body: `${text}\nordinary next line`, next: 'outer ordinary' })));
    expect(json.body).not.toContain(SECRET);
    expect(json.body).toContain('\nordinary next line');
    expect(json.next).toBe('outer ordinary');
  });
});

it.each([
  '"Authorization:" is a label, and this = that; stays "too"',
  'The "Authorization:" header names a scheme, then its fields',
])('keeps room prose after the label: %s', text => {
  const redact = createPublishRedactor({ env: {}, roomText: true });
  expect(redact(text)).toBe(text);
  expect(JSON.parse(redact(JSON.stringify({ text }))).text).toBe(text);
});

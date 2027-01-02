import { describe, expect, it } from 'vitest';
import { createPublishRedactor } from '../lib/redact.js';

const SECRET = ['demo', 'Value', '42'].join('');
const modes = [false, true].flatMap(roomText => {
  const redact = createPublishRedactor({ env: {}, roomText });
  const name = roomText ? 'room' : 'chat';
  return [
    [name, redact],
    [`${name} JSON`, text => JSON.parse(redact(JSON.stringify({ body: text, next: 'outer ordinary' }))).body],
  ];
});

// A log viewer often shortens each record, so its braces never close.
const record = (index, { password = 'short', cut = true } = {}) =>
  `${index} {"kind": "step", "name": "row${index}", "args": {"id": "a${index}", "user": {"password": "${password}"}, "done": ${cut ? 'tr' : 'true}}'}`;

describe.each(modes)('records cut off inside a JSON object (%s)', (mode, redact) => {
  it.each([4, 60, 400])('checks %s cut-off records', count => {
    const text = Array.from({ length: count }, (_, index) => record(index, { password: SECRET })).join('\n');
    const safe = redact(text);
    expect(safe).not.toContain(SECRET);
    expect(safe.split('[REDACTED:')).toHaveLength(count + 1);
    expect(safe).toContain(`${count - 1} {"kind": "step", "name": "row${count - 1}"`);
  });

  it('checks complete records between cut-off ones', () => {
    const text = Array.from({ length: 90 }, (_, index) => record(index, { password: SECRET, cut: index % 3 === 0 })).join('\n');
    const safe = redact(text);
    expect(safe).not.toContain(SECRET);
    expect(safe.match(/"done": true\}\}/g)).toHaveLength(60);
  });

  it.each([
    ['unclosed brackets', '{"a": [', 400], ['brackets closed in the wrong order', '{"a": [1}, ', 400],
    ['a quote left open on each line', '{"a": {"b": "c\n', 400], ['unclosed brackets in prose', 'see [the {list ', 400],
  ])('checks text with %s', (_name, unit, count) => {
    const safe = redact(`${unit.repeat(count)}\npassword: ${SECRET}`);
    expect(safe).not.toContain(SECRET);
    expect(safe.startsWith(unit.repeat(2))).toBe(true);
  });
});

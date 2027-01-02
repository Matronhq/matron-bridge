import { describe, expect, it } from 'vitest';
import { createPublishRedactor } from '../lib/redact.js';

const SECRET = ['Fixture', 'Secret', '99'].join('');

describe.each([false, true])('session usage lines (room %s)', roomText => {
  const redact = createPublishRedactor({ env: {}, roomText });
  it.each([
    'Session: 45%',
    'session: 45% used, resets 14:00',
    'Session: 7.5% used (resets in 2h13m)',
    '5h session: 62% used · week: 41% used',
    'Session: 870k/1m 87%',
    'Session: 870k/1m (87%)',
    'session: 3/8 tasks, 45% done',
    'Week (all): 12% · Session: 45%, resets 18:59 UTC',
  ])('keeps %s', text => {
    expect(redact(`${text}\nordinary next line`)).toBe(`${text}\nordinary next line`);
    expect(JSON.parse(redact(JSON.stringify({ text }))).text).toBe(text);
  });

  it.each([
    `session: 45%${SECRET}`, `session: 45% ${SECRET}`, `session: 3/${SECRET}`, `session: 870k/1m ${SECRET}`,
    `Session: 45% used, auth: ${SECRET}`, `session: 45%;token=${SECRET}`, `session: 45%2F${SECRET}`,
  ])('still masks the credential in %s', text => {
    expect(redact(text)).not.toContain(SECRET);
    expect(redact(JSON.stringify({ text }))).not.toContain(SECRET);
  });
});

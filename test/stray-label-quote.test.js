import { describe, expect, it } from 'vitest';
import { createPublishRedactor } from '../lib/redact.js';

describe.each([false, true])('stray label quotes (room %s)', roomText => {
  const redact = createPublishRedactor({ env: {}, roomText });
  it.each(['token', 'password', 'secret'])(
    'keeps prose beyond a stray quote after %s', key => {
      for (const quote of ['"', "'"]) {
        const text = `${key}:${quote}ordinary prose on this line\n\nIndependent paragraph.\nA later ${quote}quoted${quote} word.`;
        const safe = redact(text);
        expect(safe).toContain('\n\nIndependent paragraph.');
        const json = JSON.parse(redact(JSON.stringify({ body: text, next: 'ordinary' })));
        expect(json.body).toContain('\n\nIndependent paragraph.');
        expect(json.next).toBe('ordinary');
      }
    });
  it('still protects an explicit multiline assignment', () => {
    const text = 'token="first-line\nfixture-data\nlast-line"';
    expect(redact(text)).not.toMatch(/first-line|fixture-data|last-line/);
  });
});

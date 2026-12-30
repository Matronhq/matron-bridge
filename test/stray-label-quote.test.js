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
  it.each(['"', "'"])('bounds a stray quote before a long prose passage %s', quote => {
    const text = `token:${quote}ordinary prose starts here\n${'More ordinary prose remains readable.\n'.repeat(50)}A later ${quote}word${quote}.`;
    for (const input of [text, JSON.stringify({ body: text, next: 'ordinary' })]) {
      const safe = redact(input);
      const body = input === text ? safe : JSON.parse(safe).body;
      expect(body.split('More ordinary prose remains readable.').length - 1).toBeGreaterThanOrEqual(48);
    }
  });
  it('still protects an explicit multiline assignment', () => {
    const text = 'token="first-line\nfixture-data\nlast-line"';
    expect(redact(text)).not.toMatch(/first-line|fixture-data|last-line/);
  });
});

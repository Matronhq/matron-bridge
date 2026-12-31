import { describe, expect, it } from 'vitest';
import { createPublishRedactor } from '../lib/redact.js';
import { declaredNextLineCases } from './fixtures/redaction-text.js';

describe.each([false, true])('declared JSON continuation values (room %s)', roomText => {
  const redact = createPublishRedactor({ env: {}, roomText });
  it.each(declaredNextLineCases)('protects a plain-word next-line value: $text', ({ text, secret }) => {
    let input = text + '\nThe following line stays visible.';
    for (let depth = 0; depth < 3; depth++) {
      input = JSON.stringify({ body: input, next: 'ordinary' });
      const safe = redact(input);
      expect(safe).not.toContain(secret);
      expect(safe).toContain('The following line stays visible.');
      expect(JSON.parse(safe).next).toBe('ordinary');
    }
  });
  it.each(['password:', 'DB_PASSWORD=', 'api_key:'])('preserves multiword prose following %s', label => {
    for (const gap of [' \n', '\n\n  ']) {
      let input = label + gap + 'The next line is prose';
      expect(redact(input)).toBe(input);
      for (let depth = 0; depth < 3; depth++) {
        input = JSON.stringify({ body: input, next: 'ordinary' });
        expect(redact(input)).toBe(input);
      }
    }
  });
  it.each(['password:', 'DB_PASSWORD=', 'api_key:'])('bounds the plain word after many blank lines: %s', label => {
    const text = JSON.stringify({ body: label + '\n \t'.repeat(600) + '\nfixtureletters\nThe following line stays visible.', next: 'ordinary' });
    const safe = redact(text);
    expect(safe).not.toContain('fixtureletters');
    expect(safe).toContain('The following line stays visible.');
    expect(JSON.parse(safe).next).toBe('ordinary');
  });
  it('checks repeated blank declared lines without rescanning the field', () => {
    const text = JSON.stringify({ body: 'password:\n  \n'.repeat(4096) + 'fixtureletters' });
    const started = performance.now();
    expect(redact(text)).not.toContain('fixtureletters');
    expect(performance.now() - started).toBeLessThan(1500);
  });
});

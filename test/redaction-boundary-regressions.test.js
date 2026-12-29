import { describe, expect, it } from 'vitest';
import { createPublishRedactor } from '../lib/redact.js';
import { boundaryRegressionCases, STRUCTURED_SECRET } from './fixtures/redaction-text.js';

describe.each([false, true])('credential boundaries (room %s)', roomText => {
  const redact = createPublishRedactor({ env: {}, roomText });
  it.each(boundaryRegressionCases)('protects $label', ({ text, secrets = [STRUCTURED_SECRET] }) => {
    const safe = redact(text);
    for (const value of secrets) expect(safe).not.toContain(value);
    if (text.startsWith('{')) expect(JSON.parse(safe).next).toBe('outer ordinary');
  });
  it('preserves a JSON document after an enclosing assignment ends', () => {
    const safe = redact('PASSWORD=before[123]TailFixture99\n{"next":"ordinary"}');
    expect(safe).not.toMatch(/before|TailFixture99/);
    expect(safe).toContain('\n{"next":"ordinary"}');
  });
  it.each(["'Authorization:'FixtureSecret99", "'Authorization: Bearer 'FixtureSecret99", "'Authorization: Bearer 'Fixture'Joined99'", '"Cookie: sid="FixtureSecret99', "'Authorization: Digest 'Fixture\"Joined99\""])(
    'checks the complete header word %s', header => {
      const safe = redact(`curl -H ${header} https://example.com/`);
      expect(safe).not.toMatch(/Fixture|Joined99/);
      expect(safe).toMatch(/['"] https:\/\/example\.com\/$/);
    });
  it('bounds repeated fragments inside one credential', () => {
    const text = 'PASSWORD=prefix' + '[123]TailFixture99'.repeat(1000);
    let safe;
    try { safe = redact(text); }
    catch (error) { expect(error.message).toMatch(/work limit/); return; }
    expect(safe).not.toContain('TailFixture99');
  });
});

it.each(['token', 'password', 'secret'])('keeps chat strict for a quoted %s passphrase label', key => {
  const redact = createPublishRedactor({ env: {} });
  for (const quote of ['', '"']) {
    const text = `"${key}:" ${quote}ordinary fixture phrase${quote}`;
    for (const input of [text, JSON.stringify({ body: text, next: 'ordinary' })]) {
      expect(redact(input)).not.toContain('ordinary fixture phrase');
    }
  }
});

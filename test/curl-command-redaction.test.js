import { describe, expect, it } from 'vitest';
import { createPublishRedactor } from '../lib/redact.js';

describe.each([false, true])('curl command boundaries (room %s)', roomText => {
  const redact = createPublishRedactor({ env: {}, roomText });
  it.each(['-HUpgrade-Insecure-Requests:1', '-HUser-Agent:fixture', '-dUser:value', '-XUser:value', '-oUser:value', '-AUser:value'])(
    'keeps the argument owned by %s', option => {
      const text = `curl ${option} https://example.com/`;
      for (const input of [text, JSON.stringify({ body: text, next: 'ordinary' })]) expect(redact(input)).toBe(input);
    });
  it.each([';', '&&', '||', '|', ')', '\n'])(
    'stops credential options at a command boundary %j', separator => {
      const text = `curl -I https://example.com/${separator} echo -u alice:fixtureletters`;
      expect(redact(text)).toBe(text);
    });
  it('retains complete quoted login values containing shell separators', () => {
    const text = `curl -u 'alice:fixture;with|parts' https://example.com/`;
    expect(redact(text)).not.toContain('fixture;with|parts');
    expect(redact(text)).toContain(' https://example.com/');
  });
});

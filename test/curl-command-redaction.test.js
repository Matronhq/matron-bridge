import { describe, expect, it } from 'vitest';
import { createPublishRedactor } from '../lib/redact.js';
import { redactProtocolSecrets } from '../lib/protocol-secret-redaction.js';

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
  it.each(['--verbose', '--silent', '--insecure', '--compressed', '--data=ordinary', '--data=', '2> output.txt'])(
    'keeps a real end-of-options marker after %s', option => {
      const text = `curl ${option} -- -u alice:fixtureletters https://example.com/`;
      for (const input of [text, JSON.stringify({ body: text, next: 'ordinary' })]) expect(redact(input)).toBe(input);
    });
  it.each([';', '&&', '||', '|', '\n'])(
    'keeps real separators after a substitution %j', separator => {
      const text = `curl $(printf x) https://example.com/${separator} echo -u alice:fixtureletters`;
      for (const input of [text, JSON.stringify({ body: text, next: 'ordinary' })]) expect(redact(input)).toBe(input);
    });
  it('keeps prose outside a Markdown command', () => {
    const text = '`curl -I https://example.com/` then `echo -u alice:fixtureletters`';
    for (const input of [text, JSON.stringify({ body: text, next: 'ordinary' })]) expect(redact(input)).toBe(input);
  });
  it.each(['sudo ', '/usr/bin/', 'env A=1 ', 'time '])('keeps unrelated spans after %s', prefix => {
    const text = `Run \`${prefix}curl -- x\` then \`echo -u alice:fixtureletters\` to check.`;
    for (const input of [text, JSON.stringify({ body: text, next: 'ordinary' })]) expect(redact(input)).toBe(input);
  });
  it('retains complete quoted login values containing shell separators', () => {
    const text = `curl -u 'alice:fixture;with|parts' https://example.com/`;
    expect(redact(text)).not.toContain('fixture;with|parts');
    expect(redact(text)).toContain(' https://example.com/');
  });
});


it.each(['redirections', 'substitutions', 'backticks', 'process substitutions', 'nested substitutions', 'nested process substitutions'])(
  'scans large curl %s without repeated suffix work', family => {
    const text = family.startsWith('nested ')
      ? (family === 'nested substitutions' ? 'curl $(' : 'curl <(').repeat(4096) + 'curl -u alice:fixtureletters https://example.com/' + ')'.repeat(4096)
      : (family === 'redirections'
        ? 'curl 2>&1 --data -- -u alice:fixtureletters https://example.com/; '
        : family === 'backticks' ? 'curl `printf x` -u alice:fixtureletters https://example.com/; '
        : family === 'process substitutions' ? 'curl <(printf x) -u alice:fixtureletters https://example.com/; '
        : 'curl $(printf x) -u alice:fixtureletters https://example.com/; ').repeat(1200);
    const started = performance.now();
    const safe = redactProtocolSecrets(text, () => 'fixture');
    expect(performance.now() - started).toBeLessThan(1500);
    expect(safe).not.toContain('fixtureletters');
  });

it('scans many independent Markdown commands without rescanning their suffixes', () => {
  const text = 'Run `sudo curl -- x` then `curl -u alice:fixtureletters https://example.com/` to check. '.repeat(1500);
  const started = performance.now();
  const safe = redactProtocolSecrets(text, () => 'fixture');
  expect(performance.now() - started).toBeLessThan(1500);
  expect(safe).not.toContain('fixtureletters');
});

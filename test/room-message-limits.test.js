import { describe, expect, it } from 'vitest';
import { federatedMessageLimit } from '../lib/room-message-limits.js';

describe('federated room message limit', () => {
  it.each(['\n', '\r\n', '\r', '\v', '\f', '\u0085', '\u2028', '\u2029'])('counts %j as a line break', (lineBreak) => {
    expect(federatedMessageLimit(Array(300).fill('a').join(lineBreak))).toBeNull();
    expect(federatedMessageLimit(Array(301).fill('a').join(lineBreak))).toBe('That message is too long: over 300 lines.');
  });

  it('measures characters after hidden ones are gone', () => {
    expect(federatedMessageLimit('a'.repeat(16000) + '\u200b')).toBeNull();
    expect(federatedMessageLimit('a'.repeat(16001))).toBe('That message is too long: over 16,000 characters.');
  });
});

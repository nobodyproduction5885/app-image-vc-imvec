import { describe, expect, it } from 'vitest';

import { isHash, parseHash } from '../src';

const validHash = `sha256:${'a'.repeat(64)}`;

describe('content hash validation', () => {
  it('accepts a canonical lowercase SHA-256 identifier', () => {
    expect(isHash(validHash)).toBe(true);
    expect(parseHash(validHash)).toBe(validHash);
  });

  it.each([
    '',
    'sha256:',
    `sha256:${'a'.repeat(63)}`,
    `sha256:${'a'.repeat(65)}`,
    `sha256:${'A'.repeat(64)}`,
    `sha256:${'g'.repeat(64)}`,
    `sha256:${'a'.repeat(60)}../x`,
    `sha256:${'a'.repeat(60)}\\..\\x`,
    `md5:${'a'.repeat(64)}`,
  ])('rejects malformed hash %j', (value) => {
    expect(isHash(value)).toBe(false);
    expect(() => parseHash(value)).toThrow(/SHA-256 content hash/);
  });
});

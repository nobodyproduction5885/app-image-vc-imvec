import { describe, expect, it } from 'vitest';

import { LruCache } from '../src';

describe('LruCache', () => {
  it('evicts least recently used entries', () => {
    const cache = new LruCache<string, number>(2);
    cache.set('a', 1);
    cache.set('b', 2);
    expect(cache.size).toBe(2);
    cache.get('a');
    cache.set('c', 3);
    expect(cache.has('b')).toBe(false);
    expect(cache.get('a')).toBe(1);
  });
});

/** Simple map-based LRU cache keeping most recently accessed entries. */
export class LruCache<K, V> {
  private readonly map = new Map<K, V>();

  constructor(private readonly capacity: number) {
    if (capacity <= 0) throw new Error('LRU capacity must be > 0');
  }

  /**
   * Retrieve a cached value and promote it to the most recently used position.
   *
   * @param key - Lookup key.
   * @returns The cached value, or `undefined` when absent.
   */
  get(key: K): V | undefined {
    const value = this.map.get(key);
    if (value === undefined) return undefined;
    // mark as recently used
    this.map.delete(key);
    this.map.set(key, value);
    return value;
  }

  /**
   * Store a value and evict the least recently used entry when capacity is exceeded.
   *
   * @param key - Entry key.
   * @param value - Value to cache.
   */
  set(key: K, value: V): void {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, value);
    if (this.map.size > this.capacity) {
      const oldest = this.map.keys().next();
      if (!oldest.done) this.map.delete(oldest.value);
    }
  }

  /** Remove an entry from the cache. */
  delete(key: K): void {
    this.map.delete(key);
  }

  /** Clear the cache of all entries. */
  clear(): void {
    this.map.clear();
  }

  /** Determine whether a key is currently cached. */
  has(key: K): boolean {
    return this.map.has(key);
  }

  /** Current number of cached entries. */
  get size(): number {
    return this.map.size;
  }
}

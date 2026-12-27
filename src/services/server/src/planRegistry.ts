import type { Plan, RenderTarget, Renderer } from '@imagevc/engine';

export interface PlanRegistryOptions {
  /** Milliseconds a plan entry remains valid after its last access (default 10 minutes). */
  ttlMs?: number;
  /** Maximum number of plan entries kept in memory (default 256). */
  maxEntries?: number;
  /** Dependency injection hook used in tests to control perceived time. */
  clock?: () => number;
  /** Optional observer notified about cache lifecycle events. */
  observer?: PlanRegistryObserver;
}

export type PlanEvictionReason = 'expired' | 'capacity' | 'manual';

export type PlanRefreshMode = 'set' | 'hit' | 'manual';

export interface PlanRegistryObserver {
  onInsert?(planHash: string): void;
  onRefresh?(planHash: string, mode: PlanRefreshMode): void;
  onHit?(planHash: string): void;
  onMiss?(planHash: string): void;
  onEvict?(planHash: string, reason: PlanEvictionReason): void;
  onSweep?(expiredEntries: number): void;
}

interface LruNode {
  key: string;
  newer: LruNode | undefined;
  older: LruNode | undefined;
}

interface StoredEntry {
  plan: Plan;
  target: RenderTarget;
  expiresAt: number;
  createdAt: number;
  lastAccessedAt: number;
  node: LruNode;
  heapIndex: number;
}

const DEFAULT_TTL_MS = 10 * 60 * 1000;
const DEFAULT_MAX_ENTRIES = 256;

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

export interface StoredPlan {
  plan: Plan;
  target: RenderTarget;
}

export interface PlanRegistrySnapshot {
  size: number;
  capacity: number;
  ttlMs: number;
  /** Milliseconds until the next entry expires, if any entries are cached. */
  nextExpiryInMs?: number;
}

export interface PlanRegistryInspection {
  planHash: string;
  target: RenderTarget;
  ttlMs: number;
  createdAt: number;
  lastAccessedAt: number;
  expiresAt: number;
  expiresInMs: number;
}

export interface PlanRegistryDumpEntry {
  plan: Plan;
  target: RenderTarget;
  createdAt: number;
  lastAccessedAt: number;
  expiresAt: number;
}

/**
 * In-memory LRU cache tracking warmed plans keyed by their hash.
 *
 * The registry keeps a min-heap for expirations and a doubly-linked list for
 * recency so we can maintain predictable eviction characteristics.
 */
/**
 * Manages the in-memory cache of compiled plans and tracks lifecycle events.
 */
export class PlanRegistry {
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly clock: () => number;
  private readonly entries = new Map<string, StoredEntry>();
  private readonly expiryQueue: StoredEntry[] = [];
  private readonly observer: PlanRegistryObserver | undefined;
  private newest: LruNode | undefined;
  private oldest: LruNode | undefined;

  constructor(
    private readonly renderer: Renderer,
    options: PlanRegistryOptions = {},
  ) {
    const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    if (!isFiniteNumber(ttlMs) || ttlMs <= 0) {
      throw new Error('PlanRegistry ttlMs must be a positive number');
    }

    const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
    if (!Number.isInteger(maxEntries) || maxEntries <= 0) {
      throw new Error('PlanRegistry maxEntries must be a positive integer');
    }

    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
    this.clock = options.clock ?? Date.now;
    this.observer = options.observer;
  }

  /**
   * Insert or refresh a warmed plan entry, evicting when capacity is exceeded.
   *
   * @param plan - Compiled plan to cache for future tile requests.
   * @param target - Normalized render target paired with the plan.
   */
  set(plan: Plan, target: RenderTarget): void {
    const now = this.clock();
    this.pruneExpired(now);
    const key = plan.hash;
    const expiresAt = now + this.ttlMs;
    const existing = this.entries.get(key);

    if (existing) {
      existing.plan = plan;
      existing.target = target;
      this.updateExpiry(existing, expiresAt);
      existing.lastAccessedAt = now;
      this.touch(existing.node);
      this.observer?.onRefresh?.(key, 'set');
      return;
    }

    const node: LruNode = { key, newer: undefined, older: undefined };
    this.attachToFront(node);
    const entry: StoredEntry = {
      plan,
      target,
      expiresAt,
      createdAt: now,
      lastAccessedAt: now,
      node,
      heapIndex: -1,
    };
    this.entries.set(key, entry);
    this.addToQueue(entry);
    this.observer?.onInsert?.(key);
    this.enforceCapacity();
  }

  /**
   * Retrieve a cached plan, extending its TTL when still valid.
   *
   * @param planHash - Hash derived from manifest compilation.
   */
  get(planHash: string): StoredPlan | undefined {
    const now = this.clock();
    this.pruneExpired(now);
    const entry = this.entries.get(planHash);
    if (!entry) {
      this.observer?.onMiss?.(planHash);
      return undefined;
    }

    if (entry.expiresAt <= now) {
      this.observer?.onMiss?.(planHash);
      this.evict(planHash, 'expired');
      return undefined;
    }

    this.updateExpiry(entry, now + this.ttlMs);
    entry.lastAccessedAt = now;
    this.touch(entry.node);
    this.observer?.onRefresh?.(planHash, 'hit');
    this.observer?.onHit?.(planHash);
    return { plan: entry.plan, target: entry.target };
  }

  /**
   * Extend the TTL of a cached plan entry without triggering renderer work.
   */
  refresh(planHash: string): PlanRegistryInspection | undefined {
    const now = this.clock();
    this.pruneExpired(now);
    const entry = this.entries.get(planHash);
    if (!entry) {
      return undefined;
    }

    if (entry.expiresAt <= now) {
      this.evict(planHash, 'expired');
      return undefined;
    }

    this.updateExpiry(entry, now + this.ttlMs);
    entry.lastAccessedAt = now;
    this.touch(entry.node);
    this.observer?.onRefresh?.(planHash, 'manual');
    return this.describeEntry(entry, now);
  }

  /** Remove a specific plan entry by hash, returning whether removal occurred. */
  delete(planHash: string): boolean {
    return this.evict(planHash, 'manual');
  }

  /** Purge all cached plans and reset eviction metadata. */
  clear(): void {
    if (this.entries.size > 0) {
      for (const key of Array.from(this.entries.keys())) {
        this.evict(key, 'manual');
      }
    }
    this.expiryQueue.length = 0;
    this.newest = undefined;
    this.oldest = undefined;
  }

  /** Remove expired entries without servicing an active request. */
  sweep(): void {
    this.pruneExpired(this.clock());
  }

  /** Current number of cached plan entries. */
  get size(): number {
    return this.entries.size;
  }

  /** Maximum number of cached plan entries. */
  get capacity(): number {
    return this.maxEntries;
  }

  /** Configured TTL used to determine plan expiry in milliseconds. */
  get ttl(): number {
    return this.ttlMs;
  }

  /**
   * Capture a lightweight snapshot for logging and observability.
   *
   * @returns Summary of cache pressure and next eviction timing.
   */
  snapshot(): PlanRegistrySnapshot {
    const now = this.clock();
    const nextExpiry = this.expiryQueue[0]?.expiresAt;
    return {
      size: this.entries.size,
      capacity: this.maxEntries,
      ttlMs: this.ttlMs,
      ...(nextExpiry === undefined ? {} : { nextExpiryInMs: Math.max(0, nextExpiry - now) }),
    };
  }

  /**
   * Return inspection metadata for a cached plan entry when present.
   */
  inspect(planHash: string): PlanRegistryInspection | undefined {
    const now = this.clock();
    this.pruneExpired(now);
    const entry = this.entries.get(planHash);
    if (!entry) return undefined;
    return this.describeEntry(entry, now);
  }

  /**
   * List inspection metadata for all cached plan entries ordered by most recent access.
   */
  list(): PlanRegistryInspection[] {
    const now = this.clock();
    this.pruneExpired(now);
    const results: PlanRegistryInspection[] = [];
    const seen = new Set<string>();
    let node = this.newest;
    while (node && !seen.has(node.key)) {
      seen.add(node.key);
      const entry = this.entries.get(node.key);
      if (entry) {
        results.push(this.describeEntry(entry, now));
      }
      node = node.older;
    }
    return results;
  }

  /**
   * Capture the raw persisted entries without mutating TTLs or access metadata.
   */
  dump(): PlanRegistryDumpEntry[] {
    return [...this.entries.values()].map((entry) => ({
      plan: entry.plan,
      target: entry.target,
      createdAt: entry.createdAt,
      lastAccessedAt: entry.lastAccessedAt,
      expiresAt: entry.expiresAt,
    }));
  }

  /**
   * Restore entries from a persisted snapshot. Expired entries are ignored.
   *
   * @returns Number of entries hydrated into the registry.
   */
  restore(entries: readonly PlanRegistryDumpEntry[]): number {
    const now = this.clock();
    let restored = 0;
    for (const entry of entries) {
      if (entry.expiresAt <= now) continue;
      const key = entry.plan.hash;
      if (!key || this.entries.has(key)) continue;
      const node: LruNode = { key, newer: undefined, older: undefined };
      this.attachToFront(node);
      const stored: StoredEntry = {
        plan: entry.plan,
        target: entry.target,
        createdAt: entry.createdAt,
        lastAccessedAt: entry.lastAccessedAt,
        expiresAt: entry.expiresAt,
        node,
        heapIndex: -1,
      };
      this.entries.set(key, stored);
      this.addToQueue(stored);
      restored += 1;
    }
    if (restored > 0) {
      this.enforceCapacity();
    }
    return restored;
  }

  private pruneExpired(now: number): void {
    let expired = 0;
    while (this.expiryQueue.length > 0) {
      const entry = this.expiryQueue[0]!;
      if (entry.expiresAt > now) break;
      expired += 1;
      if (!this.evict(entry.plan.hash, 'expired')) {
        this.removeFromQueue(entry);
      }
    }
    if (expired > 0) {
      this.observer?.onSweep?.(expired);
    }
  }

  private enforceCapacity(): void {
    while (this.entries.size > this.maxEntries && this.oldest) {
      this.evict(this.oldest.key, 'capacity');
    }
  }

  private evict(planHash: string, reason: PlanEvictionReason): boolean {
    const entry = this.entries.get(planHash);
    if (!entry) return false;
    this.entries.delete(planHash);
    this.removeFromQueue(entry);
    this.detach(entry.node);
    if (typeof this.renderer.purge === 'function') {
      this.renderer.purge(planHash);
    }
    this.observer?.onEvict?.(planHash, reason);
    return true;
  }

  private addToQueue(entry: StoredEntry): void {
    entry.heapIndex = this.expiryQueue.length;
    this.expiryQueue.push(entry);
    this.heapifyUp(entry.heapIndex);
  }

  private updateExpiry(entry: StoredEntry, expiresAt: number): void {
    entry.expiresAt = expiresAt;
    if (entry.heapIndex < 0) {
      this.addToQueue(entry);
      return;
    }
    this.heapifyDown(entry.heapIndex);
    this.heapifyUp(entry.heapIndex);
  }

  private removeFromQueue(entry: StoredEntry): void {
    const index = entry.heapIndex;
    if (index < 0) return;

    const lastIndex = this.expiryQueue.length - 1;
    if (index === lastIndex) {
      this.expiryQueue.pop();
    } else {
      const last = this.expiryQueue.pop()!;
      this.expiryQueue[index] = last;
      last.heapIndex = index;
      this.heapifyDown(index);
      this.heapifyUp(index);
    }

    entry.heapIndex = -1;
  }

  private attachToFront(node: LruNode): void {
    node.newer = undefined;
    node.older = undefined;
    if (!this.newest) {
      this.newest = node;
      this.oldest = node;
      return;
    }
    node.older = this.newest;
    this.newest.newer = node;
    this.newest = node;
  }

  private touch(node: LruNode): void {
    if (this.newest === node) return;
    this.detach(node);
    this.attachToFront(node);
  }

  private detach(node: LruNode): void {
    if (node.older) {
      node.older.newer = node.newer;
    } else {
      this.oldest = node.newer;
    }
    if (node.newer) {
      node.newer.older = node.older;
    } else {
      this.newest = node.older;
    }
    node.newer = undefined;
    node.older = undefined;
  }

  private heapifyUp(index: number): void {
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      if (this.expiryQueue[parent]!.expiresAt <= this.expiryQueue[index]!.expiresAt) break;
      [this.expiryQueue[parent], this.expiryQueue[index]] = [
        this.expiryQueue[index]!,
        this.expiryQueue[parent]!,
      ];
      this.expiryQueue[parent]!.heapIndex = parent;
      this.expiryQueue[index]!.heapIndex = index;
      index = parent;
    }
  }

  private heapifyDown(index: number): void {
    const length = this.expiryQueue.length;
    while (true) {
      const left = 2 * index + 1;
      const right = 2 * index + 2;
      let smallest = index;
      if (
        left < length &&
        this.expiryQueue[left]!.expiresAt < this.expiryQueue[smallest]!.expiresAt
      ) {
        smallest = left;
      }
      if (
        right < length &&
        this.expiryQueue[right]!.expiresAt < this.expiryQueue[smallest]!.expiresAt
      ) {
        smallest = right;
      }
      if (smallest === index) break;
      [this.expiryQueue[index], this.expiryQueue[smallest]] = [
        this.expiryQueue[smallest]!,
        this.expiryQueue[index]!,
      ];
      this.expiryQueue[index]!.heapIndex = index;
      this.expiryQueue[smallest]!.heapIndex = smallest;
      index = smallest;
    }
  }

  private describeEntry(entry: StoredEntry, now: number): PlanRegistryInspection {
    return {
      planHash: entry.plan.hash,
      target: entry.target,
      ttlMs: this.ttlMs,
      createdAt: entry.createdAt,
      lastAccessedAt: entry.lastAccessedAt,
      expiresAt: entry.expiresAt,
      expiresInMs: Math.max(0, entry.expiresAt - now),
    };
  }
}

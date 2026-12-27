/**
 * Canonical JSON helpers used to produce deterministic cache keys and hashes.
 */

/** Allowed primitive types in canonical JSON values. */
export type CanonicalPrimitive = string | number | boolean | null;

/**
 * Objects that participate in canonical JSON encoding.
 *
 * Undefined values are ignored during serialization to match JSON semantics
 * and prevent non-deterministic output.
 */
export interface CanonicalObject {
  [key: string]: CanonicalValue | undefined;
}

/** Recursive JSON shape with deterministic ordering semantics. */
export type CanonicalValue = CanonicalPrimitive | CanonicalValue[] | CanonicalObject;

type PathSegment = string | number;

const describePath = (path: readonly PathSegment[]): string =>
  path.length === 0
    ? '<root>'
    : path.map((segment) => (typeof segment === 'number' ? `[${segment}]` : segment)).join('.');

const assertCanonicalValue = (
  value: unknown,
  path: readonly PathSegment[],
  seen: WeakSet<object>,
): CanonicalValue => {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return value;
  }

  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new TypeError(
        `Non-finite number is not valid canonical JSON at ${describePath(path)}: ${String(value)}`,
      );
    }
    return value;
  }

  if (Array.isArray(value)) {
    if (seen.has(value)) {
      throw new TypeError(`Circular reference detected in canonical JSON at ${describePath(path)}`);
    }
    seen.add(value);
    const result = value.map((element, index) =>
      assertCanonicalValue(element, [...path, index], seen),
    );
    seen.delete(value);
    return result;
  }

  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const normalized: CanonicalObject = {};
    if (seen.has(record)) {
      throw new TypeError(`Circular reference detected in canonical JSON at ${describePath(path)}`);
    }
    seen.add(record);

    for (const key of Object.keys(record)) {
      const entry = record[key];
      if (entry === undefined) {
        continue;
      }

      normalized[key] = assertCanonicalValue(entry, [...path, key], seen);
    }

    seen.delete(record);

    return normalized;
  }

  throw new TypeError(
    `Unsupported value type in canonical JSON at ${describePath(path)}: ${String(value)}`,
  );
};

const normalizeCanonicalValue = (value: CanonicalValue): CanonicalValue => {
  if (Array.isArray(value)) {
    return value.map((element) => normalizeCanonicalValue(element));
  }

  if (value && typeof value === 'object') {
    return Object.keys(value)
      .sort()
      .reduce<CanonicalObject>((acc, key) => {
        const entry = value[key];
        if (entry !== undefined) {
          acc[key] = normalizeCanonicalValue(entry);
        }
        return acc;
      }, {});
  }

  return value;
};

/**
 * Produce a deterministic JSON string for caching/hashing.
 *
 * Objects are recursively sorted by key while arrays preserve their ordering.
 * Non-finite numbers and unsupported runtime values (such as functions or
 * symbols) produce descriptive errors so distinct invalid inputs cannot
 * collapse to the same JSON representation.
 */
export const canonical = (value: CanonicalValue): string => {
  const validated = assertCanonicalValue(value, [], new WeakSet());
  const normalized = normalizeCanonicalValue(validated);
  return JSON.stringify(normalized);
};

/**
 * Normalize a canonical value by sorting object keys recursively.
 *
 * This helper is exposed for advanced scenarios that need to compare canonical
 * structures without converting them to strings.
 */
export const normalizeCanonical = (value: CanonicalValue): CanonicalValue =>
  normalizeCanonicalValue(assertCanonicalValue(value, [], new WeakSet()));

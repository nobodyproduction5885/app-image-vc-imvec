/**
 * Canonical JSON helpers used to produce deterministic cache keys and hashes.
 */
const describePath = (path) =>
  path.length === 0
    ? '<root>'
    : path.map((segment) => (typeof segment === 'number' ? `[${segment}]` : segment)).join('.');
const assertCanonicalValue = (value, path, seen) => {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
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
    const record = value;
    const normalized = {};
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
const normalizeCanonicalValue = (value) => {
  if (Array.isArray(value)) {
    return value.map((element) => normalizeCanonicalValue(element));
  }
  if (value && typeof value === 'object') {
    return Object.keys(value)
      .sort()
      .reduce((acc, key) => {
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
 * Any unsupported runtime value (such as functions or symbols) produces a
 * descriptive error so calling code can surface the invalid manifest early.
 */
export const canonical = (value) => {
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
export const normalizeCanonical = (value) =>
  normalizeCanonicalValue(assertCanonicalValue(value, [], new WeakSet()));
//# sourceMappingURL=canonical.js.map

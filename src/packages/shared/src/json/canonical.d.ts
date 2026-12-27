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
/**
 * Produce a deterministic JSON string for caching/hashing.
 *
 * Objects are recursively sorted by key while arrays preserve their ordering.
 * Any unsupported runtime value (such as functions or symbols) produces a
 * descriptive error so calling code can surface the invalid manifest early.
 */

export declare const canonical: (value: CanonicalValue) => string;
/**
 * Normalize a canonical value by sorting object keys recursively.
 *
 * This helper is exposed for advanced scenarios that need to compare canonical
 * structures without converting them to strings.
 */

export declare const normalizeCanonical: (value: CanonicalValue) => CanonicalValue;

import { describe, expect, it } from 'vitest';

import { canonical, normalizeCanonical, type CanonicalValue } from '../src/json/canonical.ts';

describe('normalizeCanonical', () => {
  it('sorts object keys deeply while preserving array order', () => {
    const value: CanonicalValue = {
      beta: 1,
      alpha: {
        delta: [
          { foo: 'bar', baz: 'qux' },
          { zoo: 'keeper', animal: 'aardvark' },
        ],
        gamma: 3,
      },
    };

    const normalized = normalizeCanonical(value);

    expect(normalized).toEqual({
      alpha: {
        delta: [
          { baz: 'qux', foo: 'bar' },
          { animal: 'aardvark', zoo: 'keeper' },
        ],
        gamma: 3,
      },
      beta: 1,
    });
  });
});

describe('canonical', () => {
  it('produces deterministic strings for equivalent structures', () => {
    const first: CanonicalValue = { a: 1, b: { c: 2, d: [3, 4] } };
    const second: CanonicalValue = { b: { d: [3, 4], c: 2 }, a: 1 };

    expect(canonical(first)).toBe(canonical(second));
  });

  it('omits undefined object members to match JSON semantics', () => {
    const value = {
      visible: true,
      hidden: undefined,
      nested: {
        keep: 'yes',
        remove: undefined,
      },
    } satisfies CanonicalValue;

    expect(canonical(value)).toBe('{"nested":{"keep":"yes"},"visible":true}');
  });

  it.each([
    ['NaN', Number.NaN],
    ['positive infinity', Number.POSITIVE_INFINITY],
    ['negative infinity', Number.NEGATIVE_INFINITY],
  ])('rejects %s instead of serializing it as null', (_label, value) => {
    expect(() => canonical({ value } as CanonicalValue)).toThrow(
      /Non-finite number is not valid canonical JSON at value/,
    );
  });

  it('rejects unsupported runtime values with clear feedback', () => {
    const value = {
      ok: 'value',

      invalid: () => {},
    } as unknown as CanonicalValue;

    expect(() => canonical(value)).toThrowErrorMatchingInlineSnapshot(
      `
      [TypeError: Unsupported value type in canonical JSON at invalid: () => {
            }]
    `,
    );
  });

  it('detects circular references early', () => {
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;

    expect(() => canonical(cycle as CanonicalValue)).toThrowErrorMatchingInlineSnapshot(
      `[TypeError: Circular reference detected in canonical JSON at self]`,
    );
  });
});

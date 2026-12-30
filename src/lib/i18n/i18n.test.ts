import { describe, expect, it } from 'vitest';
import { de } from './de';
import { en } from './en';
import { resolveLang } from './index';

function collectStrings(obj: unknown, path = ''): [string, string][] {
  if (typeof obj === 'string') return [[path, obj]];
  if (typeof obj !== 'object' || obj === null) return [];
  return Object.entries(obj).flatMap(([k, v]) => collectStrings(v, path ? `${path}.${k}` : k));
}

describe('i18n', () => {
  it('has identical top-level and nested key structures in de and en', () => {
    const keys = (obj: unknown, prefix = ''): string[] => {
      if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) return [prefix];
      return Object.entries(obj)
        .flatMap(([k, v]) => keys(v, prefix ? `${prefix}.${k}` : k))
        .sort();
    };
    expect(keys(en)).toEqual(keys(de));
  });

  it('uses Swiss spelling (no ß) in all German strings', () => {
    const offenders = collectStrings(de).filter(([, value]) => value.includes('ß'));
    expect(offenders).toEqual([]);
  });

  it('resolves stored language, legacy German default, and browser fallback', () => {
    expect(resolveLang('en', 'de-CH', true)).toBe('en');
    expect(resolveLang('de', 'en-US', false)).toBe('de');
    expect(resolveLang(null, 'en-US', true)).toBe('de');
    expect(resolveLang(null, 'en-US', false)).toBe('en');
    expect(resolveLang(null, 'de-CH', false)).toBe('de');
    expect(resolveLang(null, 'fr-CH', false)).toBe('de');
  });
});

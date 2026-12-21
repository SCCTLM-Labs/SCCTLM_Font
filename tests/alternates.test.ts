import { describe, expect, it } from 'vitest';
import { alternateOf, nextAlternateName, withAlternates } from '../src/core/alternates';
import { setFileOf } from '../src/core/glyph-files';

describe('alternate characters', () => {
  it('recognises stylistic set names only', () => {
    expect(alternateOf('a.ss01')).toEqual({ base: 'a', set: 1 });
    expect(alternateOf('A.ss20')).toEqual({ base: 'A', set: 20 });
    for (const name of ['a', '.notdef', 'a.ss00', 'a.ss21', 'a.alt']) expect(alternateOf(name)).toBeNull();
  });

  it('takes the next free set, also when started from an alternate', () => {
    expect(nextAlternateName('a', ['a'])).toBe('a.ss01');
    expect(nextAlternateName('a.ss01', ['a', 'a.ss01'])).toBe('a.ss02');
    const full = Array.from({ length: 20 }, (_, i) => `a.ss${String(i + 1).padStart(2, '0')}`);
    expect(nextAlternateName('a', full)).toBeNull();
  });

  it('lists alternates after their character, in the same artboard file', () => {
    const entries = [{ glyphName: 'a' }, { glyphName: 'b' }];
    const listed = withAlternates(entries, ['a.ss02', 'z.ss01', 'a.ss01', 'a'], (_, name) => ({ glyphName: name }));
    expect(listed.map((e) => e.glyphName)).toEqual(['a', 'a.ss01', 'a.ss02', 'b']);
    expect(setFileOf('a.ss01')).toBe(setFileOf('a'));
  });
});

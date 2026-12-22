import { describe, expect, it } from 'vitest';
import { customEntryList } from '../src/core/custom-entries';

const glyph = (name: string, unicodes: number[]) => ({ name, unicodes, advanceWidth: 500, contours: [] });

describe('custom Unicode list', () => {
  it('lists drawn characters that no built-in set has', () => {
    const glyphs = {
      A: glyph('A', [65]),
      'A.ss01': glyph('A.ss01', []),
      uni00A9: glyph('uni00A9', [0xa9]),
      logo: glyph('logo', []),
    };
    const list = customEntryList(glyphs, []);
    expect(list.map((entry) => [entry.glyphName, entry.char])).toEqual([
      ['logo', ''],
      ['uni00A9', '©'],
    ]);
  });

  it('does not repeat one added in this session', () => {
    const added = { glyphName: 'uni00A9', char: '©', codepoints: [0xa9], category: 'custom' as const };
    expect(customEntryList({ uni00A9: glyph('uni00A9', [0xa9]) }, [added])).toEqual([added]);
  });
});

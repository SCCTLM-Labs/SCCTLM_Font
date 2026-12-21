import { describe, expect, it } from 'vitest';
import { glyphFilePath, groupBySetFile } from '../src/core/glyph-files';

describe('glyph set files', () => {
  it('splits glyphs by character set, per master', () => {
    expect(groupBySetFile(['A', 'aacute', 'one', 'Euro', 'b'], (n) => n)).toEqual([
      ['Latin', ['A', 'b']],
      ['TiengViet', ['aacute']],
      ['So-DauCau', ['one']],
      ['KyHieu', ['Euro']],
    ]);
    expect(glyphFilePath('E:\\Font\\', 'Bold', 'Latin')).toBe('E:/Font/artboards/Bold/Latin-Bold.ai');
  });
});

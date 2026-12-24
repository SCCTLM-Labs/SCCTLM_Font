import { describe, expect, it } from 'vitest';
import { ownerOfFile, samePath } from '../src/bridge/document-watch';
import { glyphFilePath, legacyGlyphFilePath } from '../src/core/glyph-files';

describe('ownerOfFile', () => {
  it('finds the project and master of a set file, in either slash style', () => {
    const file = glyphFilePath('E:\\Fonts\\My Font', 'Bold', 'Latin');
    expect(ownerOfFile(file)).toEqual({ root: 'E:/Fonts/My Font', master: 'Bold' });
    expect(ownerOfFile(file.replace(/\//g, '\\'))?.master).toBe('Bold');
    expect(ownerOfFile(legacyGlyphFilePath('/Users/a/Font', 'Light', 'Latin'))?.root).toBe('/Users/a/Font');
  });

  it('ignores other documents', () => {
    expect(ownerOfFile('E:\\work\\poster.ai')).toBeNull();
    expect(ownerOfFile('E:\\work\\artboards\\cover.ai')).toBeNull();
    expect(ownerOfFile('')).toBeNull();
  });

  it('compares folders the way Windows does', () => {
    expect(samePath('E:\\Fonts\\A\\', 'e:/fonts/a')).toBe(true);
    expect(samePath('E:/Fonts/A', null)).toBe(false);
  });
});

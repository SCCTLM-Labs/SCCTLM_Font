import { describe, expect, it } from 'vitest';
import { DocumentTracker, noteOwnDocumentChange, ownerOfFile, samePath } from '../src/bridge/document-watch';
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

describe('DocumentTracker', () => {
  it('reports only switches the user made', () => {
    const tracker = new DocumentTracker();
    expect(tracker.see('a')).toBe(false); // what was in front at start
    expect(tracker.see('a')).toBe(false);
    expect(tracker.see('b')).toBe(true);
    noteOwnDocumentChange();
    expect(tracker.see('c')).toBe(false); // the panel opened it
    expect(tracker.see('b')).toBe(true);
  });
});

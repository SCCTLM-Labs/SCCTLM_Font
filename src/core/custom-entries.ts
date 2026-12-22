// The "Unicode tùy chỉnh" list: what was added this session plus every drawn character that no
// built-in set lists, so nothing disappears after the panel is reopened.

import { getPresetByGlyphName, type UnicodePresetEntry } from '../data/unicode-presets';
import { alternateOf } from './alternates';
import type { UfoGlyph } from './types';

export function customEntryList(
  glyphs: Record<string, UfoGlyph>,
  added: readonly UnicodePresetEntry[],
): UnicodePresetEntry[] {
  const listed = new Set(added.map((entry) => entry.glyphName));
  const drawn = Object.keys(glyphs)
    .filter((name) => !listed.has(name) && name !== '.notdef' && !alternateOf(name) && !getPresetByGlyphName(name))
    .sort()
    .map((name): UnicodePresetEntry => {
      const codepoints = [...(glyphs[name]!.unicodes ?? [])];
      return {
        glyphName: name,
        char: codepoints.length ? String.fromCodePoint(codepoints[0]!) : '',
        codepoints,
        category: 'custom',
      };
    });
  return [...added, ...drawn];
}

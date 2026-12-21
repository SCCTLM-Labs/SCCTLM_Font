// Unicode preset tables for SCCTLM Font (Phase 2).
// - Basic Latin: A-Z, a-z (52 entries)
// - Số & Dấu câu: ASCII space, digits and punctuation (43 entries)
// - Tiếng Việt (134): 67 uppercase + 67 lowercase precomposed NFC characters
//   (12 vowels * 5 tones + Ă/Â/Ê/Ô/Ơ/Ư/Đ per case), each with an exact NFD recipe.
// - Bộ Dấu: zero-width combining marks (U+0300–U+0323 Mn set + horn U+031B + structural
//   stroke mark) and optional stacked Vietnamese compound diacritics.

export type UnicodeCategoryId =
  | 'basic-latin'
  | 'vietnamese'
  | 'dau'
  | 'digits-punctuation'
  | 'symbols'
  | 'custom';

export interface UnicodeCategory {
  id: UnicodeCategoryId;
  label: string;
}

export const UNICODE_CATEGORIES: readonly UnicodeCategory[] = [
  { id: 'basic-latin', label: 'Latin cơ bản' },
  { id: 'vietnamese', label: 'Tiếng Việt (134)' },
  { id: 'dau', label: 'Bộ Dấu' },
  { id: 'digits-punctuation', label: 'Số & Dấu câu' },
  { id: 'symbols', label: 'Ký hiệu' },
  { id: 'custom', label: 'Unicode tùy chỉnh' },
];

export interface GlyphRecipe {
  /** Base glyph name (for example "a", "A", "d"). */
  base: string;
  /** Combining mark glyph names in canonical NFD order (for example "circumflexcomb"). */
  marks: string[];
}

export interface UnicodePresetEntry {
  glyphName: string;
  char: string;
  codepoints: number[];
  category: UnicodeCategoryId;
  recipe?: GlyphRecipe;
  /** True for zero-width combining marks (advance width must be 0). */
  zeroWidth?: boolean;
  /** Unicode canonical combining class (0 for base glyphs). */
  combiningClass?: number;
}

export interface CombiningMarkSpec {
  glyphName: string;
  char: string;
  codepoints: number[];
  /** Unicode Mn codepoint; false for internal/compound marks. */
  unicodeMn: boolean;
  combiningClass: number;
  /** Anchors this mark should provide, e.g. ["_top", "top"] for base-stacking marks. */
  anchors: readonly string[];
  /** True when the mark carries a `top` anchor for mkmk stacking of a tone mark. */
  stackable?: boolean;
  /** True for optional compound marks like circumflexcomb_acutecomb. */
  compound?: boolean;
  compoundOf?: readonly [string, string];
  /** Internal structural mark (for example strokecomb for Đ/đ). */
  structural?: boolean;
}

export const BASE_ANCHOR_NAMES = ['top', 'bottom', 'horn', 'ogonek', 'stroke'] as const;
export const MARK_ANCHOR_NAMES = ['_top', '_bottom', '_horn', '_ogonek', '_stroke'] as const;

/** Base ASCII glyphs required for Vietnamese composition (lowercase + uppercase). */
export const VIETNAMESE_BASE_GLYPHS: readonly string[] = [
  'a', 'e', 'i', 'o', 'u', 'y', 'd',
  'A', 'E', 'I', 'O', 'U', 'Y', 'D',
];

export const BASIC_LATIN_PRESETS: readonly UnicodePresetEntry[] = [
  { glyphName: 'A', char: 'A', codepoints: [0x0041], category: 'basic-latin' },
  { glyphName: 'B', char: 'B', codepoints: [0x0042], category: 'basic-latin' },
  { glyphName: 'C', char: 'C', codepoints: [0x0043], category: 'basic-latin' },
  { glyphName: 'D', char: 'D', codepoints: [0x0044], category: 'basic-latin' },
  { glyphName: 'E', char: 'E', codepoints: [0x0045], category: 'basic-latin' },
  { glyphName: 'F', char: 'F', codepoints: [0x0046], category: 'basic-latin' },
  { glyphName: 'G', char: 'G', codepoints: [0x0047], category: 'basic-latin' },
  { glyphName: 'H', char: 'H', codepoints: [0x0048], category: 'basic-latin' },
  { glyphName: 'I', char: 'I', codepoints: [0x0049], category: 'basic-latin' },
  { glyphName: 'J', char: 'J', codepoints: [0x004A], category: 'basic-latin' },
  { glyphName: 'K', char: 'K', codepoints: [0x004B], category: 'basic-latin' },
  { glyphName: 'L', char: 'L', codepoints: [0x004C], category: 'basic-latin' },
  { glyphName: 'M', char: 'M', codepoints: [0x004D], category: 'basic-latin' },
  { glyphName: 'N', char: 'N', codepoints: [0x004E], category: 'basic-latin' },
  { glyphName: 'O', char: 'O', codepoints: [0x004F], category: 'basic-latin' },
  { glyphName: 'P', char: 'P', codepoints: [0x0050], category: 'basic-latin' },
  { glyphName: 'Q', char: 'Q', codepoints: [0x0051], category: 'basic-latin' },
  { glyphName: 'R', char: 'R', codepoints: [0x0052], category: 'basic-latin' },
  { glyphName: 'S', char: 'S', codepoints: [0x0053], category: 'basic-latin' },
  { glyphName: 'T', char: 'T', codepoints: [0x0054], category: 'basic-latin' },
  { glyphName: 'U', char: 'U', codepoints: [0x0055], category: 'basic-latin' },
  { glyphName: 'V', char: 'V', codepoints: [0x0056], category: 'basic-latin' },
  { glyphName: 'W', char: 'W', codepoints: [0x0057], category: 'basic-latin' },
  { glyphName: 'X', char: 'X', codepoints: [0x0058], category: 'basic-latin' },
  { glyphName: 'Y', char: 'Y', codepoints: [0x0059], category: 'basic-latin' },
  { glyphName: 'Z', char: 'Z', codepoints: [0x005A], category: 'basic-latin' },
  { glyphName: 'a', char: 'a', codepoints: [0x0061], category: 'basic-latin' },
  { glyphName: 'b', char: 'b', codepoints: [0x0062], category: 'basic-latin' },
  { glyphName: 'c', char: 'c', codepoints: [0x0063], category: 'basic-latin' },
  { glyphName: 'd', char: 'd', codepoints: [0x0064], category: 'basic-latin' },
  { glyphName: 'e', char: 'e', codepoints: [0x0065], category: 'basic-latin' },
  { glyphName: 'f', char: 'f', codepoints: [0x0066], category: 'basic-latin' },
  { glyphName: 'g', char: 'g', codepoints: [0x0067], category: 'basic-latin' },
  { glyphName: 'h', char: 'h', codepoints: [0x0068], category: 'basic-latin' },
  { glyphName: 'i', char: 'i', codepoints: [0x0069], category: 'basic-latin' },
  { glyphName: 'j', char: 'j', codepoints: [0x006A], category: 'basic-latin' },
  { glyphName: 'k', char: 'k', codepoints: [0x006B], category: 'basic-latin' },
  { glyphName: 'l', char: 'l', codepoints: [0x006C], category: 'basic-latin' },
  { glyphName: 'm', char: 'm', codepoints: [0x006D], category: 'basic-latin' },
  { glyphName: 'n', char: 'n', codepoints: [0x006E], category: 'basic-latin' },
  { glyphName: 'o', char: 'o', codepoints: [0x006F], category: 'basic-latin' },
  { glyphName: 'p', char: 'p', codepoints: [0x0070], category: 'basic-latin' },
  { glyphName: 'q', char: 'q', codepoints: [0x0071], category: 'basic-latin' },
  { glyphName: 'r', char: 'r', codepoints: [0x0072], category: 'basic-latin' },
  { glyphName: 's', char: 's', codepoints: [0x0073], category: 'basic-latin' },
  { glyphName: 't', char: 't', codepoints: [0x0074], category: 'basic-latin' },
  { glyphName: 'u', char: 'u', codepoints: [0x0075], category: 'basic-latin' },
  { glyphName: 'v', char: 'v', codepoints: [0x0076], category: 'basic-latin' },
  { glyphName: 'w', char: 'w', codepoints: [0x0077], category: 'basic-latin' },
  { glyphName: 'x', char: 'x', codepoints: [0x0078], category: 'basic-latin' },
  { glyphName: 'y', char: 'y', codepoints: [0x0079], category: 'basic-latin' },
  { glyphName: 'z', char: 'z', codepoints: [0x007A], category: 'basic-latin' },
];

export const DIGITS_PUNCTUATION_PRESETS: readonly UnicodePresetEntry[] = [
  { glyphName: 'space', char: ' ', codepoints: [0x0020], category: 'digits-punctuation' },
  { glyphName: 'exclam', char: '!', codepoints: [0x0021], category: 'digits-punctuation' },
  { glyphName: 'quotedbl', char: '"', codepoints: [0x0022], category: 'digits-punctuation' },
  { glyphName: 'numbersign', char: '#', codepoints: [0x0023], category: 'digits-punctuation' },
  { glyphName: 'dollar', char: '$', codepoints: [0x0024], category: 'digits-punctuation' },
  { glyphName: 'percent', char: '%', codepoints: [0x0025], category: 'digits-punctuation' },
  { glyphName: 'ampersand', char: '&', codepoints: [0x0026], category: 'digits-punctuation' },
  { glyphName: 'quotesingle', char: '\'', codepoints: [0x0027], category: 'digits-punctuation' },
  { glyphName: 'parenleft', char: '(', codepoints: [0x0028], category: 'digits-punctuation' },
  { glyphName: 'parenright', char: ')', codepoints: [0x0029], category: 'digits-punctuation' },
  { glyphName: 'asterisk', char: '*', codepoints: [0x002A], category: 'digits-punctuation' },
  { glyphName: 'plus', char: '+', codepoints: [0x002B], category: 'digits-punctuation' },
  { glyphName: 'comma', char: ',', codepoints: [0x002C], category: 'digits-punctuation' },
  { glyphName: 'hyphen', char: '-', codepoints: [0x002D], category: 'digits-punctuation' },
  { glyphName: 'period', char: '.', codepoints: [0x002E], category: 'digits-punctuation' },
  { glyphName: 'slash', char: '/', codepoints: [0x002F], category: 'digits-punctuation' },
  { glyphName: 'zero', char: '0', codepoints: [0x0030], category: 'digits-punctuation' },
  { glyphName: 'one', char: '1', codepoints: [0x0031], category: 'digits-punctuation' },
  { glyphName: 'two', char: '2', codepoints: [0x0032], category: 'digits-punctuation' },
  { glyphName: 'three', char: '3', codepoints: [0x0033], category: 'digits-punctuation' },
  { glyphName: 'four', char: '4', codepoints: [0x0034], category: 'digits-punctuation' },
  { glyphName: 'five', char: '5', codepoints: [0x0035], category: 'digits-punctuation' },
  { glyphName: 'six', char: '6', codepoints: [0x0036], category: 'digits-punctuation' },
  { glyphName: 'seven', char: '7', codepoints: [0x0037], category: 'digits-punctuation' },
  { glyphName: 'eight', char: '8', codepoints: [0x0038], category: 'digits-punctuation' },
  { glyphName: 'nine', char: '9', codepoints: [0x0039], category: 'digits-punctuation' },
  { glyphName: 'colon', char: ':', codepoints: [0x003A], category: 'digits-punctuation' },
  { glyphName: 'semicolon', char: ';', codepoints: [0x003B], category: 'digits-punctuation' },
  { glyphName: 'less', char: '<', codepoints: [0x003C], category: 'digits-punctuation' },
  { glyphName: 'equal', char: '=', codepoints: [0x003D], category: 'digits-punctuation' },
  { glyphName: 'greater', char: '>', codepoints: [0x003E], category: 'digits-punctuation' },
  { glyphName: 'question', char: '?', codepoints: [0x003F], category: 'digits-punctuation' },
  { glyphName: 'at', char: '@', codepoints: [0x0040], category: 'digits-punctuation' },
  { glyphName: 'bracketleft', char: '[', codepoints: [0x005B], category: 'digits-punctuation' },
  { glyphName: 'backslash', char: '\\', codepoints: [0x005C], category: 'digits-punctuation' },
  { glyphName: 'bracketright', char: ']', codepoints: [0x005D], category: 'digits-punctuation' },
  { glyphName: 'asciicircum', char: '^', codepoints: [0x005E], category: 'digits-punctuation' },
  { glyphName: 'underscore', char: '_', codepoints: [0x005F], category: 'digits-punctuation' },
  { glyphName: 'grave', char: '`', codepoints: [0x0060], category: 'digits-punctuation' },
  { glyphName: 'braceleft', char: '{', codepoints: [0x007B], category: 'digits-punctuation' },
  { glyphName: 'bar', char: '|', codepoints: [0x007C], category: 'digits-punctuation' },
  { glyphName: 'braceright', char: '}', codepoints: [0x007D], category: 'digits-punctuation' },
  { glyphName: 'asciitilde', char: '~', codepoints: [0x007E], category: 'digits-punctuation' },
];

export const SYMBOL_PRESETS: readonly UnicodePresetEntry[] = [
  { glyphName: 'quoteleft', char: '‘', codepoints: [0x2018], category: 'symbols' },
  { glyphName: 'quoteright', char: '’', codepoints: [0x2019], category: 'symbols' },
  { glyphName: 'quotedblleft', char: '“', codepoints: [0x201C], category: 'symbols' },
  { glyphName: 'quotedblright', char: '”', codepoints: [0x201D], category: 'symbols' },
  { glyphName: 'endash', char: '–', codepoints: [0x2013], category: 'symbols' },
  { glyphName: 'emdash', char: '—', codepoints: [0x2014], category: 'symbols' },
  { glyphName: 'ellipsis', char: '…', codepoints: [0x2026], category: 'symbols' },
  { glyphName: 'copyright', char: '©', codepoints: [0x00A9], category: 'symbols' },
  { glyphName: 'registered', char: '®', codepoints: [0x00AE], category: 'symbols' },
  { glyphName: 'trademark', char: '™', codepoints: [0x2122], category: 'symbols' },
  { glyphName: 'Euro', char: '€', codepoints: [0x20AC], category: 'symbols' },
  { glyphName: 'sterling', char: '£', codepoints: [0x00A3], category: 'symbols' },
  { glyphName: 'yen', char: '¥', codepoints: [0x00A5], category: 'symbols' },
  { glyphName: 'dong', char: '₫', codepoints: [0x20AB], category: 'symbols' },
  { glyphName: 'degree', char: '°', codepoints: [0x00B0], category: 'symbols' },
  { glyphName: 'plusminus', char: '±', codepoints: [0x00B1], category: 'symbols' },
  { glyphName: 'multiply', char: '×', codepoints: [0x00D7], category: 'symbols' },
  { glyphName: 'divide', char: '÷', codepoints: [0x00F7], category: 'symbols' },
  { glyphName: 'bullet', char: '•', codepoints: [0x2022], category: 'symbols' },
  { glyphName: 'guillemetleft', char: '«', codepoints: [0x00AB], category: 'symbols' },
  { glyphName: 'guillemetright', char: '»', codepoints: [0x00BB], category: 'symbols' },
  { glyphName: 'perthousand', char: '‰', codepoints: [0x2030], category: 'symbols' },
];

export const COMBINING_MARK_SPECS: readonly CombiningMarkSpec[] = [
  {
    glyphName: 'gravecomb',
    char: '\u0300',
    codepoints: [0x0300],
    unicodeMn: true,
    combiningClass: 230,
    anchors: ['_top'],
  },
  {
    glyphName: 'acutecomb',
    char: '\u0301',
    codepoints: [0x0301],
    unicodeMn: true,
    combiningClass: 230,
    anchors: ['_top'],
  },
  {
    glyphName: 'circumflexcomb',
    char: '\u0302',
    codepoints: [0x0302],
    unicodeMn: true,
    combiningClass: 230,
    anchors: ['_top', 'top'],
    stackable: true,
  },
  {
    glyphName: 'tildecomb',
    char: '\u0303',
    codepoints: [0x0303],
    unicodeMn: true,
    combiningClass: 230,
    anchors: ['_top'],
  },
  {
    glyphName: 'brevecomb',
    char: '\u0306',
    codepoints: [0x0306],
    unicodeMn: true,
    combiningClass: 230,
    anchors: ['_top', 'top'],
    stackable: true,
  },
  {
    glyphName: 'hookabovecomb',
    char: '\u0309',
    codepoints: [0x0309],
    unicodeMn: true,
    combiningClass: 230,
    anchors: ['_top'],
  },
  {
    glyphName: 'dotbelowcomb',
    char: '\u0323',
    codepoints: [0x0323],
    unicodeMn: true,
    combiningClass: 220,
    anchors: ['_bottom'],
  },
  {
    glyphName: 'horncomb',
    char: '\u031B',
    codepoints: [0x031B],
    unicodeMn: true,
    combiningClass: 216,
    anchors: ['_horn'],
  },
  {
    // Internal non-Unicode structural mark used to compose Đ/đ from D/d.
    glyphName: 'strokecomb',
    char: '',
    codepoints: [],
    unicodeMn: false,
    combiningClass: 0,
    anchors: ['_stroke'],
    structural: true,
  },
  {
    glyphName: 'circumflexcomb_acutecomb',
    char: '\u0302\u0301',
    codepoints: [0x0302, 0x0301],
    unicodeMn: false,
    combiningClass: 230,
    anchors: ['_top', 'top'],
    stackable: true,
    compound: true,
    compoundOf: ['circumflexcomb', 'acutecomb'],
  },
  {
    glyphName: 'circumflexcomb_gravecomb',
    char: '\u0302\u0300',
    codepoints: [0x0302, 0x0300],
    unicodeMn: false,
    combiningClass: 230,
    anchors: ['_top', 'top'],
    stackable: true,
    compound: true,
    compoundOf: ['circumflexcomb', 'gravecomb'],
  },
  {
    glyphName: 'circumflexcomb_hookabovecomb',
    char: '\u0302\u0309',
    codepoints: [0x0302, 0x0309],
    unicodeMn: false,
    combiningClass: 230,
    anchors: ['_top', 'top'],
    stackable: true,
    compound: true,
    compoundOf: ['circumflexcomb', 'hookabovecomb'],
  },
  {
    glyphName: 'circumflexcomb_tildecomb',
    char: '\u0302\u0303',
    codepoints: [0x0302, 0x0303],
    unicodeMn: false,
    combiningClass: 230,
    anchors: ['_top', 'top'],
    stackable: true,
    compound: true,
    compoundOf: ['circumflexcomb', 'tildecomb'],
  },
  {
    glyphName: 'brevecomb_acutecomb',
    char: '\u0306\u0301',
    codepoints: [0x0306, 0x0301],
    unicodeMn: false,
    combiningClass: 230,
    anchors: ['_top', 'top'],
    stackable: true,
    compound: true,
    compoundOf: ['brevecomb', 'acutecomb'],
  },
  {
    glyphName: 'brevecomb_gravecomb',
    char: '\u0306\u0300',
    codepoints: [0x0306, 0x0300],
    unicodeMn: false,
    combiningClass: 230,
    anchors: ['_top', 'top'],
    stackable: true,
    compound: true,
    compoundOf: ['brevecomb', 'gravecomb'],
  },
  {
    glyphName: 'brevecomb_hookabovecomb',
    char: '\u0306\u0309',
    codepoints: [0x0306, 0x0309],
    unicodeMn: false,
    combiningClass: 230,
    anchors: ['_top', 'top'],
    stackable: true,
    compound: true,
    compoundOf: ['brevecomb', 'hookabovecomb'],
  },
  {
    glyphName: 'brevecomb_tildecomb',
    char: '\u0306\u0303',
    codepoints: [0x0306, 0x0303],
    unicodeMn: false,
    combiningClass: 230,
    anchors: ['_top', 'top'],
    stackable: true,
    compound: true,
    compoundOf: ['brevecomb', 'tildecomb'],
  },
];

export const COMBINING_MARK_PRESETS: readonly UnicodePresetEntry[] = COMBINING_MARK_SPECS.map(
  (spec): UnicodePresetEntry => ({
    glyphName: spec.glyphName,
    char: spec.char,
    codepoints: [...spec.codepoints],
    category: 'dau',
    zeroWidth: true,
    combiningClass: spec.combiningClass,
  }),
);

export const VIETNAMESE_PRESETS: readonly UnicodePresetEntry[] = [
  { glyphName: 'Agrave', char: 'À', codepoints: [0x00C0], category: 'vietnamese', recipe: { base: 'A', marks: ['gravecomb'] } },
  { glyphName: 'Aacute', char: 'Á', codepoints: [0x00C1], category: 'vietnamese', recipe: { base: 'A', marks: ['acutecomb'] } },
  { glyphName: 'Ahookabove', char: 'Ả', codepoints: [0x1EA2], category: 'vietnamese', recipe: { base: 'A', marks: ['hookabovecomb'] } },
  { glyphName: 'Atilde', char: 'Ã', codepoints: [0x00C3], category: 'vietnamese', recipe: { base: 'A', marks: ['tildecomb'] } },
  { glyphName: 'Adotbelow', char: 'Ạ', codepoints: [0x1EA0], category: 'vietnamese', recipe: { base: 'A', marks: ['dotbelowcomb'] } },
  { glyphName: 'Abrevegrave', char: 'Ằ', codepoints: [0x1EB0], category: 'vietnamese', recipe: { base: 'A', marks: ['brevecomb', 'gravecomb'] } },
  { glyphName: 'Abreveacute', char: 'Ắ', codepoints: [0x1EAE], category: 'vietnamese', recipe: { base: 'A', marks: ['brevecomb', 'acutecomb'] } },
  { glyphName: 'Abrevehookabove', char: 'Ẳ', codepoints: [0x1EB2], category: 'vietnamese', recipe: { base: 'A', marks: ['brevecomb', 'hookabovecomb'] } },
  { glyphName: 'Abrevetilde', char: 'Ẵ', codepoints: [0x1EB4], category: 'vietnamese', recipe: { base: 'A', marks: ['brevecomb', 'tildecomb'] } },
  { glyphName: 'Abrevedotbelow', char: 'Ặ', codepoints: [0x1EB6], category: 'vietnamese', recipe: { base: 'A', marks: ['dotbelowcomb', 'brevecomb'] } },
  { glyphName: 'Acircumflexgrave', char: 'Ầ', codepoints: [0x1EA6], category: 'vietnamese', recipe: { base: 'A', marks: ['circumflexcomb', 'gravecomb'] } },
  { glyphName: 'Acircumflexacute', char: 'Ấ', codepoints: [0x1EA4], category: 'vietnamese', recipe: { base: 'A', marks: ['circumflexcomb', 'acutecomb'] } },
  { glyphName: 'Acircumflexhookabove', char: 'Ẩ', codepoints: [0x1EA8], category: 'vietnamese', recipe: { base: 'A', marks: ['circumflexcomb', 'hookabovecomb'] } },
  { glyphName: 'Acircumflextilde', char: 'Ẫ', codepoints: [0x1EAA], category: 'vietnamese', recipe: { base: 'A', marks: ['circumflexcomb', 'tildecomb'] } },
  { glyphName: 'Acircumflexdotbelow', char: 'Ậ', codepoints: [0x1EAC], category: 'vietnamese', recipe: { base: 'A', marks: ['dotbelowcomb', 'circumflexcomb'] } },
  { glyphName: 'Egrave', char: 'È', codepoints: [0x00C8], category: 'vietnamese', recipe: { base: 'E', marks: ['gravecomb'] } },
  { glyphName: 'Eacute', char: 'É', codepoints: [0x00C9], category: 'vietnamese', recipe: { base: 'E', marks: ['acutecomb'] } },
  { glyphName: 'Ehookabove', char: 'Ẻ', codepoints: [0x1EBA], category: 'vietnamese', recipe: { base: 'E', marks: ['hookabovecomb'] } },
  { glyphName: 'Etilde', char: 'Ẽ', codepoints: [0x1EBC], category: 'vietnamese', recipe: { base: 'E', marks: ['tildecomb'] } },
  { glyphName: 'Edotbelow', char: 'Ẹ', codepoints: [0x1EB8], category: 'vietnamese', recipe: { base: 'E', marks: ['dotbelowcomb'] } },
  { glyphName: 'Ecircumflexgrave', char: 'Ề', codepoints: [0x1EC0], category: 'vietnamese', recipe: { base: 'E', marks: ['circumflexcomb', 'gravecomb'] } },
  { glyphName: 'Ecircumflexacute', char: 'Ế', codepoints: [0x1EBE], category: 'vietnamese', recipe: { base: 'E', marks: ['circumflexcomb', 'acutecomb'] } },
  { glyphName: 'Ecircumflexhookabove', char: 'Ể', codepoints: [0x1EC2], category: 'vietnamese', recipe: { base: 'E', marks: ['circumflexcomb', 'hookabovecomb'] } },
  { glyphName: 'Ecircumflextilde', char: 'Ễ', codepoints: [0x1EC4], category: 'vietnamese', recipe: { base: 'E', marks: ['circumflexcomb', 'tildecomb'] } },
  { glyphName: 'Ecircumflexdotbelow', char: 'Ệ', codepoints: [0x1EC6], category: 'vietnamese', recipe: { base: 'E', marks: ['dotbelowcomb', 'circumflexcomb'] } },
  { glyphName: 'Igrave', char: 'Ì', codepoints: [0x00CC], category: 'vietnamese', recipe: { base: 'I', marks: ['gravecomb'] } },
  { glyphName: 'Iacute', char: 'Í', codepoints: [0x00CD], category: 'vietnamese', recipe: { base: 'I', marks: ['acutecomb'] } },
  { glyphName: 'Ihookabove', char: 'Ỉ', codepoints: [0x1EC8], category: 'vietnamese', recipe: { base: 'I', marks: ['hookabovecomb'] } },
  { glyphName: 'Itilde', char: 'Ĩ', codepoints: [0x0128], category: 'vietnamese', recipe: { base: 'I', marks: ['tildecomb'] } },
  { glyphName: 'Idotbelow', char: 'Ị', codepoints: [0x1ECA], category: 'vietnamese', recipe: { base: 'I', marks: ['dotbelowcomb'] } },
  { glyphName: 'Ograve', char: 'Ò', codepoints: [0x00D2], category: 'vietnamese', recipe: { base: 'O', marks: ['gravecomb'] } },
  { glyphName: 'Oacute', char: 'Ó', codepoints: [0x00D3], category: 'vietnamese', recipe: { base: 'O', marks: ['acutecomb'] } },
  { glyphName: 'Ohookabove', char: 'Ỏ', codepoints: [0x1ECE], category: 'vietnamese', recipe: { base: 'O', marks: ['hookabovecomb'] } },
  { glyphName: 'Otilde', char: 'Õ', codepoints: [0x00D5], category: 'vietnamese', recipe: { base: 'O', marks: ['tildecomb'] } },
  { glyphName: 'Odotbelow', char: 'Ọ', codepoints: [0x1ECC], category: 'vietnamese', recipe: { base: 'O', marks: ['dotbelowcomb'] } },
  { glyphName: 'Ocircumflexgrave', char: 'Ồ', codepoints: [0x1ED2], category: 'vietnamese', recipe: { base: 'O', marks: ['circumflexcomb', 'gravecomb'] } },
  { glyphName: 'Ocircumflexacute', char: 'Ố', codepoints: [0x1ED0], category: 'vietnamese', recipe: { base: 'O', marks: ['circumflexcomb', 'acutecomb'] } },
  { glyphName: 'Ocircumflexhookabove', char: 'Ổ', codepoints: [0x1ED4], category: 'vietnamese', recipe: { base: 'O', marks: ['circumflexcomb', 'hookabovecomb'] } },
  { glyphName: 'Ocircumflextilde', char: 'Ỗ', codepoints: [0x1ED6], category: 'vietnamese', recipe: { base: 'O', marks: ['circumflexcomb', 'tildecomb'] } },
  { glyphName: 'Ocircumflexdotbelow', char: 'Ộ', codepoints: [0x1ED8], category: 'vietnamese', recipe: { base: 'O', marks: ['dotbelowcomb', 'circumflexcomb'] } },
  { glyphName: 'Ohorngrave', char: 'Ờ', codepoints: [0x1EDC], category: 'vietnamese', recipe: { base: 'O', marks: ['horncomb', 'gravecomb'] } },
  { glyphName: 'Ohornacute', char: 'Ớ', codepoints: [0x1EDA], category: 'vietnamese', recipe: { base: 'O', marks: ['horncomb', 'acutecomb'] } },
  { glyphName: 'Ohornhookabove', char: 'Ở', codepoints: [0x1EDE], category: 'vietnamese', recipe: { base: 'O', marks: ['horncomb', 'hookabovecomb'] } },
  { glyphName: 'Ohorntilde', char: 'Ỡ', codepoints: [0x1EE0], category: 'vietnamese', recipe: { base: 'O', marks: ['horncomb', 'tildecomb'] } },
  { glyphName: 'Ohorndotbelow', char: 'Ợ', codepoints: [0x1EE2], category: 'vietnamese', recipe: { base: 'O', marks: ['horncomb', 'dotbelowcomb'] } },
  { glyphName: 'Ugrave', char: 'Ù', codepoints: [0x00D9], category: 'vietnamese', recipe: { base: 'U', marks: ['gravecomb'] } },
  { glyphName: 'Uacute', char: 'Ú', codepoints: [0x00DA], category: 'vietnamese', recipe: { base: 'U', marks: ['acutecomb'] } },
  { glyphName: 'Uhookabove', char: 'Ủ', codepoints: [0x1EE6], category: 'vietnamese', recipe: { base: 'U', marks: ['hookabovecomb'] } },
  { glyphName: 'Utilde', char: 'Ũ', codepoints: [0x0168], category: 'vietnamese', recipe: { base: 'U', marks: ['tildecomb'] } },
  { glyphName: 'Udotbelow', char: 'Ụ', codepoints: [0x1EE4], category: 'vietnamese', recipe: { base: 'U', marks: ['dotbelowcomb'] } },
  { glyphName: 'Uhorngrave', char: 'Ừ', codepoints: [0x1EEA], category: 'vietnamese', recipe: { base: 'U', marks: ['horncomb', 'gravecomb'] } },
  { glyphName: 'Uhornacute', char: 'Ứ', codepoints: [0x1EE8], category: 'vietnamese', recipe: { base: 'U', marks: ['horncomb', 'acutecomb'] } },
  { glyphName: 'Uhornhookabove', char: 'Ử', codepoints: [0x1EEC], category: 'vietnamese', recipe: { base: 'U', marks: ['horncomb', 'hookabovecomb'] } },
  { glyphName: 'Uhorntilde', char: 'Ữ', codepoints: [0x1EEE], category: 'vietnamese', recipe: { base: 'U', marks: ['horncomb', 'tildecomb'] } },
  { glyphName: 'Uhorndotbelow', char: 'Ự', codepoints: [0x1EF0], category: 'vietnamese', recipe: { base: 'U', marks: ['horncomb', 'dotbelowcomb'] } },
  { glyphName: 'Ygrave', char: 'Ỳ', codepoints: [0x1EF2], category: 'vietnamese', recipe: { base: 'Y', marks: ['gravecomb'] } },
  { glyphName: 'Yacute', char: 'Ý', codepoints: [0x00DD], category: 'vietnamese', recipe: { base: 'Y', marks: ['acutecomb'] } },
  { glyphName: 'Yhookabove', char: 'Ỷ', codepoints: [0x1EF6], category: 'vietnamese', recipe: { base: 'Y', marks: ['hookabovecomb'] } },
  { glyphName: 'Ytilde', char: 'Ỹ', codepoints: [0x1EF8], category: 'vietnamese', recipe: { base: 'Y', marks: ['tildecomb'] } },
  { glyphName: 'Ydotbelow', char: 'Ỵ', codepoints: [0x1EF4], category: 'vietnamese', recipe: { base: 'Y', marks: ['dotbelowcomb'] } },
  { glyphName: 'Dcroat', char: 'Đ', codepoints: [0x0110], category: 'vietnamese', recipe: { base: 'D', marks: ['strokecomb'] } },
  { glyphName: 'Abreve', char: 'Ă', codepoints: [0x0102], category: 'vietnamese', recipe: { base: 'A', marks: ['brevecomb'] } },
  { glyphName: 'Acircumflex', char: 'Â', codepoints: [0x00C2], category: 'vietnamese', recipe: { base: 'A', marks: ['circumflexcomb'] } },
  { glyphName: 'Ecircumflex', char: 'Ê', codepoints: [0x00CA], category: 'vietnamese', recipe: { base: 'E', marks: ['circumflexcomb'] } },
  { glyphName: 'Ocircumflex', char: 'Ô', codepoints: [0x00D4], category: 'vietnamese', recipe: { base: 'O', marks: ['circumflexcomb'] } },
  { glyphName: 'Ohorn', char: 'Ơ', codepoints: [0x01A0], category: 'vietnamese', recipe: { base: 'O', marks: ['horncomb'] } },
  { glyphName: 'Uhorn', char: 'Ư', codepoints: [0x01AF], category: 'vietnamese', recipe: { base: 'U', marks: ['horncomb'] } },
  { glyphName: 'agrave', char: 'à', codepoints: [0x00E0], category: 'vietnamese', recipe: { base: 'a', marks: ['gravecomb'] } },
  { glyphName: 'aacute', char: 'á', codepoints: [0x00E1], category: 'vietnamese', recipe: { base: 'a', marks: ['acutecomb'] } },
  { glyphName: 'ahookabove', char: 'ả', codepoints: [0x1EA3], category: 'vietnamese', recipe: { base: 'a', marks: ['hookabovecomb'] } },
  { glyphName: 'atilde', char: 'ã', codepoints: [0x00E3], category: 'vietnamese', recipe: { base: 'a', marks: ['tildecomb'] } },
  { glyphName: 'adotbelow', char: 'ạ', codepoints: [0x1EA1], category: 'vietnamese', recipe: { base: 'a', marks: ['dotbelowcomb'] } },
  { glyphName: 'abrevegrave', char: 'ằ', codepoints: [0x1EB1], category: 'vietnamese', recipe: { base: 'a', marks: ['brevecomb', 'gravecomb'] } },
  { glyphName: 'abreveacute', char: 'ắ', codepoints: [0x1EAF], category: 'vietnamese', recipe: { base: 'a', marks: ['brevecomb', 'acutecomb'] } },
  { glyphName: 'abrevehookabove', char: 'ẳ', codepoints: [0x1EB3], category: 'vietnamese', recipe: { base: 'a', marks: ['brevecomb', 'hookabovecomb'] } },
  { glyphName: 'abrevetilde', char: 'ẵ', codepoints: [0x1EB5], category: 'vietnamese', recipe: { base: 'a', marks: ['brevecomb', 'tildecomb'] } },
  { glyphName: 'abrevedotbelow', char: 'ặ', codepoints: [0x1EB7], category: 'vietnamese', recipe: { base: 'a', marks: ['dotbelowcomb', 'brevecomb'] } },
  { glyphName: 'acircumflexgrave', char: 'ầ', codepoints: [0x1EA7], category: 'vietnamese', recipe: { base: 'a', marks: ['circumflexcomb', 'gravecomb'] } },
  { glyphName: 'acircumflexacute', char: 'ấ', codepoints: [0x1EA5], category: 'vietnamese', recipe: { base: 'a', marks: ['circumflexcomb', 'acutecomb'] } },
  { glyphName: 'acircumflexhookabove', char: 'ẩ', codepoints: [0x1EA9], category: 'vietnamese', recipe: { base: 'a', marks: ['circumflexcomb', 'hookabovecomb'] } },
  { glyphName: 'acircumflextilde', char: 'ẫ', codepoints: [0x1EAB], category: 'vietnamese', recipe: { base: 'a', marks: ['circumflexcomb', 'tildecomb'] } },
  { glyphName: 'acircumflexdotbelow', char: 'ậ', codepoints: [0x1EAD], category: 'vietnamese', recipe: { base: 'a', marks: ['dotbelowcomb', 'circumflexcomb'] } },
  { glyphName: 'egrave', char: 'è', codepoints: [0x00E8], category: 'vietnamese', recipe: { base: 'e', marks: ['gravecomb'] } },
  { glyphName: 'eacute', char: 'é', codepoints: [0x00E9], category: 'vietnamese', recipe: { base: 'e', marks: ['acutecomb'] } },
  { glyphName: 'ehookabove', char: 'ẻ', codepoints: [0x1EBB], category: 'vietnamese', recipe: { base: 'e', marks: ['hookabovecomb'] } },
  { glyphName: 'etilde', char: 'ẽ', codepoints: [0x1EBD], category: 'vietnamese', recipe: { base: 'e', marks: ['tildecomb'] } },
  { glyphName: 'edotbelow', char: 'ẹ', codepoints: [0x1EB9], category: 'vietnamese', recipe: { base: 'e', marks: ['dotbelowcomb'] } },
  { glyphName: 'ecircumflexgrave', char: 'ề', codepoints: [0x1EC1], category: 'vietnamese', recipe: { base: 'e', marks: ['circumflexcomb', 'gravecomb'] } },
  { glyphName: 'ecircumflexacute', char: 'ế', codepoints: [0x1EBF], category: 'vietnamese', recipe: { base: 'e', marks: ['circumflexcomb', 'acutecomb'] } },
  { glyphName: 'ecircumflexhookabove', char: 'ể', codepoints: [0x1EC3], category: 'vietnamese', recipe: { base: 'e', marks: ['circumflexcomb', 'hookabovecomb'] } },
  { glyphName: 'ecircumflextilde', char: 'ễ', codepoints: [0x1EC5], category: 'vietnamese', recipe: { base: 'e', marks: ['circumflexcomb', 'tildecomb'] } },
  { glyphName: 'ecircumflexdotbelow', char: 'ệ', codepoints: [0x1EC7], category: 'vietnamese', recipe: { base: 'e', marks: ['dotbelowcomb', 'circumflexcomb'] } },
  { glyphName: 'igrave', char: 'ì', codepoints: [0x00EC], category: 'vietnamese', recipe: { base: 'i', marks: ['gravecomb'] } },
  { glyphName: 'iacute', char: 'í', codepoints: [0x00ED], category: 'vietnamese', recipe: { base: 'i', marks: ['acutecomb'] } },
  { glyphName: 'ihookabove', char: 'ỉ', codepoints: [0x1EC9], category: 'vietnamese', recipe: { base: 'i', marks: ['hookabovecomb'] } },
  { glyphName: 'itilde', char: 'ĩ', codepoints: [0x0129], category: 'vietnamese', recipe: { base: 'i', marks: ['tildecomb'] } },
  { glyphName: 'idotbelow', char: 'ị', codepoints: [0x1ECB], category: 'vietnamese', recipe: { base: 'i', marks: ['dotbelowcomb'] } },
  { glyphName: 'ograve', char: 'ò', codepoints: [0x00F2], category: 'vietnamese', recipe: { base: 'o', marks: ['gravecomb'] } },
  { glyphName: 'oacute', char: 'ó', codepoints: [0x00F3], category: 'vietnamese', recipe: { base: 'o', marks: ['acutecomb'] } },
  { glyphName: 'ohookabove', char: 'ỏ', codepoints: [0x1ECF], category: 'vietnamese', recipe: { base: 'o', marks: ['hookabovecomb'] } },
  { glyphName: 'otilde', char: 'õ', codepoints: [0x00F5], category: 'vietnamese', recipe: { base: 'o', marks: ['tildecomb'] } },
  { glyphName: 'odotbelow', char: 'ọ', codepoints: [0x1ECD], category: 'vietnamese', recipe: { base: 'o', marks: ['dotbelowcomb'] } },
  { glyphName: 'ocircumflexgrave', char: 'ồ', codepoints: [0x1ED3], category: 'vietnamese', recipe: { base: 'o', marks: ['circumflexcomb', 'gravecomb'] } },
  { glyphName: 'ocircumflexacute', char: 'ố', codepoints: [0x1ED1], category: 'vietnamese', recipe: { base: 'o', marks: ['circumflexcomb', 'acutecomb'] } },
  { glyphName: 'ocircumflexhookabove', char: 'ổ', codepoints: [0x1ED5], category: 'vietnamese', recipe: { base: 'o', marks: ['circumflexcomb', 'hookabovecomb'] } },
  { glyphName: 'ocircumflextilde', char: 'ỗ', codepoints: [0x1ED7], category: 'vietnamese', recipe: { base: 'o', marks: ['circumflexcomb', 'tildecomb'] } },
  { glyphName: 'ocircumflexdotbelow', char: 'ộ', codepoints: [0x1ED9], category: 'vietnamese', recipe: { base: 'o', marks: ['dotbelowcomb', 'circumflexcomb'] } },
  { glyphName: 'ohorngrave', char: 'ờ', codepoints: [0x1EDD], category: 'vietnamese', recipe: { base: 'o', marks: ['horncomb', 'gravecomb'] } },
  { glyphName: 'ohornacute', char: 'ớ', codepoints: [0x1EDB], category: 'vietnamese', recipe: { base: 'o', marks: ['horncomb', 'acutecomb'] } },
  { glyphName: 'ohornhookabove', char: 'ở', codepoints: [0x1EDF], category: 'vietnamese', recipe: { base: 'o', marks: ['horncomb', 'hookabovecomb'] } },
  { glyphName: 'ohorntilde', char: 'ỡ', codepoints: [0x1EE1], category: 'vietnamese', recipe: { base: 'o', marks: ['horncomb', 'tildecomb'] } },
  { glyphName: 'ohorndotbelow', char: 'ợ', codepoints: [0x1EE3], category: 'vietnamese', recipe: { base: 'o', marks: ['horncomb', 'dotbelowcomb'] } },
  { glyphName: 'ugrave', char: 'ù', codepoints: [0x00F9], category: 'vietnamese', recipe: { base: 'u', marks: ['gravecomb'] } },
  { glyphName: 'uacute', char: 'ú', codepoints: [0x00FA], category: 'vietnamese', recipe: { base: 'u', marks: ['acutecomb'] } },
  { glyphName: 'uhookabove', char: 'ủ', codepoints: [0x1EE7], category: 'vietnamese', recipe: { base: 'u', marks: ['hookabovecomb'] } },
  { glyphName: 'utilde', char: 'ũ', codepoints: [0x0169], category: 'vietnamese', recipe: { base: 'u', marks: ['tildecomb'] } },
  { glyphName: 'udotbelow', char: 'ụ', codepoints: [0x1EE5], category: 'vietnamese', recipe: { base: 'u', marks: ['dotbelowcomb'] } },
  { glyphName: 'uhorngrave', char: 'ừ', codepoints: [0x1EEB], category: 'vietnamese', recipe: { base: 'u', marks: ['horncomb', 'gravecomb'] } },
  { glyphName: 'uhornacute', char: 'ứ', codepoints: [0x1EE9], category: 'vietnamese', recipe: { base: 'u', marks: ['horncomb', 'acutecomb'] } },
  { glyphName: 'uhornhookabove', char: 'ử', codepoints: [0x1EED], category: 'vietnamese', recipe: { base: 'u', marks: ['horncomb', 'hookabovecomb'] } },
  { glyphName: 'uhorntilde', char: 'ữ', codepoints: [0x1EEF], category: 'vietnamese', recipe: { base: 'u', marks: ['horncomb', 'tildecomb'] } },
  { glyphName: 'uhorndotbelow', char: 'ự', codepoints: [0x1EF1], category: 'vietnamese', recipe: { base: 'u', marks: ['horncomb', 'dotbelowcomb'] } },
  { glyphName: 'ygrave', char: 'ỳ', codepoints: [0x1EF3], category: 'vietnamese', recipe: { base: 'y', marks: ['gravecomb'] } },
  { glyphName: 'yacute', char: 'ý', codepoints: [0x00FD], category: 'vietnamese', recipe: { base: 'y', marks: ['acutecomb'] } },
  { glyphName: 'yhookabove', char: 'ỷ', codepoints: [0x1EF7], category: 'vietnamese', recipe: { base: 'y', marks: ['hookabovecomb'] } },
  { glyphName: 'ytilde', char: 'ỹ', codepoints: [0x1EF9], category: 'vietnamese', recipe: { base: 'y', marks: ['tildecomb'] } },
  { glyphName: 'ydotbelow', char: 'ỵ', codepoints: [0x1EF5], category: 'vietnamese', recipe: { base: 'y', marks: ['dotbelowcomb'] } },
  { glyphName: 'dcroat', char: 'đ', codepoints: [0x0111], category: 'vietnamese', recipe: { base: 'd', marks: ['strokecomb'] } },
  { glyphName: 'abreve', char: 'ă', codepoints: [0x0103], category: 'vietnamese', recipe: { base: 'a', marks: ['brevecomb'] } },
  { glyphName: 'acircumflex', char: 'â', codepoints: [0x00E2], category: 'vietnamese', recipe: { base: 'a', marks: ['circumflexcomb'] } },
  { glyphName: 'ecircumflex', char: 'ê', codepoints: [0x00EA], category: 'vietnamese', recipe: { base: 'e', marks: ['circumflexcomb'] } },
  { glyphName: 'ocircumflex', char: 'ô', codepoints: [0x00F4], category: 'vietnamese', recipe: { base: 'o', marks: ['circumflexcomb'] } },
  { glyphName: 'ohorn', char: 'ơ', codepoints: [0x01A1], category: 'vietnamese', recipe: { base: 'o', marks: ['horncomb'] } },
  { glyphName: 'uhorn', char: 'ư', codepoints: [0x01B0], category: 'vietnamese', recipe: { base: 'u', marks: ['horncomb'] } },
];

export const CUSTOM_UNICODE_PRESETS: readonly UnicodePresetEntry[] = [];

export const ALL_UNICODE_PRESETS: readonly UnicodePresetEntry[] = [
  ...BASIC_LATIN_PRESETS,
  ...VIETNAMESE_PRESETS,
  ...COMBINING_MARK_PRESETS,
  ...DIGITS_PUNCTUATION_PRESETS,
  ...SYMBOL_PRESETS,
  ...CUSTOM_UNICODE_PRESETS,
];

const PRESET_BY_GLYPH_NAME = new Map<string, UnicodePresetEntry>();
const PRESET_BY_CHAR = new Map<string, UnicodePresetEntry>();
const MARK_SPEC_BY_GLYPH_NAME = new Map<string, CombiningMarkSpec>();

for (const spec of COMBINING_MARK_SPECS) {
  MARK_SPEC_BY_GLYPH_NAME.set(spec.glyphName, spec);
}

for (const entry of ALL_UNICODE_PRESETS) {
  PRESET_BY_GLYPH_NAME.set(entry.glyphName, entry);
  if (entry.char) {
    // Prefer the single-codepoint precomposed/ASCII preset when a compound mark
    // shares the same char string (compound marks use multi-codepoint strings).
    if (!PRESET_BY_CHAR.has(entry.char)) PRESET_BY_CHAR.set(entry.char, entry);
  }
}

export function getUnicodePresetsForCategory(category: UnicodeCategoryId): readonly UnicodePresetEntry[] {
  switch (category) {
    case 'basic-latin':
      return BASIC_LATIN_PRESETS;
    case 'vietnamese':
      return VIETNAMESE_PRESETS;
    case 'dau':
      return COMBINING_MARK_PRESETS;
    case 'digits-punctuation':
      return DIGITS_PUNCTUATION_PRESETS;
    case 'symbols':
      return SYMBOL_PRESETS;
    case 'custom':
      return CUSTOM_UNICODE_PRESETS;
  }
}

export function getPresetByGlyphName(glyphName: string): UnicodePresetEntry | undefined {
  return PRESET_BY_GLYPH_NAME.get(glyphName);
}

export function getVietnamesePreset(glyphName: string): UnicodePresetEntry | undefined {
  const entry = PRESET_BY_GLYPH_NAME.get(glyphName);
  return entry && entry.category === 'vietnamese' ? entry : undefined;
}

export function getCombiningMarkSpec(glyphName: string): CombiningMarkSpec | undefined {
  return MARK_SPEC_BY_GLYPH_NAME.get(glyphName);
}

export function isCombiningMarkGlyph(glyphName: string): boolean {
  return MARK_SPEC_BY_GLYPH_NAME.has(glyphName);
}

export function isCombiningMarkChar(char: string): boolean {
  const entry = PRESET_BY_CHAR.get(char);
  return entry !== undefined && entry.category === 'dau';
}

export function findPresetByChar(char: string): UnicodePresetEntry | undefined {
  const direct = PRESET_BY_CHAR.get(char);
  if (direct) return direct;
  if (char.length === 1) {
    const normalized = char.normalize('NFC');
    if (normalized !== char) return PRESET_BY_CHAR.get(normalized);
  }
  return undefined;
}

/** Returns the preset glyph name for a character, or a deterministic fallback name. */
export function glyphNameForChar(char: string): string {
  const preset = findPresetByChar(char);
  if (preset) return preset.glyphName;
  const cps = Array.from(char, (c) => c.codePointAt(0)!);
  if (cps.length === 1) {
    const cp = cps[0];
    if (cp <= 0xffff) return `uni${cp.toString(16).toUpperCase().padStart(4, '0')}`;
    return `u${cp.toString(16).toUpperCase().padStart(5, '0')}`;
  }
  // Multi-codepoint fallback: join per-codepoint names with underscores.
  return cps
    .map((cp) => {
      const single = glyphNameForChar(String.fromCodePoint(cp));
      return single;
    })
    .join('_');
}

export function formatCodePoint(cp: number): string {
  if (!Number.isInteger(cp) || cp < 0 || cp > 0x10ffff) return 'U+????';
  return `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;
}

export function formatCodepoints(codepoints: readonly number[]): string {
  return codepoints.map(formatCodePoint).join(' ');
}

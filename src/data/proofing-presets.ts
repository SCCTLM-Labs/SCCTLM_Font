// Curated Vietnamese & Latin proofing presets for Phase 3.
// User-saved custom sentences are stored in UFO v3 `lib.plist` under
// `com.scctlm.proofingStrings` as an array of strings.

export type ProofingPresetKind = 'spacing' | 'diacritics' | 'pairs' | 'paragraph';

export interface ProofingPreset {
  id: string;
  label: string;
  text: string;
  kind: ProofingPresetKind;
}

export const PROOFING_STRINGS_LIB_KEY = 'com.scctlm.proofingStrings';

export const VIETNAMESE_DIACRITIC_STRESS =
  'Tiếng Việt dấu sắc huyền hỏi ngã nặng, Ắ Ằ Ẳ Ẵ Ặ Ế Ề Ể Ễ Ệ Ớ Ờ Ở Ỡ Ợ Ứ Ừ Ử Ữ Ự';

export const PROOFING_PRESETS: readonly ProofingPreset[] = [
  {
    id: 'spacing-hhoohh',
    label: 'Spacing — HHOOHH',
    text: 'HHOOHH',
    kind: 'spacing',
  },
  {
    id: 'spacing-nnnonn',
    label: 'Spacing — nnnonn',
    text: 'nnnonn',
    kind: 'spacing',
  },
  {
    id: 'vietnamese-diacritics',
    label: 'Vietnamese diacritics',
    text: VIETNAMESE_DIACRITIC_STRESS,
    kind: 'diacritics',
  },
  {
    id: 'critical-pairs',
    label: 'Critical kerning pairs',
    text: 'AV To Va f" T, Vấ Vâ Vă Và Vá Vả Vã Vạ VẤ VÂ VĂ VÀ VÁ VẢ VÃ VẠ Tơ Tờ Tở Tỡ Tợ',
    kind: 'pairs',
  },
  {
    id: 'vietnamese-paragraph',
    label: 'Vietnamese paragraph',
    text:
      'Tiếng Việt là ngôn ngữ giàu thanh điệu: sắc, huyền, hỏi, ngã, nặng. ' +
      'Người Việt gìn giữ tiếng nói qua từng nét chữ, từ Hà Nội đến Sài Gòn.',
    kind: 'paragraph',
  },
];

/** Critical pairs surfaced by the pair-list navigator. */
export const CRITICAL_PAIRS: readonly string[] = [
  'AV',
  'To',
  'Va',
  'f"',
  'T,',
  'LT',
  'Ly',
  'P.',
  'F,',
  'Vấ',
  'Vâ',
  'Vă',
  'Và',
  'Vá',
  'Vả',
  'Vã',
  'Vạ',
  'VẤ',
  'VÂ',
  'VĂ',
  'VÀ',
  'VÁ',
  'VẢ',
  'VÃ',
  'VẠ',
  'Tơ',
  'Tờ',
  'Tở',
  'Tỡ',
  'Tợ',
];

export function getProofingPreset(id: string): ProofingPreset | undefined {
  return PROOFING_PRESETS.find((preset) => preset.id === id);
}

/** Reads validated saved proofing strings from a font `lib.plist` record. */
export function parseSavedProofingStrings(lib: Record<string, unknown> | undefined): string[] {
  if (!lib) return [];
  const raw = lib[PROOFING_STRINGS_LIB_KEY];
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const text = item.trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
  }
  return out;
}

/** Returns a new lib record with `com.scctlm.proofingStrings` replaced or removed when empty. */
export function withSavedProofingStrings(
  lib: Record<string, unknown> | undefined,
  strings: readonly string[],
): Record<string, unknown> | undefined {
  const next: Record<string, unknown> = lib ? { ...lib } : {};
  const clean: string[] = [];
  const seen = new Set<string>();
  for (const item of strings) {
    if (typeof item !== 'string') continue;
    const text = item.trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    clean.push(text);
  }
  if (clean.length > 0) next[PROOFING_STRINGS_LIB_KEY] = clean;
  else delete next[PROOFING_STRINGS_LIB_KEY];
  return Object.keys(next).length > 0 ? next : undefined;
}

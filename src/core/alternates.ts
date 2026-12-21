// Alternate drawings of a character: "a.ss01" is a second "a". All glyphs sharing a suffix form one
// OpenType stylistic set, so a second set of capitals switches on as a whole. They carry no Unicode.

const PATTERN = /^(.+)\.ss(0[1-9]|1\d|20)$/;

export function alternateOf(name: string): { base: string; set: number } | null {
  const match = PATTERN.exec(name);
  return match ? { base: match[1]!, set: Number(match[2]) } : null;
}

/** The first free alternate name of a glyph (or of the glyph it is an alternate of), null when full. */
export function nextAlternateName(name: string, taken: Iterable<string>): string | null {
  const base = alternateOf(name)?.base ?? name;
  const used = new Set(taken);
  for (let set = 1; set <= 20; set++) {
    const candidate = `${base}.ss${String(set).padStart(2, '0')}`;
    if (!used.has(candidate)) return candidate;
  }
  return null;
}

/** Puts every drawn alternate right after the character it belongs to. */
export function withAlternates<T extends { glyphName: string }>(
  entries: readonly T[],
  glyphNames: readonly string[],
  make: (base: T, name: string) => T,
): T[] {
  const byBase = new Map<string, string[]>();
  for (const name of glyphNames) {
    const alternate = alternateOf(name);
    if (alternate) byBase.set(alternate.base, [...(byBase.get(alternate.base) ?? []), name]);
  }
  return entries.flatMap((entry) => [
    entry,
    ...(byBase.get(entry.glyphName) ?? []).sort().map((name) => make(entry, name)),
  ]);
}

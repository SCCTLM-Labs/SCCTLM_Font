// Panel warnings. In the "missing characters" line every character is a button that shows its cell.

import { getUnicodePresetsForCategory } from '../data/unicode-presets';
import type { UfoGlyph } from '../core/types';

const MISSING = /^Còn thiếu \d+ ký tự: (.+)$/;

const GLYPH_OF_CHAR = new Map(
  (['basic-latin', 'vietnamese', 'digits-punctuation', 'symbols'] as const)
    .flatMap((category) => [...getUnicodePresetsForCategory(category)])
    .map((entry) => [entry.char, entry.glyphName]),
);

interface Props {
  warnings: readonly string[];
  glyphs: Record<string, UfoGlyph>;
  onGoToGlyph(glyphName: string): void;
}

export function WarningList({ warnings, glyphs, onGoToGlyph }: Props) {
  if (warnings.length === 0) return null;
  return (
    <ul className="warn-list">
      {warnings.map((warning, i) => {
        const listed = MISSING.exec(warning);
        if (!listed) return <li key={i}>{warning}</li>;
        // Characters drawn since the check drop out of the line by themselves.
        // One code point per entry with a space between, so the space character itself survives.
        const left = Array.from(listed[1]!).filter((_, at) => at % 2 === 0).filter((char) => {
          const name = GLYPH_OF_CHAR.get(char);
          return name !== undefined && !glyphs[name];
        });
        if (left.length === 0) return <li key={i}>Đã bổ sung đủ các ký tự còn thiếu.</li>;
        return (
          <li key={i}>
            Còn thiếu {left.length} ký tự (bấm vào ký tự để đi tới):{' '}
            {left.map((char) => (
              <button
                key={char}
                type="button"
                className="warn-char"
                title={`Đi tới ${GLYPH_OF_CHAR.get(char)}`}
                onClick={() => onGoToGlyph(GLYPH_OF_CHAR.get(char)!)}
              >
                {char === ' ' ? 'dấu cách' : char}
              </button>
            ))}
          </li>
        );
      })}
    </ul>
  );
}

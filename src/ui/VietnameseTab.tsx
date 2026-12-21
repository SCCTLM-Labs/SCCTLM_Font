import { isDeleteKey } from '../bridge/platform';
// "Dấu Việt" tab: pick a mark, see every letter that uses it, fix one and sync the rest.

import { useMemo, useState, type ReactNode } from 'react';
import { syncableMark } from '../core/mark-sync';
import type { UfoGlyph } from '../core/types';
import { VIETNAMESE_PRESETS, type UnicodePresetEntry } from '../data/unicode-presets';
import { buildPreview, previewFrame, type PreviewFrame } from './UnicodeGrid';

const MARKS = [
  { id: 'acutecomb', label: 'Sắc' },
  { id: 'gravecomb', label: 'Huyền' },
  { id: 'hookabovecomb', label: 'Hỏi' },
  { id: 'tildecomb', label: 'Ngã' },
  { id: 'dotbelowcomb', label: 'Nặng' },
  { id: 'circumflexcomb', label: 'Mũ (â ê ô)' },
  { id: 'brevecomb', label: 'Trăng (ă)' },
  { id: 'horncomb', label: 'Móc (ơ ư)' },
] as const;

interface Props {
  glyphs: Record<string, UfoGlyph>;
  busy: boolean;
  onSelectGlyph(glyphName: string): void;
  onOpenArtboard(glyphName: string): void;
  onSyncMark(glyphName: string): void;
  onGenerate(): void;
  onLinkBases(): void;
  onDeleteGlyph(glyphName: string): void;
  /** Anchor editor of the selected glyph. */
  children: ReactNode;
}

function Letter(props: {
  glyph: UfoGlyph | undefined;
  glyphs: Record<string, UfoGlyph>;
  frame: PreviewFrame;
  char: string;
}) {
  const { glyph, glyphs, frame, char } = props;
  const preview = glyph ? buildPreview(glyph, glyphs, frame) : null;
  if (!preview) return <span className="vi-missing">{char}</span>;
  return (
    <svg viewBox={preview.viewBox} preserveAspectRatio="xMidYMid meet">
      <g transform="scale(1,-1)">
        <path d={preview.d} fill="currentColor" fillRule="evenodd" />
      </g>
    </svg>
  );
}

export function VietnameseTab(props: Props) {
  const { glyphs, busy, onSelectGlyph, onOpenArtboard, onSyncMark, onGenerate, onLinkBases, onDeleteGlyph, children } = props;
  const [mark, setMark] = useState<string>(MARKS[0].id);
  const [picked, setPicked] = useState<string | null>(null);
  const frame = useMemo(() => previewFrame(glyphs), [glyphs]);

  const letters = VIETNAMESE_PRESETS.filter((entry) => entry.recipe?.marks.includes(mark));
  // The accent itself and the bare letters, so their anchors stay reachable.
  const baseNames = new Set(letters.map((entry) => entry.recipe!.base));
  const sources = [mark, ...baseNames];
  const usable = (entry: UnicodePresetEntry) => syncableMark(entry.glyphName) !== null && glyphs[entry.glyphName];
  const names = [...sources, ...letters.map((entry) => entry.glyphName)];
  const selected =
    picked && names.includes(picked) ? picked : (letters.find(usable)?.glyphName ?? letters[0]?.glyphName ?? mark);
  const charOf = (name: string) => VIETNAMESE_PRESETS.find((entry) => entry.glyphName === name)?.char ?? name;
  const canSync = syncableMark(selected) === mark && Boolean(glyphs[selected]);

  const pick = (name: string) => {
    setPicked(name);
    onSelectGlyph(name);
  };

  const cell = (name: string, label: string) => (
    <button
      key={name}
      type="button"
      aria-pressed={selected === name}
      className={`ug-cell vi-cell ${selected === name ? 'is-selected' : ''}`}
      onClick={() => pick(name)}
      onDoubleClick={() => onOpenArtboard(name)}
    >
      <div className="ug-cell-preview">
        <Letter frame={frame} glyph={glyphs[name]} glyphs={glyphs} char={label} />
      </div>
      <div className="ug-cell-name">{label}</div>
    </button>
  );

  return (
    <section
      className="ug-layout"
      role="tabpanel"
      aria-label="Không gian Dấu Việt"
      onKeyDown={(e) => {
        if (!isDeleteKey(e.key) || busy || !(e.target as Element).closest('.ug-cell')) return;
        if (glyphs[selected]) onDeleteGlyph(selected);
      }}
    >
      <div className="sc-card ug-side">
        <h2 className="sc-card-title">Bộ Dấu</h2>
        <div className="ug-categories" role="group" aria-label="Chọn dấu">
          {MARKS.map((entry) => (
            <button
              key={entry.id}
              type="button"
              aria-pressed={mark === entry.id}
              className={`ug-category ${mark === entry.id ? 'on' : ''}`}
              onClick={() => {
                setMark(entry.id);
                setPicked(null);
              }}
            >
              {entry.label}
            </button>
          ))}
        </div>
      </div>

      <div className="sc-card ug-main">
        <h2 className="sc-card-title">Chữ đang dùng dấu này ({letters.length})</h2>
        <div className="vi-scroll">
          <div className="vi-grid">{letters.map((entry) => cell(entry.glyphName, entry.char))}</div>
          <p className="muted fs-xs">Dấu rời và chữ gốc (để chỉnh anchor)</p>
          <div className="vi-grid">{sources.map((name) => cell(name, name === mark ? 'Dấu' : charOf(name)))}</div>
        </div>
      </div>

      <div className="ug-actions">
        <div className="sc-card">
          <h2 className="sc-card-title">Sửa dấu</h2>
          <div className="ug-big vi-big">
            <Letter frame={frame} glyph={glyphs[selected]} glyphs={glyphs} char={charOf(selected)} />
          </div>
          <p className="muted fs-xs" style={{ margin: 0 }}>
            {mark === 'horncomb'
              ? 'Móc dính liền thân chữ nên không đồng bộ được: sửa trực tiếp trên ơ, ư.'
              : canSync
                ? 'Sửa dấu trên chữ này trong Illustrator, đọc lại file, rồi đồng bộ.'
                : 'Để đồng bộ, chọn chữ chỉ có một dấu và đã vẽ (ví dụ á, â, ă).'}
          </p>
          <button type="button" className="btn" disabled={busy} onClick={() => onOpenArtboard(selected)}>
            Mở trong Illustrator
          </button>
          <button type="button" className="btn btn-primary" disabled={busy || !canSync} onClick={() => onSyncMark(selected)}>
            Đồng bộ dấu này sang chữ khác
          </button>
        </div>
        <div className="sc-card">
          <h2 className="sc-card-title">Tạo chữ có dấu</h2>
          <button type="button" className="btn" disabled={busy} onClick={onGenerate}>
            Tạo 134 chữ Tiếng Việt
          </button>
          <button type="button" className="btn" disabled={busy} onClick={onLinkBases} title="Sửa chữ gốc thì á, ấ, ạ… đổi theo; nét dấu giữ nguyên">
            Liên kết chữ có dấu với chữ gốc
          </button>
        </div>
        {children}
      </div>
    </section>
  );
}

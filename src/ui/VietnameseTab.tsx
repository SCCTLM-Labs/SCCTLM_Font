import { isDeleteKey } from '../bridge/platform';
// "Dấu Việt" tab: pick a mark, see every letter that uses it, fix one and sync the rest.

import { useMemo, useState, type ReactNode } from 'react';
import { adjustUpperMarks, type MarkAdjust } from '../core/mark-scale';
import { syncableMark } from '../core/mark-sync';
import type { UfoGlyph } from '../core/types';
import { VIETNAMESE_PRESETS, type UnicodePresetEntry } from '../data/unicode-presets';
import { buildPreview, previewFrame, type PreviewFrame } from './UnicodeGrid';
import type { MarkId } from './SetSidebar';

interface Props {
  mark: MarkId;
  sidebar: ReactNode;
  glyphs: Record<string, UfoGlyph>;
  busy: boolean;
  onSelectGlyph(glyphName: string): void;
  onOpenArtboard(glyphName: string): void;
  onSyncMark(glyphName: string): void;
  /** Resize or move the accents of the capitals, relative to where they are now. */
  onAdjustUpperMarks(adjust: MarkAdjust): void;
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
        <path d={preview.d} fill="currentColor" fillRule="nonzero" />
      </g>
    </svg>
  );
}

export function VietnameseTab(props: Props) {
  const { mark, sidebar, glyphs, busy, onSelectGlyph, onOpenArtboard, onSyncMark, onAdjustUpperMarks, onGenerate, onLinkBases, onDeleteGlyph, children } = props;
  const [picked, setPicked] = useState<string | null>(null);
  const frame = useMemo(() => previewFrame(glyphs), [glyphs]);
  const [percent, setPercent] = useState(100);
  const [move, setMove] = useState({ x: 0, y: 0 });
  const [moveDot, setMoveDot] = useState(false);
  const [hornLetters, setHornLetters] = useState(false);
  const adjust = useMemo(
    () => ({ scale: percent / 100, dx: move.x, dy: move.y, moveDot, hornLetters }),
    [percent, move, moveDot, hornLetters],
  );
  const adjusted = useMemo(() => adjustUpperMarks(glyphs, adjust).updated, [glyphs, adjust]);
  const reset = () => {
    setPercent(100);
    setMove({ x: 0, y: 0 });
  };
  const arrow = (label: string, x: number, y: number, title: string, place: string) => (
    <button
      type="button"
      className={`btn vi-arrow ${place}`}
      title={`${title} (giữ Shift: bước 1)`}
      aria-label={title}
      onClick={(e) => {
        const step = e.shiftKey ? 1 : 5;
        setMove((now) => ({ x: now.x + x * step, y: now.y + y * step }));
      }}
    >
      {label}
    </button>
  );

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

  // Capital shown in the size preview: the selected one, else the first that uses this mark.
  const capital = [selected, ...letters.map((entry) => entry.glyphName)].find(
    (name) => /^[A-Z]/.test(name) && glyphs[name] && letters.some((entry) => entry.glyphName === name),
  );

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
        {sidebar}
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
        {capital && (
          <div className="sc-card">
            <h2 className="sc-card-title">Dấu chữ hoa</h2>
            <div className="ug-big vi-big">
              <Letter
                frame={frame}
                glyph={adjusted.find((g) => g.name === capital) ?? glyphs[capital]}
                glyphs={glyphs}
                char={charOf(capital)}
              />
            </div>
            <label className="vi-size">
              <span>Cỡ dấu</span>
              <input type="range" min={50} max={150} step={1} value={percent} onChange={(e) => setPercent(Number(e.target.value))} />
              <b>{percent}%</b>
            </label>
            <div className="vi-move">
              <div className="vi-pad">
                {arrow('↑', 0, 1, 'Dời dấu lên', 'up')}
                {arrow('←', -1, 0, 'Dời dấu sang trái', 'left')}
                {arrow('→', 1, 0, 'Dời dấu sang phải', 'right')}
                {arrow('↓', 0, -1, 'Dời dấu xuống', 'down')}
              </div>
              <div className="vi-offset">
                <span>Ngang <b>{move.x}</b></span>
                <span>Dọc <b>{move.y}</b></span>
                <button type="button" className="btn" disabled={percent === 100 && !move.x && !move.y} onClick={reset}>
                  Đặt lại
                </button>
              </div>
            </div>
            <label className="vi-check">
              <input type="checkbox" checked={moveDot} onChange={(e) => setMoveDot(e.target.checked)} />
              <span>Dời cả dấu nặng</span>
            </label>
            <label className="vi-check">
              <input type="checkbox" checked={hornLetters} onChange={(e) => setHornLetters(e.target.checked)} />
              <span>Chỉnh cả dấu thanh trên Ơ, Ư (râu giữ nguyên)</span>
            </label>
            <p className="muted fs-xs" style={{ margin: 0 }}>
              So với hiện tại, áp dụng cho chữ hoa có dấu của master đang chọn. Sau đó vẫn chỉnh tay từng chữ được.
            </p>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || adjusted.length === 0}
              onClick={() => {
                onAdjustUpperMarks(adjust);
                reset();
              }}
            >
              Áp dụng cho chữ hoa
            </button>
          </div>
        )}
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

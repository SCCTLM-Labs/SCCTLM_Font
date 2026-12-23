import { isDeleteKey } from '../bridge/platform';
import { alternateOf, withAlternates } from '../core/alternates';
import { getPresetByGlyphName } from '../data/unicode-presets';
import { useEffect, useMemo, useRef, useState, type RefObject, type ReactNode } from 'react';
import {
  formatCodePoint,
  formatCodepoints,
  getUnicodePresetsForCategory,
  type UnicodeCategoryId,
  type UnicodePresetEntry,
} from '../data/unicode-presets';
import { flattenGlyphContours, getGlyphStatus, type GlyphStatus } from '../core/diacritic-composer';
import { syncableMark } from '../core/mark-sync';
import { customEntryList } from '../core/custom-entries';
import { tr } from './i18n';
import type { UfoGlyph } from '../core/types';
import { contourBounds, contoursToPathData } from './path-data';

export interface GuideMetricValues {
  capHeight: number;
  xHeight: number;
  ascender: number;
  descender: number;
}

export interface UnicodeGridProps {
  glyphs: Record<string, UfoGlyph>;
  /** Why a glyph does not interpolate yet, by name; null with a single master. */
  mismatches?: Record<string, string[]> | null;
  /** Mismatched glyphs that Auto-Fix can work on. */
  fixable?: readonly string[];
  onFixGlyph?(glyphName: string): void;
  busy?: boolean;
  onAssignCell(entry: UnicodePresetEntry): void;
  onBatchAssign(sequence: string): void;
  /** Assign every selected Illustrator object using its name (uniXXXX) as the character. */
  onNamedAssign?(): void;
  /** Creates one Illustrator artboard (with guides) per listed glyph. */
  onCreateArtboards?(entries: UnicodePresetEntry[], refreshGuides?: boolean): void;
  /** Heights drawn as guides on every artboard (font units); freely editable. */
  guideMetrics?: GuideMetricValues;
  onGuideMetricsChange?(next: GuideMetricValues): void;
  /** Jumps to the glyph's artboard in Illustrator (double-click on a cell). */
  onOpenArtboard?(glyphName: string): void;
  /** Reads every artboard of the Illustrator document back into the font. */
  onReadArtboards?(): void;
  /** Reads every set .ai file of the active master and opens the preview. */
  onReadGlyphFiles?(): void;
  onSendToAI(glyphName: string): void;
  /** A glyph to show and select, e.g. when coming from the compatibility list. */
  /** The character set showing, owned by the caller together with the sidebar. */
  category: UnicodeCategoryId;
  onCategory(id: UnicodeCategoryId): void;
  sidebar: ReactNode;
  focusGlyph?: string | null;
  onFocusDone?(): void;
  /** Removes the glyph from every master (right-click menu). */
  onDeleteGlyph?(glyphName: string): void;
  /** Adds another drawing of this character (right-click menu). */
  onAddAlternate?(glyphName: string): void;
  /** Copies this glyph's mark to every letter using it (right-click menu). */
  onSyncMark?(glyphName: string): void;
  onCheckMissing?(): void;
  onAutoSpace?(): void;
  onDecompose?(glyphName: string): void;
  onSelectGlyph?(glyphName: string): void;
}

interface PreviewData {
  d: string;
  viewBox: string;
}

const CELL_GAP = 6;
function storedSize(key: string, fallback: number): number {
  try {
    return Number(localStorage.getItem(key)) || fallback;
  } catch {
    return fallback;
  }
}

/** Slider drawn as a filled bar; Ctrl + wheel over `target` changes it too. */
function SizeBar(props: {
  label: string;
  storageKey: string;
  min: number;
  max: number;
  value: number;
  target: RefObject<HTMLDivElement | null>;
  onChange(next: number): void;
}) {
  const { label, storageKey, min, max, value, target, onChange } = props;
  const set = (next: number) => {
    const clamped = Math.max(min, Math.min(max, next));
    try {
      localStorage.setItem(storageKey, String(clamped));
    } catch {
      // The size is then only kept for this session.
    }
    onChange(clamped);
  };
  useEffect(() => {
    const el = target.current;
    if (!el) return;
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      set(value - Math.sign(event.deltaY) * 8);
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  });
  return (
    <label className="ug-bar">
      <i style={{ width: `${(100 * (value - min)) / (max - min)}%` }} />
      <span>{label}</span>
      <b>{value}</b>
      <input type="range" min={min} max={max} value={value} onChange={(e) => set(Number(e.target.value))} />
    </label>
  );
}
const STATUS_DOT: Record<GlyphStatus, string> = {
  empty: 'dot empty',
  direct: 'dot direct',
  component: 'dot component',
  overridden: 'dot overridden',
};
const STATUS_TEXT: Record<GlyphStatus, string> = {
  empty: 'ug-cell-status empty',
  direct: 'ug-cell-status direct',
  component: 'ug-cell-status component',
  overridden: 'ug-cell-status overridden',
};
const STATUS_LABEL: Record<GlyphStatus, string> = {
  empty: 'Trống',
  direct: 'Trực tiếp',
  component: 'Thành phần',
  overridden: 'Ghi đè',
};

function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return '0';
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

/** One frame for every glyph, so previews keep the sizes the letters were drawn at. */
export interface PreviewFrame {
  width: number;
  top: number;
  bottom: number;
}

/** Horizontal centre of a glyph: its advance, or its ink for zero-width marks. */
function centerOf(advance: number, minX: number, maxX: number): number {
  return advance > 0 ? advance / 2 : (minX + maxX) / 2;
}

export function previewFrame(glyphs: Record<string, UfoGlyph>): PreviewFrame {
  let half = 350;
  let top = 800;
  let bottom = -200;
  for (const glyph of Object.values(glyphs)) {
    try {
      const bounds = contourBounds(flattenGlyphContours(glyph, glyphs));
      if (!bounds) continue;
      const center = centerOf(glyph.advanceWidth, bounds.minX, bounds.maxX);
      half = Math.max(half, center - bounds.minX, bounds.maxX - center, glyph.advanceWidth / 2);
      top = Math.max(top, bounds.maxY);
      bottom = Math.min(bottom, bounds.minY);
    } catch {
      // A broken glyph has no preview and does not widen the frame.
    }
  }
  return { width: half * 2 + 40, top: top + 20, bottom: bottom - 20 };
}

export function buildPreview(
  glyph: UfoGlyph,
  glyphs: Record<string, UfoGlyph>,
  frame: PreviewFrame,
): PreviewData | null {
  try {
    const contours = flattenGlyphContours(glyph, glyphs);
    if (contours.length === 0) return null;
    const bounds = contourBounds(contours);
    if (!bounds) return null;
    const d = contoursToPathData(contours);
    if (!d) return null;
    const x = centerOf(glyph.advanceWidth, bounds.minX, bounds.maxX) - frame.width / 2;
    return {
      d,
      viewBox: `${formatNumber(x)} ${formatNumber(-frame.top)} ${formatNumber(frame.width)} ${formatNumber(frame.top - frame.bottom)}`,
    };
  } catch {
    return null;
  }
}
function parseSearchCodepoint(query: string): number | null {
  const q = query.trim().toLowerCase();
  const uPlus = /^u\s*\+?\s*([0-9a-f]{1,6})$/.exec(q);
  if (uPlus) {
    const cp = parseInt(uPlus[1], 16);
    return cp <= 0x10ffff ? cp : null;
  }
  const prefix = /^0x([0-9a-f]{1,6})$/.exec(q);
  if (prefix) {
    const cp = parseInt(prefix[1], 16);
    return cp <= 0x10ffff ? cp : null;
  }
  if (/^[0-9a-f]{4,6}$/.test(q)) {
    const cp = parseInt(q, 16);
    return cp <= 0x10ffff ? cp : null;
  }
  return null;
}

function matchesEntry(entry: UnicodePresetEntry, query: string, codepointFilter: number | null): boolean {
  if (codepointFilter !== null) return entry.codepoints.includes(codepointFilter);
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (entry.glyphName.toLowerCase().includes(q)) return true;
  if (entry.char && entry.char.toLowerCase().includes(q)) return true;
  return entry.codepoints.some((cp) => formatCodePoint(cp).toLowerCase().includes(q));
}

function displayChar(entry: UnicodePresetEntry): string {
  if (entry.category === 'dau') {
    if (!entry.char) return '◌';
    return `◌${entry.char}`;
  }
  return entry.char || '◌';
}

export function UnicodeGrid({
  glyphs,
  mismatches = null,
  fixable,
  onFixGlyph,
  busy = false,
  onAssignCell,
  onBatchAssign,
  onNamedAssign,
  onCreateArtboards,
  onReadArtboards,
  onReadGlyphFiles,
  onOpenArtboard,
  guideMetrics,
  onGuideMetricsChange,
  onSendToAI,
  category: activeCategory,
  onCategory: setActiveCategory,
  sidebar,
  focusGlyph,
  onFocusDone,
  onDeleteGlyph,
  onAddAlternate,
  onSyncMark,
  onCheckMissing,
  onAutoSpace,
  onDecompose,
  onSelectGlyph,
}: UnicodeGridProps) {
  const [query, setQuery] = useState('');
  // Narrow panels only: shows the less used actions of the bottom dock.
  const [more, setMore] = useState(false);
  const [selectedName, setSelectedName] = useState<string | null>(null);
  const [batchSequence, setBatchSequence] = useState('ABCDEF');
  const [customEntries, setCustomEntries] = useState<UnicodePresetEntry[]>([]);
  const [customChar, setCustomChar] = useState('');
  const [customHex, setCustomHex] = useState('');
  const [customName, setCustomName] = useState('');
  const [customError, setCustomError] = useState('');
  const [scrollTop, setScrollTop] = useState(0);
  const [viewport, setViewport] = useState({ width: 320, height: 360 });
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; entry: UnicodePresetEntry } | null>(null);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKey);
    // Not 'scroll': selecting a glyph resizes the list, which scrolls it and would close the menu at once.
    window.addEventListener('wheel', close, true);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('wheel', close, true);
    };
  }, [menu]);

  // Recomputed on every glyph map change so a base/mark update refreshes all dependent thumbnails.
  const previews = useMemo(() => {
    const out: Record<string, PreviewData | null> = {};
    const frame = previewFrame(glyphs);
    for (const [name, glyph] of Object.entries(glyphs)) {
      out[name] = buildPreview(glyph, glyphs, frame);
    }
    return out;
  }, [glyphs]);

  const glyphNames = Object.keys(glyphs).join(' ');
  const entries = useMemo(() => {
    const plain =
      activeCategory === 'custom'
        ? customEntryList(glyphs, customEntries)
        : getUnicodePresetsForCategory(activeCategory);
    return withAlternates<UnicodePresetEntry>(plain, glyphNames.split(' '), (base, glyphName) => ({
      ...base,
      glyphName,
      codepoints: [],
      recipe: undefined,
    }));
  }, [activeCategory, customEntries, glyphNames]); // glyphNames stands for glyphs here

  const codepointFilter = useMemo(() => parseSearchCodepoint(query), [query]);
  const filtered = useMemo(
    () => entries.filter((entry) => matchesEntry(entry, query, codepointFilter)),
    [entries, query, codepointFilter],
  );

  const completedCount = useMemo(
    () => entries.reduce((sum, entry) => sum + (glyphs[entry.glyphName] !== undefined ? 1 : 0), 0),
    [entries, glyphs],
  );

  const selectedEntry = useMemo(
    () => entries.find((entry) => entry.glyphName === selectedName) ?? null,
    [entries, selectedName],
  );
  const selectedGlyph = selectedEntry ? glyphs[selectedEntry.glyphName] ?? null : null;
  const selectedStatus = getGlyphStatus(selectedGlyph);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const update = () => {
      setViewport({ width: el.clientWidth || 320, height: el.clientHeight || 360 });
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    setScrollTop(0);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [activeCategory, query]);

  const [cellSize, setCellSize] = useState(() => storedSize('scctlm.cell', 84));
  const [previewSize, setPreviewSize] = useState(() => storedSize('scctlm.preview', 170));
  const previewRef = useRef<HTMLDivElement | null>(null);
  const ROW_HEIGHT = Math.round(cellSize * 1.3) + CELL_GAP;
  const columns = Math.max(1, Math.floor((viewport.width + CELL_GAP) / (cellSize + CELL_GAP)));
  const totalRows = Math.ceil(filtered.length / columns);
  const overscan = 2;
  const startRow = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - overscan);
  const endRow = Math.min(totalRows, Math.ceil((scrollTop + viewport.height) / ROW_HEIGHT) + overscan);
  const slice = filtered.slice(startRow * columns, endRow * columns);

  useEffect(() => {
    if (!focusGlyph) return;
    const category = getPresetByGlyphName(alternateOf(focusGlyph)?.base ?? focusGlyph)?.category ?? 'custom';
    if (activeCategory !== category || query) {
      setActiveCategory(category);
      setQuery('');
      return;
    }
    // The list now shows that category: select the glyph and bring its row into view.
    setSelectedName(focusGlyph);
    onSelectGlyph?.(focusGlyph);
    const index = filtered.findIndex((entry) => entry.glyphName === focusGlyph);
    if (index >= 0 && scrollRef.current) scrollRef.current.scrollTop = Math.floor(index / columns) * ROW_HEIGHT;
    scrollRef.current?.scrollIntoView({ block: 'nearest' });
    onFocusDone?.();
  }, [focusGlyph, activeCategory, setActiveCategory, query, filtered, columns, ROW_HEIGHT, onSelectGlyph, onFocusDone]);

  const selectEntry = (entry: UnicodePresetEntry) => {
    setSelectedName(entry.glyphName);
    onSelectGlyph?.(entry.glyphName);
  };

  const handleAddCustom = () => {
    setCustomError('');
    let cp: number | null = null;
    const hex = customHex.trim().replace(/^u\+?/i, '').replace(/^0x/i, '');
    if (hex) {
      if (!/^[0-9a-f]{1,6}$/i.test(hex)) {
        setCustomError('Unicode hex phải gồm 1–6 chữ số hex (ví dụ 1EA5).');
        return;
      }
      cp = parseInt(hex, 16);
    } else if (customChar) {
      cp = customChar.codePointAt(0) ?? null;
    }
    if (cp === null || !Number.isInteger(cp) || cp < 0 || cp > 0x10ffff) {
      setCustomError('Nhập một ký tự hoặc mã Unicode hợp lệ.');
      return;
    }
    if (cp >= 0xd800 && cp <= 0xdfff) {
      setCustomError('Mã surrogate không phải ký tự hợp lệ.');
      return;
    }
    const hexLabel = cp.toString(16).toUpperCase().padStart(4, '0');
    const glyphName = customName.trim() || `uni${hexLabel}`;
    if (!/^[A-Za-z0-9_.-]+$/.test(glyphName)) {
      setCustomError('Tên glyph chỉ được chứa chữ cái, chữ số, gạch dưới, gạch ngang hoặc dấu chấm.');
      return;
    }
    if (customEntries.some((entry) => entry.glyphName === glyphName)) {
      setCustomError(`Glyph tùy chỉnh "${glyphName}" đã tồn tại.`);
      return;
    }
    const entry: UnicodePresetEntry = {
      glyphName,
      char: String.fromCodePoint(cp),
      codepoints: [cp],
      category: 'custom',
    };
    setCustomEntries((prev) => [...prev, entry]);
    setSelectedName(glyphName);
    onSelectGlyph?.(glyphName);
    setCustomChar('');
    setCustomHex('');
    setCustomName('');
  };

  return (
    <section
      className="ug-layout"
      onKeyDown={(e) => {
        // Only while a glyph cell has focus, so typing in a field never deletes anything.
        if (!isDeleteKey(e.key) || busy || !(e.target as Element).closest('.ug-cell')) return;
        if (selectedName && glyphs[selectedName]) onDeleteGlyph?.(selectedName);
      }}
    >
      <div className="sc-card ug-side">
        {sidebar}

        <span className="badge badge-muted tabular">
          {tr('{0} / {1} hoàn tất', completedCount, entries.length)}
        </span>
      </div>

      <div className="sc-card ug-main">
        <div className="ug-search-row">
          <svg className="ug-search-icon" viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={tr('Tìm ký tự, tên glyph hoặc U+1EA5')}
            spellCheck={false}
            aria-label="Tìm ký tự Unicode"
            className="sc-input grow"
          />
          <span className="ug-count">
            {tr('{0} hiện · {1}/{2} xong', filtered.length, completedCount, entries.length)}
          </span>
        </div>

        <SizeBar label={tr('Cỡ ô')} storageKey="scctlm.cell" min={60} max={220} value={cellSize} target={scrollRef} onChange={setCellSize} />
        {activeCategory === 'custom' && (
          <div className="sc-subcard sc-stack sc-stack-md">
            <div className="sc-grid-3">
              <input
                value={customChar}
                onChange={(e) => setCustomChar(e.target.value)}
                placeholder={tr('Ký tự')}
                aria-label="Ký tự tùy chỉnh"
                className="sc-input"
              />
              <input
                value={customHex}
                onChange={(e) => setCustomHex(e.target.value)}
                placeholder="U+XXXX"
                spellCheck={false}
                aria-label="Mã Unicode hex tùy chỉnh"
                className="sc-input mono"
              />
              <input
                value={customName}
                onChange={(e) => setCustomName(e.target.value)}
                placeholder={tr('Tên glyph')}
                spellCheck={false}
                aria-label="Tên glyph tùy chỉnh"
                className="sc-input"
              />
            </div>
            <div className="sc-row sc-row-between">
              <button type="button" onClick={handleAddCustom} className="btn btn-sm">
                {tr('Thêm ô tùy chỉnh')}
              </button>
              {customError && <span className="fs-xs text-err">{customError}</span>}
            </div>
          </div>
        )}

        <div
          ref={scrollRef}
          onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
          className="ug-scroll"
        >
          {filtered.length === 0 ? (
            <div className="sc-empty" style={{ border: 0, height: '100%', minHeight: 128 }}>
              {tr('Không có ký tự khớp bộ lọc.')}
            </div>
          ) : (
            <div className="relative" style={{ height: totalRows * ROW_HEIGHT + CELL_GAP, position: 'relative' }}>
              <div
                style={{
                  position: 'absolute',
                  left: 0,
                  right: 0,
                  top: startRow * ROW_HEIGHT,
                  display: 'grid',
                  gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
                  gap: `${CELL_GAP}px`,
                  padding: `${CELL_GAP}px`,
                }}
              >
                {slice.map((entry) => {
                  const glyph = glyphs[entry.glyphName] ?? null;
                  const status = getGlyphStatus(glyph);
                  const preview = previews[entry.glyphName] ?? null;
                  const isSelected = entry.glyphName === selectedName;
                  return (
                    <button
                      key={entry.glyphName}
                      type="button"
                      onClick={() => selectEntry(entry)}
                      onDoubleClick={() => onOpenArtboard?.(entry.glyphName)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        selectEntry(entry);
                        // Keep the menu inside the panel.
                        setMenu({
                          x: Math.max(4, Math.min(e.clientX, window.innerWidth - 172)),
                          y: Math.max(4, Math.min(e.clientY, window.innerHeight - 232)),
                          entry,
                        });
                      }}
                      title={`${entry.glyphName} ${formatCodepoints(entry.codepoints)} (${STATUS_LABEL[status]}) — nhấn đúp để mở artboard`}
                      aria-pressed={isSelected}
                      style={{ height: ROW_HEIGHT - CELL_GAP }}
                      className={`ug-cell ${isSelected ? 'is-selected' : ''}`}
                    >
                      <div className="ug-cell-top">
                        <span className="ug-cell-char">{displayChar(entry)}</span>
                        {glyph && mismatches?.[entry.glyphName] && (
                          <span className="ug-nomatch" title={`Variable chưa khớp\n${mismatches[entry.glyphName]!.join('\n')}`}>
                            ≠
                          </span>
                        )}
                        <span className={STATUS_DOT[status]} aria-label={STATUS_LABEL[status]} />
                      </div>
                      <div className="ug-cell-preview">
                        {preview ? (
                          <svg viewBox={preview.viewBox} preserveAspectRatio="xMidYMid meet">
                            <g transform="scale(1,-1)">
                              <path d={preview.d} fill="#f2f2f2" fillRule="nonzero" />
                            </g>
                          </svg>
                        ) : (
                          <span className="ug-cell-empty">—</span>
                        )}
                      </div>
                      <div className="ug-cell-meta">
                        <div className="ug-cell-name">{entry.glyphName}</div>
                        <div className="ug-cell-cp">
                          {entry.codepoints.length > 0
                            ? formatCodepoints(entry.codepoints)
                            : alternateOf(entry.glyphName)
                              ? tr('thay thế')
                              : tr('nội bộ')}
                        </div>
                        <div className={STATUS_TEXT[status]}>{tr(STATUS_LABEL[status])}</div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

      </div>

      <div className={`ug-actions ${more ? 'open' : ''}`}>
        <div className="sc-card sc-stack ug-card-detail">
          <div ref={previewRef} className="ug-big" style={{ height: previewSize }}>
            {selectedEntry && previews[selectedEntry.glyphName] ? (
              <svg viewBox={previews[selectedEntry.glyphName]!.viewBox} preserveAspectRatio="xMidYMid meet">
                <g transform="scale(1,-1)">
                  <path d={previews[selectedEntry.glyphName]!.d} fillRule="nonzero" />
                </g>
              </svg>
            ) : selectedEntry ? (
              <span style={{ fontSize: previewSize * 0.6 }}>{displayChar(selectedEntry)}</span>
            ) : (
              <span>{tr('Chọn một chữ để xem')}</span>
            )}
          </div>
          <SizeBar label={tr('Cỡ xem')} storageKey="scctlm.preview" min={100} max={420} value={previewSize} target={previewRef} onChange={setPreviewSize} />
        <div className="ug-detail">
          {selectedEntry ? (
            <>
              <div className="sc-row sc-row-between">
                <div className="sc-stack sc-stack-sm" style={{ minWidth: 0 }}>
                  <div className="ug-detail-name">
                    {displayChar(selectedEntry)} · {selectedEntry.glyphName}
                  </div>
                  <div className="ug-detail-meta">
                    {selectedEntry.codepoints.length > 0 ? formatCodepoints(selectedEntry.codepoints) : tr(alternateOf(selectedEntry.glyphName) ? 'ký tự thay thế' : 'dấu nội bộ')} ·{' '}
                    <span className={STATUS_TEXT[selectedStatus].replace('ug-cell-status ', '')}>{tr(STATUS_LABEL[selectedStatus])}</span>
                  </div>
                </div>
                <span className={STATUS_DOT[selectedStatus]} />
              </div>
              {mismatches && selectedGlyph && (
                <div className={`ug-match ${mismatches[selectedEntry.glyphName] ? 'bad' : ''}`} role="status">
                  <b>{mismatches[selectedEntry.glyphName] ? '✗ Variable chưa khớp' : '✓ Variable đã khớp'}</b>
                  {mismatches[selectedEntry.glyphName]?.slice(0, 6).map((line) => <div key={line}>{line}</div>)}
                  {onFixGlyph && fixable?.includes(selectedEntry.glyphName) && (
                    <button
                      type="button"
                      className="btn btn-amber btn-sm ug-fix"
                      disabled={busy}
                      onClick={() => onFixGlyph(selectedEntry.glyphName)}
                    >
                      Auto-Fix chữ này
                    </button>
                  )}
                </div>
              )}
              <div className="sc-row sc-row-tight">
                <button
                  type="button"
                  onClick={() => onAssignCell(selectedEntry)}
                  disabled={busy}
                  title="Gán trực tiếp Mode A; với glyph ghép, thao tác này thay thành phần bằng vector AI đang chọn."
                  className="btn btn-blue btn-sm"
                >
                  {tr('Gán từ AI')}
                </button>
                <button
                  type="button"
                  onClick={() => onSendToAI(selectedEntry.glyphName)}
                  disabled={busy || !selectedGlyph}
                  className="btn btn-sm"
                >
                  {tr('Gửi sang AI')}
                </button>
                {onDecompose && (selectedStatus === 'component' || selectedStatus === 'overridden') && (
                  <button
                    type="button"
                    onClick={() => onDecompose(selectedEntry.glyphName)}
                    disabled={busy}
                    className="btn btn-amber btn-sm"
                  >
                    {tr('Tách')}
                  </button>
                )}
              </div>
            </>
          ) : (
            <p className="muted fs-xs" style={{ margin: 0 }}>
              {tr('Chọn 1 ô ký tự để gán nét từ AI, gửi sang Illustrator hoặc chỉnh anchor.')}
            </p>
          )}
        </div>
          {selectedEntry && onOpenArtboard && (
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => onOpenArtboard(selectedEntry.glyphName)}>
              {tr('Mở trong Illustrator')}
            </button>
          )}
        </div>

        {(onCreateArtboards || onReadArtboards) && (
          <div className="sc-card sc-stack ug-card-files">
            <h2 className="sc-card-title">{tr('File .ai của bộ chữ')}</h2>
            {onCreateArtboards && (
              <button type="button" onClick={() => onCreateArtboards(filtered)} disabled={busy || filtered.length === 0} className="btn">
                {tr('Tạo / mở file ({0} chữ)', filtered.length)}
              </button>
            )}
            {onReadGlyphFiles && (
              <button type="button" onClick={onReadGlyphFiles} disabled={busy} className="btn btn-primary">
                {tr('Đọc file và xem thử')}
              </button>
            )}
            {onReadArtboards && (
              <button type="button" onClick={onReadArtboards} disabled={busy} className="btn ug-read-open">
                {tr('Đọc file đang mở')}
              </button>
            )}
          </div>
        )}

        <button type="button" className="btn ug-more" aria-expanded={more} onClick={() => setMore(!more)}>
          {more ? `${tr('Thu gọn')} ▴` : `${tr('Thêm')} ▾`}
        </button>

        <div className="sc-card sc-stack">
          <h2 className="sc-card-title">{tr('Kiểm tra')}</h2>
          {onCheckMissing && (
            <button type="button" onClick={onCheckMissing} disabled={busy} className="btn">
              {tr('Kiểm tra chữ còn thiếu')}
            </button>
          )}
          {onAutoSpace && (
            <button type="button" onClick={onAutoSpace} disabled={busy} className="btn">
              {tr('Canh khoảng cách tự động…')}
            </button>
          )}
        </div>

        <details className="sc-card">
          <summary>{tr('Ít dùng')}</summary>
          <div className="sc-stack" style={{ marginTop: 10 }}>
        <div className="sc-row sc-row-tight">
          <input
            value={batchSequence}
            onChange={(e) => setBatchSequence(e.target.value)}
            placeholder="Chuỗi, ví dụ ABCDEF hoặc Tiếng Việt"
            spellCheck={false}
            aria-label="Chuỗi gán hàng loạt"
            className="sc-input grow"
          />
          <button
            type="button"
            onClick={() => onBatchAssign(batchSequence)}
            disabled={busy || batchSequence.length === 0}
            className="btn btn-blue"
          >
            Gán hàng loạt
          </button>
        </div>

          {onNamedAssign && (
            <button type="button" onClick={onNamedAssign} disabled={busy} className="btn">
              Gán theo tên object (uni1EA0…)
            </button>
          )}
            {guideMetrics && onGuideMetricsChange && (
              <div className="sc-stack sc-stack-md">
                <div className="sc-grid-2">
                  {(
                    [
                      ['capHeight', 'Cap height (chữ hoa)'],
                      ['xHeight', 'x-height (chữ thường)'],
                      ['ascender', 'Ascender'],
                      ['descender', 'Descender (âm)'],
                    ] as const
                  ).map(([key, label]) => (
                    <label className="field" key={key}>
                      <span className="field-label">{label}</span>
                      {/* Uncontrolled: a controlled number input loses a lone "-" while typing. */}
                      <input
                        key={guideMetrics[key]}
                        type="text"
                        inputMode="numeric"
                        defaultValue={guideMetrics[key]}
                        onBlur={(e) => {
                          const text = e.target.value.trim();
                          const value = Number(text);
                          if (text !== '' && Number.isFinite(value)) onGuideMetricsChange({ ...guideMetrics, [key]: value });
                          else e.target.value = String(guideMetrics[key]);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') e.currentTarget.blur();
                        }}
                        className="sc-input mono"
                      />
                    </label>
                  ))}
                </div>
                <p className="guides-summary">
                  Đơn vị font (UPM 1000). Đổi xong bấm "Cập nhật guides" để vẽ lại đường guide trên các artboard đã có; artboard mới tạo dùng giá trị này ngay.
                </p>
              </div>
            )}
          {onCreateArtboards && (
            <button type="button" onClick={() => onCreateArtboards(filtered, true)} disabled={busy || filtered.length === 0} className="btn">
              Cập nhật guides
            </button>
          )}
          </div>
        </details>
      </div>

      {menu && (
        <div
          role="menu"
          className="sc-card sc-stack sc-stack-sm"
          style={{ position: 'fixed', left: menu.x, top: menu.y, width: 168, zIndex: 50, padding: 6 }}
        >
          {onOpenArtboard && (
            <button type="button" role="menuitem" className="btn btn-sm" onClick={() => onOpenArtboard(menu.entry.glyphName)}>
              {tr('Mở artboard')}
            </button>
          )}
          <button type="button" role="menuitem" className="btn btn-sm" disabled={busy} onClick={() => onAssignCell(menu.entry)}>
            {tr('Gán từ AI')}
          </button>
          <button
            type="button"
            role="menuitem"
            className="btn btn-sm"
            disabled={busy || !glyphs[menu.entry.glyphName]}
            onClick={() => onSendToAI(menu.entry.glyphName)}
          >
            {tr('Gửi sang AI')}
          </button>
          {onSyncMark && syncableMark(menu.entry.glyphName) && (
            <button
              type="button"
              role="menuitem"
              className="btn btn-blue btn-sm"
              disabled={busy || !glyphs[menu.entry.glyphName]}
              onClick={() => onSyncMark(menu.entry.glyphName)}
            >
              Đồng bộ dấu này
            </button>
          )}
          {onAddAlternate && (
            <button
              type="button"
              role="menuitem"
              className="btn btn-sm"
              disabled={busy || !glyphs[menu.entry.glyphName]}
              title={glyphs[menu.entry.glyphName] ? 'Tạo thêm một kiểu khác cho ký tự này' : 'Vẽ ký tự gốc trước'}
              onClick={() => onAddAlternate(menu.entry.glyphName)}
            >
              {tr('Thêm ký tự thay thế')}
            </button>
          )}
          {onDeleteGlyph && (
            <button
              type="button"
              role="menuitem"
              className="btn btn-amber btn-sm"
              disabled={busy || !glyphs[menu.entry.glyphName]}
              onClick={() => onDeleteGlyph(menu.entry.glyphName)}
            >
              {tr('Xóa glyph')}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

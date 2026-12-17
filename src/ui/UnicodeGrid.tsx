import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CUSTOM_UNICODE_PRESETS,
  UNICODE_CATEGORIES,
  formatCodePoint,
  formatCodepoints,
  getUnicodePresetsForCategory,
  type UnicodeCategoryId,
  type UnicodePresetEntry,
} from '../data/unicode-presets';
import { flattenGlyphContours, getGlyphStatus, type GlyphStatus } from '../core/diacritic-composer';
import type { UfoGlyph } from '../core/types';
import { contourBounds, contoursToPathData } from './path-data';

export interface UnicodeGridProps {
  glyphs: Record<string, UfoGlyph>;
  busy?: boolean;
  onAssignCell(entry: UnicodePresetEntry): void;
  onBatchAssign(sequence: string): void;
  onGenerateVietnamese(): void;
  onSendToAI(glyphName: string): void;
  onDecompose?(glyphName: string): void;
  onSelectGlyph?(glyphName: string): void;
}

interface PreviewData {
  d: string;
  viewBox: string;
}

const ROW_HEIGHT = 106;
const CELL_GAP = 6;
const MIN_CELL_WIDTH = 76;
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

function buildPreview(glyph: UfoGlyph, glyphs: Record<string, UfoGlyph>): PreviewData | null {
  try {
    const contours = flattenGlyphContours(glyph, glyphs);
    if (contours.length === 0) return null;
    const bounds = contourBounds(contours);
    if (!bounds) return null;
    const d = contoursToPathData(contours);
    if (!d) return null;
    const minX = Math.min(bounds.minX, 0);
    const maxX = Math.max(bounds.maxX, glyph.advanceWidth, 1);
    const minY = Math.min(bounds.minY, 0);
    const maxY = Math.max(bounds.maxY, 1);
    const padX = Math.max((maxX - minX) * 0.08, 10);
    const padY = Math.max((maxY - minY) * 0.08, 10);
    return {
      d,
      viewBox: `${formatNumber(minX - padX)} ${formatNumber(-(maxY + padY))} ${formatNumber(maxX - minX + padX * 2)} ${formatNumber(maxY - minY + padY * 2)}`,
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
  busy = false,
  onAssignCell,
  onBatchAssign,
  onGenerateVietnamese,
  onSendToAI,
  onDecompose,
  onSelectGlyph,
}: UnicodeGridProps) {
  const [activeCategory, setActiveCategory] = useState<UnicodeCategoryId>('vietnamese');
  const [query, setQuery] = useState('');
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

  // Recomputed on every glyph map change so a base/mark update refreshes all dependent thumbnails.
  const previews = useMemo(() => {
    const out: Record<string, PreviewData | null> = {};
    for (const [name, glyph] of Object.entries(glyphs)) {
      out[name] = buildPreview(glyph, glyphs);
    }
    return out;
  }, [glyphs]);

  const entries = useMemo(() => {
    if (activeCategory === 'custom') return [...CUSTOM_UNICODE_PRESETS, ...customEntries];
    return getUnicodePresetsForCategory(activeCategory);
  }, [activeCategory, customEntries]);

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

  const columns = Math.max(1, Math.floor((viewport.width + CELL_GAP) / (MIN_CELL_WIDTH + CELL_GAP)));
  const totalRows = Math.ceil(filtered.length / columns);
  const overscan = 2;
  const startRow = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - overscan);
  const endRow = Math.min(totalRows, Math.ceil((scrollTop + viewport.height) / ROW_HEIGHT) + overscan);
  const slice = filtered.slice(startRow * columns, endRow * columns);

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
    <section className="sc-card">
      <div className="sc-card-head">
        <h2 className="sc-card-title">Bảng mã Unicode</h2>
        <span className="badge badge-muted tabular">
          {completedCount} / {entries.length} hoàn tất
        </span>
      </div>

      <div className="sc-stack">
        <div className="ug-categories" role="group" aria-label="Danh mục Unicode">
          {UNICODE_CATEGORIES.map((category) => (
            <button
              key={category.id}
              type="button"
              onClick={() => setActiveCategory(category.id)}
              aria-pressed={activeCategory === category.id}
              className={`ug-category ${activeCategory === category.id ? 'on' : ''}`}
            >
              {category.label}
            </button>
          ))}
        </div>

        <div className="ug-search-row">
          <svg className="ug-search-icon" viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Tìm ký tự, tên glyph hoặc U+1EA5"
            spellCheck={false}
            aria-label="Tìm ký tự Unicode"
            className="sc-input grow"
          />
          <span className="ug-count">
            {filtered.length} hiện · {completedCount}/{entries.length} xong
          </span>
        </div>

        <div className="sc-row">
          <button
            type="button"
            onClick={onGenerateVietnamese}
            disabled={busy}
            className="btn btn-primary btn-lg"
          >
            Tạo 134 chữ Tiếng Việt
          </button>
        </div>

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

        {activeCategory === 'custom' && (
          <div className="sc-subcard sc-stack sc-stack-md">
            <div className="sc-grid-3">
              <input
                value={customChar}
                onChange={(e) => setCustomChar(e.target.value)}
                placeholder="Ký tự"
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
                placeholder="Tên glyph"
                spellCheck={false}
                aria-label="Tên glyph tùy chỉnh"
                className="sc-input"
              />
            </div>
            <div className="sc-row sc-row-between">
              <button type="button" onClick={handleAddCustom} className="btn btn-sm">
                Thêm ô tùy chỉnh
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
              Không có ký tự khớp bộ lọc.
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
                      title={`${entry.glyphName} ${formatCodepoints(entry.codepoints)} (${STATUS_LABEL[status]})`}
                      aria-pressed={isSelected}
                      className={`ug-cell ${isSelected ? 'is-selected' : ''}`}
                    >
                      <div className="ug-cell-top">
                        <span className="ug-cell-char">{displayChar(entry)}</span>
                        <span className={STATUS_DOT[status]} aria-label={STATUS_LABEL[status]} />
                      </div>
                      <div className="ug-cell-preview">
                        {preview ? (
                          <svg viewBox={preview.viewBox} preserveAspectRatio="xMidYMid meet">
                            <g transform="scale(1,-1)">
                              <path d={preview.d} fill="#f2f2f2" fillRule="evenodd" />
                            </g>
                          </svg>
                        ) : (
                          <span className="ug-cell-empty">—</span>
                        )}
                      </div>
                      <div className="ug-cell-meta">
                        <div className="ug-cell-name">{entry.glyphName}</div>
                        <div className="ug-cell-cp">
                          {entry.codepoints.length > 0 ? formatCodepoints(entry.codepoints) : 'nội bộ'}
                        </div>
                        <div className={STATUS_TEXT[status]}>{STATUS_LABEL[status]}</div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <div className="ug-detail">
          {selectedEntry ? (
            <>
              <div className="sc-row sc-row-between">
                <div className="sc-stack sc-stack-sm" style={{ minWidth: 0 }}>
                  <div className="ug-detail-name">
                    {displayChar(selectedEntry)} · {selectedEntry.glyphName}
                  </div>
                  <div className="ug-detail-meta">
                    {selectedEntry.codepoints.length > 0 ? formatCodepoints(selectedEntry.codepoints) : 'dấu nội bộ'} ·{' '}
                    <span className={STATUS_TEXT[selectedStatus].replace('ug-cell-status ', '')}>{STATUS_LABEL[selectedStatus]}</span>
                  </div>
                </div>
                <span className={STATUS_DOT[selectedStatus]} />
              </div>
              <div className="sc-row sc-row-tight">
                <button
                  type="button"
                  onClick={() => onAssignCell(selectedEntry)}
                  disabled={busy}
                  title="Gán trực tiếp Mode A; với glyph ghép, thao tác này thay thành phần bằng vector AI đang chọn."
                  className="btn btn-blue btn-sm"
                >
                  Gán từ AI
                </button>
                <button
                  type="button"
                  onClick={() => onSendToAI(selectedEntry.glyphName)}
                  disabled={busy || !selectedGlyph}
                  className="btn btn-sm"
                >
                  Gửi sang AI
                </button>
                {onDecompose && (selectedStatus === 'component' || selectedStatus === 'overridden') && (
                  <button
                    type="button"
                    onClick={() => onDecompose(selectedEntry.glyphName)}
                    disabled={busy}
                    className="btn btn-amber btn-sm"
                  >
                    Tách
                  </button>
                )}
              </div>
            </>
          ) : (
            <p className="muted fs-xs" style={{ margin: 0 }}>
              Chọn 1 ô ký tự để gán nét từ AI, gửi sang Illustrator hoặc chỉnh anchor.
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
